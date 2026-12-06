import Foundation
import BackgroundTasks
import Security
import UserNotifications

/// Native iOS/iPadOS Background App Refresh engine (`BGTaskScheduler`, ~0% idle battery, zero WebView):
/// Authenticates against Sakai LMS in an isolated `URLSession`, checks `/direct/assignment/my.json`
/// and `/direct/announcement/user.json`, posts local notifications for upcoming deadlines, deadline
/// extensions/shifts, and new announcements, and writes `bg-lms-sync.json` for instant UI hydration.
final class HubBackgroundSync {
    static let shared = HubBackgroundSync()

    static let taskId = "pk.lums.hub.refresh"
    static let snapshotFileName = "bg-lms-sync.json"

    private let defaultsSuite = "pk.lums.hub.bg_sync"
    private let keychainService = "pk.lums.hub.bg_creds"
    private let lmsBase = "https://lms.lums.edu.pk"
    private let workerQueue = DispatchQueue(label: "pk.lums.hub.bgsync", qos: .utility)

    private var registered = false

    private init() {}

    private var prefs: UserDefaults {
        return UserDefaults(suiteName: defaultsSuite) ?? .standard
    }

    // MARK: - Keychain Helpers (Accessible after first unlock for background wakeups)

    private func saveKeychain(_ key: String, value: String) {
        guard let data = value.data(using: .utf8) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: key
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var addQuery = query
            for (k, v) in attributes { addQuery[k] = v }
            SecItemAdd(addQuery as CFDictionary, nil)
        }
    }

    private func loadKeychain(_ key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - Configuration & BGTaskScheduler Registration

    func configure(
        enabled: Bool,
        intervalMin: Int,
        lmsUser: String?,
        lmsPass: String?,
        notifyHoursCsv: String?,
        runSoon: Bool
    ) {
        let p = prefs
        p.set(enabled, forKey: "enabled")
        p.set(max(15, intervalMin), forKey: "intervalMin")
        if let u = lmsUser, !u.isEmpty {
            saveKeychain("lmsUser", value: u)
        }
        if let pw = lmsPass, !pw.isEmpty {
            saveKeychain("lmsPass", value: pw)
        }
        if let nh = notifyHoursCsv, !nh.isEmpty {
            p.set(nh, forKey: "notifyHours")
        }

        if enabled {
            schedule()
            if runSoon {
                runNow(completion: nil)
            }
        } else {
            cancel()
        }
    }

    func isEnabled() -> Bool {
        return prefs.bool(forKey: "enabled")
    }

    /// Must be invoked inside `application(_:didFinishLaunchingWithOptions:)` before it returns.
    func register() {
        guard !registered else { return }
        registered = true
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.taskId, using: nil) { [weak self] task in
            guard let refreshTask = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            self?.handleAppRefresh(task: refreshTask)
        }
    }

    func schedule() {
        guard prefs.bool(forKey: "enabled") else { return }
        let mins = max(15, prefs.integer(forKey: "intervalMin") == 0 ? 15 : prefs.integer(forKey: "intervalMin"))
        let req = BGAppRefreshTaskRequest(identifier: Self.taskId)
        req.earliestBeginDate = Date(timeIntervalSinceNow: TimeInterval(mins * 60))
        do {
            try BGTaskScheduler.shared.submit(req)
        } catch {
            // Simulator or Background App Refresh toggled off in iOS Settings — ignore safely
        }
    }

    func cancel() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.taskId)
    }

    private func handleAppRefresh(task: BGAppRefreshTask) {
        // Always re-arm the next periodic window first
        schedule()

        guard prefs.bool(forKey: "enabled"),
              let user = loadKeychain("lmsUser"), !user.isEmpty,
              let pass = loadKeychain("lmsPass"), !pass.isEmpty else {
            task.setTaskCompleted(success: true)
            return
        }

        let lock = NSLock()
        var completed = false
        let finishOnce: (Bool) -> Void = { ok in
            lock.lock()
            let shouldCall = !completed
            completed = true
            lock.unlock()
            if shouldCall {
                task.setTaskCompleted(success: ok)
            }
        }

        let session = makeIsolatedSession()
        task.expirationHandler = {
            session.invalidateAndCancel()
            finishOnce(false)
        }

        workerQueue.async { [weak self] in
            guard let self = self else {
                session.finishTasksAndInvalidate()
                finishOnce(false)
                return
            }
            let ok = self.performCheckSync(user: user, pass: pass, session: session)
            session.finishTasksAndInvalidate()
            finishOnce(ok)
        }
    }

    func runNow(completion: ((Bool) -> Void)?) {
        guard let user = loadKeychain("lmsUser"), !user.isEmpty,
              let pass = loadKeychain("lmsPass"), !pass.isEmpty else {
            completion?(false)
            return
        }
        workerQueue.async { [weak self] in
            guard let self = self else {
                completion?(false)
                return
            }
            let session = self.makeIsolatedSession()
            let ok = self.performCheckSync(user: user, pass: pass, session: session)
            session.finishTasksAndInvalidate()
            completion?(ok)
        }
    }

    // MARK: - Snapshot File Management

    static func snapshotFileURL() -> URL? {
        guard let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent(snapshotFileName)
    }

    func consumeSnapshot() -> String? {
        guard let url = Self.snapshotFileURL(),
              FileManager.default.fileExists(atPath: url.path),
              let data = try? Data(contentsOf: url),
              data.count > 2,
              let content = String(data: data, encoding: .utf8) else {
            return nil
        }
        try? FileManager.default.removeItem(at: url)
        return content
    }

    // MARK: - Isolated HTTP Session & Sakai Check

    private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    private func makeIsolatedSession() -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 12
        cfg.timeoutIntervalForResource = 24
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        return URLSession(configuration: cfg, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }

    private func captureCookies(from response: HTTPURLResponse, into jar: inout [String: String]) {
        guard let url = response.url else { return }
        var headers: [String: String] = [:]
        for (k, v) in response.allHeaderFields {
            if let ks = k as? String, let vs = v as? String {
                headers[ks] = vs
            }
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: headers, for: url)
        for c in cookies where !c.name.isEmpty {
            jar[c.name] = c.value
        }
    }

    private func cookieHeader(from jar: [String: String]) -> String {
        return jar.map { "\($0.key)=\($0.value)" }.joined(separator: "; ")
    }

    private func syncRequest(_ req: URLRequest, in session: URLSession) -> (Data?, HTTPURLResponse?) {
        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: HTTPURLResponse?
        let task = session.dataTask(with: req) { data, resp, _ in
            outData = data
            outResp = resp as? HTTPURLResponse
            sem.signal()
        }
        task.resume()
        _ = sem.wait(timeout: .now() + 15)
        return (outData, outResp)
    }

    private func postFormWithJar(urlStr: String, formBody: String, jar: inout [String: String], session: URLSession) {
        var currentUrl = urlStr
        var method = "POST"
        for _ in 0..<4 {
            guard let u = URL(string: currentUrl) else { return }
            var req = URLRequest(url: u)
            req.httpMethod = method
            let ck = cookieHeader(from: jar)
            if !ck.isEmpty { req.setValue(ck, forHTTPHeaderField: "Cookie") }
            if method == "POST" {
                req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
                req.httpBody = formBody.data(using: .utf8)
            }
            let (_, resp) = syncRequest(req, in: session)
            guard let http = resp else { return }
            captureCookies(from: http, into: &jar)
            if (300..<400).contains(http.statusCode),
               let loc = http.value(forHTTPHeaderField: "Location"),
               let nextUrl = URL(string: loc, relativeTo: u)?.absoluteURL {
                currentUrl = nextUrl.absoluteString
                method = "GET"
                continue
            }
            break
        }
    }

    private func getJsonWithJar(urlStr: String, jar: inout [String: String], session: URLSession) -> Data? {
        var currentUrl = urlStr
        for _ in 0..<4 {
            guard let u = URL(string: currentUrl) else { return nil }
            var req = URLRequest(url: u)
            req.httpMethod = "GET"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            let ck = cookieHeader(from: jar)
            if !ck.isEmpty { req.setValue(ck, forHTTPHeaderField: "Cookie") }
            let (data, resp) = syncRequest(req, in: session)
            guard let http = resp else { return nil }
            captureCookies(from: http, into: &jar)
            if (300..<400).contains(http.statusCode) {
                guard let loc = http.value(forHTTPHeaderField: "Location"),
                      let nextUrl = URL(string: loc, relativeTo: u)?.absoluteURL else {
                    return nil
                }
                currentUrl = nextUrl.absoluteString
                continue
            }
            guard http.statusCode == 200 else { return nil }
            return data
        }
        return nil
    }

    private func urlEncodeForm(_ s: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._*")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    private func isSessionAuthenticated(jar: inout [String: String], session: URLSession) -> Bool {
        guard let data = getJsonWithJar(urlStr: "\(lmsBase)/direct/session/current.json", jar: &jar, session: session),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return false
        }
        let uid = ((obj["userEid"] as? String) ?? (obj["userId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return !uid.isEmpty && uid.lowercased() != "anonymous"
    }

    private func performCheckSync(user: String, pass: String, session: URLSession) -> Bool {
        var jar: [String: String] = [:]
        let cleanUser = (user.components(separatedBy: "@").first ?? user).trimmingCharacters(in: .whitespacesAndNewlines)
        _ = getJsonWithJar(urlStr: "\(lmsBase)/portal/login", jar: &jar, session: session)

        let reloginBody = "eid=\(urlEncodeForm(cleanUser))&pw=\(urlEncodeForm(pass))&submit=Log+in"
        postFormWithJar(urlStr: "\(lmsBase)/portal/relogin", formBody: reloginBody, jar: &jar, session: session)

        if !isSessionAuthenticated(jar: &jar, session: session) {
            let xloginBody = "eid=\(urlEncodeForm(cleanUser))&pw=\(urlEncodeForm(pass))&submit=Log+In"
            postFormWithJar(urlStr: "\(lmsBase)/portal/xlogin", formBody: xloginBody, jar: &jar, session: session)
            if !isSessionAuthenticated(jar: &jar, session: session) {
                return false
            }
        }

        guard let assignData = getJsonWithJar(urlStr: "\(lmsBase)/direct/assignment/my.json", jar: &jar, session: session),
              let assignRoot = (try? JSONSerialization.jsonObject(with: assignData)) as? [String: Any],
              let list = assignRoot["assignment_collection"] as? [[String: Any]] else {
            return false
        }

        var annCollection: [[String: Any]]?
        if let annData = getJsonWithJar(urlStr: "\(lmsBase)/direct/announcement/user.json?n=25&d=14", jar: &jar, session: session),
           let annRoot = (try? JSONSerialization.jsonObject(with: annData)) as? [String: Any],
           let anns = annRoot["announcement_collection"] as? [[String: Any]] {
            annCollection = anns
        }

        let p = prefs
        var knownDues = (p.dictionary(forKey: "knownDues") as? [String: Double]) ?? [:]
        var knownAnns = (p.dictionary(forKey: "knownAnns") as? [String: Bool]) ?? [:]
        var notifiedKeys = (p.dictionary(forKey: "notifiedKeys") as? [String: Bool]) ?? [:]

        let hadPrevSnapshot = !knownDues.isEmpty
        let hadPrevAnns = !knownAnns.isEmpty

        let hoursCsv = p.string(forKey: "notifyHours") ?? "24,3"
        let notifyHours: [Int] = hoursCsv
            .split(separator: ",")
            .compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
            .filter { $0 > 0 }

        let nowMs = Date().timeIntervalSince1970 * 1000.0
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.dateFormat = "EEE d MMM, h:mm a"

        for a in list {
            let id = (a["id"] as? String) ?? ""
            let rawTitle = (a["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let title = rawTitle.isEmpty ? "Assignment" : rawTitle
            let dueObj = a["dueTime"] as? [String: Any]
            let epochSec = (dueObj?["epochSecond"] as? NSNumber)?.doubleValue ?? 0
            let dueMs = epochSec * 1000.0
            if id.isEmpty || dueMs <= 0 { continue }

            var submitted = false
            if let subs = a["submissions"] as? [[String: Any]], let s0 = subs.first {
                let isSub = (s0["submitted"] as? Bool) ?? false
                let subSec = (s0["dateSubmittedEpochSeconds"] as? NSNumber)?.doubleValue ?? 0
                if isSub && subSec > 0 { submitted = true }
            }

            // 1) Deadline shift / extension notification
            if let prevDue = knownDues[id], hadPrevSnapshot, prevDue > 0, abs(dueMs - prevDue) >= 15.0 * 60_000.0 {
                let chgKey = "chg:\(id):\(Int64(dueMs))"
                if notifiedKeys[chgKey] != true {
                    notifiedKeys[chgKey] = true
                    let extended = dueMs > prevDue
                    let dueDate = Date(timeIntervalSince1970: dueMs / 1000.0)
                    postNotification(
                        identifier: "lums-chg-\(id)",
                        title: extended ? "Deadline Extended · \(title)" : "Deadline Moved · \(title)",
                        body: "New due time: \(fmt.string(from: dueDate))"
                    )
                }
            }
            knownDues[id] = dueMs

            // 2) Upcoming reminder notifications
            if !submitted && dueMs > nowMs {
                let remMs = dueMs - nowMs
                for h in notifyHours where remMs <= Double(h) * 3_600_000.0 {
                    let rKey = "\(id):\(h)"
                    if notifiedKeys[rKey] != true {
                        notifiedKeys[rKey] = true
                        let hrsLeft = max(1, Int((remMs / 3_600_000.0).rounded()))
                        let dueDate = Date(timeIntervalSince1970: dueMs / 1000.0)
                        postNotification(
                            identifier: "lums-rem-\(rKey)",
                            title: title,
                            body: "Due in ~\(hrsLeft)h (\(fmt.string(from: dueDate)))"
                        )
                    }
                }
            }
        }

        // 3) New Announcement notifications
        if let anns = annCollection {
            for (idx, an) in anns.enumerated() {
                let aid = (an["id"] as? String) ?? (an["announcementId"] as? String) ?? ""
                if aid.isEmpty { continue }
                if hadPrevAnns && knownAnns[aid] != true && idx < 3 {
                    let aTitle = ((an["title"] as? String) ?? "New Announcement").trimmingCharacters(in: .whitespacesAndNewlines)
                    let siteTitle = ((an["siteTitle"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    postNotification(
                        identifier: "lums-ann-\(aid)",
                        title: siteTitle.isEmpty ? aTitle : "\(siteTitle) · \(aTitle)",
                        body: "New course announcement posted on LMS"
                    )
                }
                knownAnns[aid] = true
            }
        }

        // 4) Persist snapshot file (`bg-lms-sync.json`) for instant UI hydration on resume
        if let snapUrl = Self.snapshotFileURL() {
            let iso = ISO8601DateFormatter()
            var snap: [String: Any] = [
                "syncedAt": iso.string(from: Date()),
                "assignments": list
            ]
            if let anns = annCollection {
                snap["announcements"] = anns
            }
            if JSONSerialization.isValidJSONObject(snap),
               let jsonData = try? JSONSerialization.data(withJSONObject: snap, options: []) {
                try? jsonData.write(to: snapUrl, options: .atomic)
            }
        }

        p.set(knownDues, forKey: "knownDues")
        p.set(knownAnns, forKey: "knownAnns")
        p.set(notifiedKeys, forKey: "notifiedKeys")
        checkGitHubUpdateIfDue(session: session)
        return true
    }

    private func isVersionNewer(_ latest: String, than current: String) -> Bool {
        let cleanLatest = latest.replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression)
        let cleanCur = current.replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression)
        let a = cleanLatest.split(whereSeparator: { $0 == "." || $0 == "-" }).map { Int($0) ?? 0 }
        let b = cleanCur.split(whereSeparator: { $0 == "." || $0 == "-" }).map { Int($0) ?? 0 }
        let count = max(max(a.count, b.count), 3)
        for i in 0..<count {
            let av = i < a.count ? a[i] : 0
            let bv = i < b.count ? b[i] : 0
            if av > bv { return true }
            if av < bv { return false }
        }
        return false
    }

    private func checkGitHubUpdateIfDue(session: URLSession) {
        let p = prefs
        let now = Date().timeIntervalSince1970
        let last = p.double(forKey: "lastAppUpdateCheckSec")
        guard now - last >= 6 * 3600 else { return }
        p.set(now, forKey: "lastAppUpdateCheckSec")

        guard let url = URL(string: "https://api.github.com/repos/Huzaifa-616/Lums_Hub/releases/latest") else { return }
        var req = URLRequest(url: url)
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("LUMS-Hub-iOS", forHTTPHeaderField: "User-Agent")
        let (data, resp) = syncRequest(req, in: session)
        guard let http = resp, http.statusCode == 200,
              let data = data,
              let rel = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let rawTag = rel["tag_name"] as? String else {
            return
        }
        let tag = rawTag.replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tag.isEmpty else { return }
        let curVer = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.0.1"
        if isVersionNewer(tag, than: curVer) {
            let notified = p.string(forKey: "lastNotifiedAppUpdate") ?? ""
            if notified != tag {
                p.set(tag, forKey: "lastNotifiedAppUpdate")
                postNotification(
                    identifier: "lums-app-update-\(tag)",
                    title: "Update Available · LUMS Hub v\(tag)",
                    body: "Open LUMS Hub and tap Update — all your courses & accounts stay saved."
                )
            }
        }
    }

    private func postNotification(identifier: String, title: String, body: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let req = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
    }
}
