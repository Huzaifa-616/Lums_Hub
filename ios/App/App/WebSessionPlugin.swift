import Foundation
import UIKit
import WebKit
import UserNotifications
import Capacitor

// MARK: - Thread-safe one-shot call guard

private final class CallOnceGuard {
    private let lock = NSLock()
    private var settled = false

    var isSettled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return settled
    }

    /// Returns `true` only on the first invocation.
    func trySettle() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if settled { return false }
        settled = true
        return true
    }
}

// MARK: - Native Safe-Area Auth Modal Sheet (iPhone & iPad)

private final class AuthWebViewController: UIViewController, UIAdaptivePresentationControllerDelegate {
    private let pageTitle: String
    private let bannerText: String?
    private let webView: WKWebView
    private let onDone: (() -> Void)?
    private let onCancel: () -> Void
    private var notifiedDismiss = false

    init(
        title: String,
        banner: String?,
        webView: WKWebView,
        onDone: (() -> Void)?,
        onCancel: @escaping () -> Void
    ) {
        self.pageTitle = title
        self.bannerText = banner
        self.webView = webView
        self.onDone = onDone
        self.onCancel = onCancel
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        navigationItem.title = pageTitle

        let closeItem = UIBarButtonItem(title: "Close", style: .plain, target: self, action: #selector(handleClose))
        navigationItem.leftBarButtonItem = closeItem

        if onDone != nil {
            let doneItem = UIBarButtonItem(title: "Done", style: .done, target: self, action: #selector(handleDone))
            navigationItem.rightBarButtonItem = doneItem
        }

        var topAnchorTarget: NSLayoutYAxisAnchor = view.safeAreaLayoutGuide.topAnchor

        if let banner = bannerText, !banner.isEmpty {
            let bannerBox = UIView()
            bannerBox.translatesAutoresizingMaskIntoConstraints = false
            bannerBox.backgroundColor = .secondarySystemBackground

            let label = UILabel()
            label.translatesAutoresizingMaskIntoConstraints = false
            label.text = banner
            label.font = .systemFont(ofSize: 12.5, weight: .regular)
            label.textColor = .secondaryLabel
            label.numberOfLines = 0

            bannerBox.addSubview(label)
            view.addSubview(bannerBox)

            NSLayoutConstraint.activate([
                bannerBox.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
                bannerBox.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                bannerBox.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                label.topAnchor.constraint(equalTo: bannerBox.topAnchor, constant: 8),
                label.bottomAnchor.constraint(equalTo: bannerBox.bottomAnchor, constant: -8),
                label.leadingAnchor.constraint(equalTo: bannerBox.safeAreaLayoutGuide.leadingAnchor, constant: 16),
                label.trailingAnchor.constraint(equalTo: bannerBox.safeAreaLayoutGuide.trailingAnchor, constant: -16)
            ])
            topAnchorTarget = bannerBox.bottomAnchor
        }

        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: topAnchorTarget),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
    }

    @objc private func handleDone() {
        onDone?()
    }

    @objc private func handleClose() {
        notifiedDismiss = true
        dismiss(animated: true) { [onCancel] in
            onCancel()
        }
    }

    func dismissProgrammatically(completion: (() -> Void)? = nil) {
        notifiedDismiss = true
        if presentingViewController != nil || navigationController?.presentingViewController != nil {
            dismiss(animated: true, completion: completion)
        } else {
            completion?()
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if !notifiedDismiss {
            notifiedDismiss = true
            onCancel()
        }
    }
}

// MARK: - Safe Navigation Delegate

private final class SafeWebNavDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    var onFinishNavigation: ((WKWebView, String) -> Void)?
    var customPolicyHandler: ((WKWebView, URL) -> WKNavigationActionPolicy?)?

    // Keep target="_blank" and window.open() workspace launches strictly inside THIS WKWebView (never bounce out to Safari!)
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.targetFrame == nil || !(navigationAction.targetFrame?.isMainFrame ?? true) {
            if let url = navigationAction.request.url {
                let scheme = (url.scheme ?? "").lowercased()
                if scheme == "http" || scheme == "https" {
                    webView.load(navigationAction.request)
                }
            }
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        if let custom = customPolicyHandler?(webView, url) {
            decisionHandler(custom)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == "http" || scheme == "https" {
            let abs = url.absoluteString.lowercased()
            if abs.contains("apps.apple.com") || abs.contains("itunes.apple.com") || abs.contains("slack.com/downloads") {
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        } else if scheme == "about" || scheme == "blob" || scheme == "data" {
            decisionHandler(.allow)
        } else {
            // Keep login inside WKWebView instead of bouncing out to slack:// or ms-outlook://
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        onFinishNavigation?(webView, webView.url?.absoluteString ?? "")
    }
}

// MARK: - WebSession Capacitor Plugin (iOS & iPadOS)

@objc(WebSessionPlugin)
public class WebSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WebSessionPlugin"
    public let jsName = "WebSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setBackgroundMode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumeBgSyncSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSystemBarTheme", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectZambeel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncZambeel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectPiazza", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPiazzaCookie", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectOutlook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncOutlook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchOutlookEmail", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSlackCookie", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSlackCookie", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectSlack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncSlack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchSlackThread", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkUsbImport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "installApkUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnectWeb", returnType: CAPPluginReturnPromise)
    ]

    private static let mobileUA =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
    private static let desktopUA =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    private static let outlookUrl = "https://outlook.cloud.microsoft/mail/"
    private static let slackSigninUrl = "https://slack.com/signin"
    private static let slackWorkspaceSigninUrl = "https://slack.com/workspace-signin"
    private static let slackAppUrl = "https://app.slack.com/"
    private static let piazzaLoginUrl = "https://piazza.com/login"

    private let ioQueue = DispatchQueue(label: "pk.lums.hub.websession.io", qos: .userInitiated, attributes: .concurrent)

    private var hiddenOutlookWebView: WKWebView?
    private var hiddenOutlookDelegate: SafeWebNavDelegate?
    private var hiddenSlackWebView: WKWebView?
    private var hiddenSlackDelegate: SafeWebNavDelegate?
    private var hiddenCleanupWorkItem: DispatchWorkItem?

    // MARK: - JS Snippets (100% identical selectors & behavior to Desktop & Android)

    private static let outlookScrapeJs = """
    (function() {
      try {
        var u = window.location.href || '';
        if (/login\\.microsoftonline\\.com|login\\.live\\.com/i.test(u)) return JSON.stringify({ ready: false, loginPage: true });
        var accountName = null; var emailAddr = null; var graphToken = null;
        var tm = (document.title || '').match(/^Mail\\s*-\\s*(.+?)\\s*-\\s*Outlook/i);
        var titleName = tm ? tm[1].trim() : null;
        var stores = [window.localStorage, window.sessionStorage];
        for (var s = 0; s < stores.length; s++) {
          try {
            for (var i = 0; i < stores[s].length; i++) {
              var k = stores[s].key(i) || '';
              var v = stores[s].getItem(k) || '';
              var km = k.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);
              if (km && !emailAddr) emailAddr = km[1];
              if (v && v[0] === '{') {
                try {
                  var obj = JSON.parse(v);
                  if (obj && obj.credentialType === 'AccessToken' && obj.secret) {
                    var tgt = String(obj.target || '').toLowerCase();
                    if (tgt.indexOf('graph.microsoft.com') >= 0 && (tgt.indexOf('mail') >= 0 || tgt.indexOf('calendars') >= 0)) {
                      graphToken = obj.secret;
                    }
                  }
                  if (obj && obj.username && obj.username.indexOf('@') >= 0) {
                    emailAddr = obj.username;
                    accountName = obj.name ? (obj.name + ' (' + obj.username + ')') : obj.username;
                  }
                } catch(e) {}
              }
            }
          } catch(e) {}
        }
        if (!accountName) accountName = (titleName && emailAddr) ? (titleName + ' (' + emailAddr + ')') : (titleName || emailAddr);
        if (graphToken && !window.__lumsGraphTried) {
          if (!window.__lumsGraphPending) {
            window.__lumsGraphPending = true;
            fetch('https://graph.microsoft.com/v1.0/me/messages?$top=60&$select=id,subject,bodyPreview,body,from,receivedDateTime,webLink,importance,isRead', {
              headers: { Authorization: 'Bearer ' + graphToken }
            }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
              if (j && Array.isArray(j.value) && j.value.length > 0) window.__lumsGraphResult = j.value;
              window.__lumsGraphTried = true; window.__lumsGraphPending = false;
            }).catch(function(){ window.__lumsGraphTried = true; window.__lumsGraphPending = false; });
          }
          if (window.__lumsGraphPending) return JSON.stringify({ ready: false, collecting: true });
        }
        if (window.__lumsGraphResult && window.__lumsGraphResult.length > 0) {
          var gMsgs = window.__lumsGraphResult;
          window.__lumsGraphResult = null; window.__lumsGraphTried = false;
          return JSON.stringify({ ready: true, mode: 'graph', accountName: accountName || 'Outlook', messages: gMsgs });
        }
        var sels = ['[data-convid]', '[role="listbox"] [role="option"]', '[role="grid"] [role="row"][aria-label]', 'div[draggable="true"][aria-label]'];
        var rows = [];
        for (var si = 0; si < sels.length; si++) {
          var found = Array.prototype.slice.call(document.querySelectorAll(sels[si])).filter(function(el){ return (el.innerText||'').trim().length >= 12; });
          if (found.length > 0) { rows = found; break; }
        }
        if (rows.length === 0) return JSON.stringify({ ready: false });
        window.__lumsHydrateTicks = (window.__lumsHydrateTicks || 0) + 1;
        if (rows.length <= 4 && window.__lumsHydrateTicks < 3) {
          return JSON.stringify({ ready: false, collecting: true });
        }
        window.__lumsMailSeen = window.__lumsMailSeen || {};
        window.__lumsMailList = window.__lumsMailList || [];
        window.__lumsScrollStep = window.__lumsScrollStep || 0;
        window.__lumsTabPhase = window.__lumsTabPhase || 'focused';
        for (var ri = 0; ri < rows.length; ri++) {
          var el = rows[ri];
          var txt = (el.innerText || '').trim();
          if (txt.length < 12) continue;
          var aria = el.getAttribute('aria-label') || '';
          var cid = el.getAttribute('data-convid') || el.getAttribute('id') || '';
          var key = cid || (aria ? aria.slice(0, 120) : txt.slice(0, 120));
          if (!window.__lumsMailSeen[key]) {
            window.__lumsMailSeen[key] = true;
            window.__lumsMailList.push({ id: cid || ('dom-' + window.__lumsMailList.length), aria: aria, text: txt });
          }
        }
        function findScroller(startEl) {
          var cur = startEl ? startEl.parentElement : null;
          while (cur && cur !== document.body && cur !== document.documentElement) {
            var st = window.getComputedStyle(cur);
            if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) return cur;
            cur = cur.parentElement;
          }
          cur = startEl ? startEl.parentElement : null;
          while (cur && cur !== document.body && cur !== document.documentElement) {
            if (cur.scrollHeight > cur.clientHeight + 40 && cur.clientHeight > 80) return cur;
            cur = cur.parentElement;
          }
          return null;
        }
        var sc = findScroller(rows[0]);
        var maxSteps = window.__lumsTabPhase === 'other' ? 6 : 10;
        if (sc && window.__lumsScrollStep < maxSteps && window.__lumsMailList.length < 65) {
          var maxTop = sc.scrollHeight - sc.clientHeight;
          if (maxTop > 10 && sc.scrollTop < maxTop - 8) {
            var prevTop = sc.scrollTop;
            window.__lumsScrollStep++;
            sc.scrollTop = Math.min(maxTop, prevTop + Math.max(480, Math.floor(sc.clientHeight * 0.85)));
            sc.dispatchEvent(new Event('scroll', { bubbles: true }));
            if (sc.scrollTop !== prevTop) {
              return JSON.stringify({ ready: false, collecting: true, count: window.__lumsMailList.length });
            }
          }
        }
        if (sc) sc.scrollTop = 0;
        var focusedTab = document.querySelector('button[name="Focused"], [role="tab"][aria-label*="Focused" i], button[aria-label*="Focused" i]');
        var otherTab = document.querySelector('button[name="Other"], [role="tab"][aria-label*="Other" i], button[aria-label*="Other" i]');
        if (window.__lumsTabPhase === 'focused' && otherTab && window.__lumsMailList.length < 65) {
          window.__lumsTabPhase = 'other';
          window.__lumsScrollStep = 0;
          otherTab.click();
          return JSON.stringify({ ready: false, collecting: true, count: window.__lumsMailList.length });
        }
        if (window.__lumsTabPhase === 'other' && focusedTab) {
          try { focusedTab.click(); } catch(e) {}
        }
        var outList = window.__lumsMailList.slice(0, 65);
        window.__lumsMailSeen = {}; window.__lumsMailList = []; window.__lumsScrollStep = 0; window.__lumsTabPhase = 'focused'; window.__lumsHydrateTicks = 0; window.__lumsGraphTried = false;
        return JSON.stringify({ ready: true, mode: 'dom', accountName: accountName || 'Outlook', domMessages: outList });
      } catch(e) { return JSON.stringify({ ready: false }); }
    })()
    """

    private static let zambeelDocExtractorJs = """
    (function() {
      function extractFromDoc(doc) {
        if (!doc || !doc.body) return '';
        var out = [];
        function clean(s) { return String(s || '').replace(/\\u00A0/g, ' ').replace(/\\s+/g, ' ').trim(); }
        var banners = doc.querySelectorAll("[id*='DERIVED_REGFRM1_SSR_STDNTKEY_DESCR'], [id*='STDNTKEY_DESCR'], [id*='TERM_DESCR'], [id*='DERIVED_SSR_FL'], [id*='DERIVED_CLS_DTL'], [id*='DERIVED_LAM'], [id*='SSR_STDNTGRADES'], [id*='CLASS_TBL_VW'], .PAPAGETITLE, .PSSRCHSUBTITLE, h1, h2");
        for (var b = 0; b < banners.length; b++) {
          var bt = clean(banners[b].innerText || banners[b].textContent);
          if (bt && bt.length >= 4 && bt.length <= 160) out.push('__PS_BANNER__\\t' + bt);
        }
        var tg = doc.querySelector("[id*='GPA_TERM'], [id*='STATS_ENRL'], [id*='TERM_GPA']");
        if (tg && /^[0-4]\\.\\d{1,3}$/.test(clean(tg.textContent))) out.push('Term GPA: ' + clean(tg.textContent));
        var cg = doc.querySelector("[id*='GPA_CUM'], [id*='STATS_CUMS'], [id*='CUM_GPA']");
        if (cg && /^[0-4]\\.\\d{1,3}$/.test(clean(cg.textContent))) out.push('Cumulative GPA: ' + clean(cg.textContent));
        var tables = doc.querySelectorAll('table');
        for (var ti = 0; ti < tables.length; ti++) {
          var rows = tables[ti].rows || [];
          var emittedHdr = false;
          for (var ri = 0; ri < rows.length; ri++) {
            var tr = rows[ri];
            if (tr.querySelector('table')) continue;
            var ths = tr.querySelectorAll(':scope > th');
            if (ths.length >= 2) {
              var hc = []; var anyH = false;
              for (var hi = 0; hi < ths.length; hi++) { var hv = clean(ths[hi].innerText || ths[hi].textContent); if (hv) anyH = true; hc.push(hv); }
              if (anyH) { out.push('__PS_HDR__\\t' + hc.join('\\t')); emittedHdr = true; }
              continue;
            }
            var tds = tr.querySelectorAll(':scope > td');
            if (tds.length >= 1) {
              var cc = []; var nonEmpty = 0; var looksHdr = false; var firstVal = '';
              for (var ci = 0; ci < tds.length; ci++) {
                var cv = clean(tds[ci].innerText || tds[ci].textContent);
                if (cv) { nonEmpty++; if (!firstVal) firstVal = cv; }
                if (/^(class|course|begin\\s*date|due\\s*date|assignment|exam\\s*date|units|grading|grade|out\\s*of|schedule|statistics)$/i.test(cv)) looksHdr = true;
                cc.push(cv);
              }
              if (nonEmpty === 1 && /\\b[A-Za-z]{2,5}\\s*[-–]?\\s*\\d{3,4}[A-Za-z]?\\b/.test(firstVal)) {
                out.push('__PS_BANNER__\\t' + firstVal);
              } else if (tds.length >= 2 && nonEmpty >= 2) {
                if (!emittedHdr && looksHdr) { out.push('__PS_HDR__\\t' + cc.join('\\t')); emittedHdr = true; }
                else out.push('__PS_ROW__\\t' + cc.join('\\t'));
              }
            }
          }
        }
        var btAll = (doc.body.innerText || '').trim();
        if (btAll) out.push(btAll);
        return out.join('\\n');
      }
      try {
        var parts = [extractFromDoc(document)];
        var iframes = document.querySelectorAll('iframe');
        for (var i = 0; i < iframes.length; i++) {
          try {
            var d = iframes[i].contentDocument || (iframes[i].contentWindow && iframes[i].contentWindow.document);
            if (d) parts.push(extractFromDoc(d));
          } catch(e) {}
        }
        return parts.filter(Boolean).join('\\n\\n');
      } catch(e) { return ''; }
    })()
    """

    private static func buildSelectTermJs(desiredRole: String) -> String {
        return """
        (function() {
          function classifyTerm(txt) {
            var m = String(txt || '').match(/\\b(Fall|Spring|Summer|Winter)(?:\\s+Semester)?\\s+(20\\d{2})(?:\\s*[-\\u2013\\/]\\s*(\\d{2,4}))?\\b/i);
            if (!m) return { label: '', role: 'unknown' };
            var s = m[1].toLowerCase(); var y1 = parseInt(m[2], 10);
            var y2 = m[3] ? (m[3].length === 2 ? Math.floor(y1 / 100) * 100 + parseInt(m[3], 10) : parseInt(m[3], 10)) : y1;
            var st, en;
            if (s === 'fall') { st = new Date(y1, 7, 4); en = new Date(y1, 11, 27); }
            else if (s === 'spring') { st = new Date(y2, 0, 1); en = new Date(y2, 4, 29); }
            else if (s === 'summer') { st = new Date(y2, 4, 20); en = new Date(y2, 7, 18); }
            else { st = new Date(y2 - 1, 11, 20); en = new Date(y2, 0, 14); }
            var now = new Date();
            var role = now > en ? 'past' : (now < st ? 'future' : 'current');
            return { label: m[0].replace(/\\s+/g, ' ').trim(), role: role };
          }
          function tryDoc(doc) {
            if (!doc) return '';
            var radios = doc.querySelectorAll("input[type='radio'][id*='SSR_DUMMY_RECV1'], input[type='radio'][name*='SSR_DUMMY_RECV1']");
            var goBtn = doc.querySelector("input[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='PB_GO'], input[value='Continue']");
            if (!radios.length || !goBtn) return '';
            var target = null; var chosenLabel = ''; var fallback = null; var fbLabel = '';
            for (var i = 0; i < radios.length; i++) {
              var r = radios[i]; var tr = r.closest('tr');
              var info = classifyTerm(tr ? tr.innerText : '');
              if (!fallback && '\(desiredRole)' === 'current' && info.role !== 'future') { fallback = r; fbLabel = info.label; }
              if (info.role === '\(desiredRole)') { target = r; chosenLabel = info.label; break; }
            }
            if (!target && '\(desiredRole)' === 'current') { target = fallback || radios[0]; chosenLabel = fbLabel; }
            if (!target) return 'NONE';
            target.checked = true; target.click(); goBtn.click();
            return 'CLICKED:' + chosenLabel;
          }
          var r0 = tryDoc(document); if (r0) return r0;
          var ifs = document.querySelectorAll('iframe');
          for (var j = 0; j < ifs.length; j++) { try { var rj = tryDoc(ifs[j].contentDocument); if (rj) return rj; } catch(e){} }
          return 'NO_SELECTOR';
        })()
        """
    }

    private static let zambeelAdvanceTermJs = buildSelectTermJs(desiredRole: "current")

    private static let zambeelListViewJs = """
    (function() {
      function tryDoc(doc) {
        if (!doc) return false;
        var lr = doc.querySelector("input[type='radio'][id*='DERIVED_REGFRM1_SSR_SCHED_FORMAT'][value='L']");
        if (lr && !lr.checked) { lr.click(); return true; }
        return false;
      }
      if (tryDoc(document)) return 'SWITCHED';
      var ifs = document.querySelectorAll('iframe');
      for (var j = 0; j < ifs.length; j++) { try { if (tryDoc(ifs[j].contentDocument)) return 'SWITCHED'; } catch(e){} }
      return 'NO';
    })()
    """

    private static let zambeelChangeTermJs = """
    (function() {
      function tryDoc(doc) {
        if (!doc) return false;
        var el = doc.querySelector("input[id*='DERIVED_SSS_SCT_SSS_TERM_LINK'], a[id*='DERIVED_SSS_SCT_SSS_TERM_LINK'], a[id*='TERM_LINK'], input[id*='TERM_LINK']");
        if (el) { el.click(); return true; }
        return false;
      }
      if (tryDoc(document)) return 'CLICKED';
      var ifs = document.querySelectorAll('iframe');
      for (var j = 0; j < ifs.length; j++) { try { if (tryDoc(ifs[j].contentDocument)) return 'CLICKED'; } catch(e){} }
      return 'NO';
    })()
    """

    // MARK: - Helpers (UI, WebView, Cookies, JSON)

    private func jsonQuote(_ s: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [s], options: []),
              let arrStr = String(data: data, encoding: .utf8),
              arrStr.count >= 2 else {
            let escaped = s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
            return "\"\(escaped)\""
        }
        return String(arrStr.dropFirst().dropLast())
    }

    private func evalString(_ wv: WKWebView, _ js: String, completion: @escaping (String?) -> Void) {
        wv.evaluateJavaScript(js) { res, _ in
            if let s = res as? String {
                completion(s)
            } else if let b = res as? Bool {
                completion(b ? "true" : "false")
            } else if let n = res as? NSNumber {
                completion(n.stringValue)
            } else {
                completion(nil)
            }
        }
    }

    private func activeHostView() -> UIView? {
        if let v = bridge?.viewController?.view {
            return v
        }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for scene in scenes {
            if let keyWin = scene.windows.first(where: { $0.isKeyWindow }) ?? scene.windows.first {
                return keyWin
            }
        }
        return nil
    }

    private func makeWebView(desktopMode: Bool) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = true
        cfg.allowsInlineMediaPlayback = true
        let pagePrefs = WKWebpagePreferences()
        pagePrefs.allowsContentJavaScript = true
        pagePrefs.preferredContentMode = desktopMode ? .desktop : .mobile
        cfg.defaultWebpagePreferences = pagePrefs

        let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: cfg)
        wv.customUserAgent = desktopMode ? Self.desktopUA : Self.mobileUA
        return wv
    }

    private func attachOffscreen(_ wv: WKWebView) {
        wv.frame = CGRect(x: -6000, y: 0, width: 1280, height: 2400)
        wv.alpha = 0.01
        wv.isUserInteractionEnabled = false
        activeHostView()?.addSubview(wv)
    }

    private func detachWebView(_ wv: WKWebView) {
        wv.stopLoading()
        wv.navigationDelegate = nil
        wv.removeFromSuperview()
    }

    private func presentAuthSheet(
        title: String,
        banner: String?,
        webView: WKWebView,
        onDone: (() -> Void)?,
        onCancel: @escaping () -> Void
    ) -> AuthWebViewController? {
        guard let hostVC = bridge?.viewController else { return nil }
        let authVC = AuthWebViewController(
            title: title,
            banner: banner,
            webView: webView,
            onDone: onDone,
            onCancel: onCancel
        )
        let nav = UINavigationController(rootViewController: authVC)
        if UIDevice.current.userInterfaceIdiom == .pad {
            nav.modalPresentationStyle = .pageSheet
        } else {
            nav.modalPresentationStyle = .fullScreen
        }
        nav.presentationController?.delegate = authVC

        var topVC: UIViewController = hostVC
        while let presented = topVC.presentedViewController {
            topVC = presented
        }
        topVC.present(nav, animated: true)
        return authVC
    }

    /// Reads all cookies from WKWebsiteDataStore.default() and mirrors them into HTTPCookieStorage.shared
    /// so CapacitorHttp (Piazza/LMS) and URLSession share sessions seamlessly.
    private func fetchAllCookies(completion: @escaping ([HTTPCookie]) -> Void) {
        DispatchQueue.main.async {
            WKWebsiteDataStore.default().httpCookieStore.getAllCookies { wkCookies in
                let shared = HTTPCookieStorage.shared
                for c in wkCookies {
                    shared.setCookie(c)
                }
                var byKey: [String: HTTPCookie] = [:]
                for c in (shared.cookies ?? []) {
                    byKey["\(c.domain)|\(c.path)|\(c.name)"] = c
                }
                for c in wkCookies {
                    byKey["\(c.domain)|\(c.path)|\(c.name)"] = c
                }
                completion(Array(byKey.values))
            }
        }
    }

    private func setSlackDCookieInStores(_ rawValue: String, completion: @escaping () -> Void) {
        var clean = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.lowercased().hasPrefix("d=") {
            clean = String(clean.dropFirst(2)).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let semi = clean.firstIndex(of: ";") {
            clean = String(clean[..<semi]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !clean.isEmpty else {
            completion()
            return
        }
        let props: [HTTPCookiePropertyKey: Any] = [
            .domain: ".slack.com",
            .path: "/",
            .name: "d",
            .value: clean,
            .secure: "TRUE",
            .expires: Date(timeIntervalSinceNow: 365 * 86_400)
        ]
        guard let cookie = HTTPCookie(properties: props) else {
            completion()
            return
        }
        HTTPCookieStorage.shared.setCookie(cookie)
        DispatchQueue.main.async {
            WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie) {
                completion()
            }
        }
    }

    private func clearCookiesMatching(domains: [String], completion: @escaping () -> Void) {
        let lowerDomains = domains.map { $0.lowercased() }
        let shared = HTTPCookieStorage.shared
        for c in (shared.cookies ?? []) {
            let d = c.domain.lowercased()
            if lowerDomains.isEmpty || lowerDomains.contains(where: { d.contains($0) }) {
                shared.deleteCookie(c)
            }
        }
        DispatchQueue.main.async {
            let store = WKWebsiteDataStore.default().httpCookieStore
            store.getAllCookies { cookies in
                let group = DispatchGroup()
                for c in cookies {
                    let d = c.domain.lowercased()
                    if lowerDomains.isEmpty || lowerDomains.contains(where: { d.contains($0) }) {
                        group.enter()
                        store.delete(c) { group.leave() }
                    }
                }
                group.notify(queue: .main) {
                    completion()
                }
            }
        }
    }

    private func slackCookieSummary(from cookies: [HTTPCookie]) -> (dCookie: String?, header: String) {
        var map: [String: String] = [:]
        var dVal: String?
        for c in cookies where c.domain.lowercased().contains("slack.com") {
            map[c.name] = c.value
            if c.name == "d" {
                let decoded = c.value.removingPercentEncoding ?? c.value
                if c.value.contains("xoxd-") || decoded.contains("xoxd-") {
                    dVal = c.value
                }
            }
        }
        let hdr = map.map { "\($0.key)=\($0.value)" }.joined(separator: "; ")
        return (dVal, hdr)
    }

    private static let slackExtractTeamsJs = """
    (function() {
      try {
        var teams = [];
        var raw = localStorage.getItem('localConfig_v2') || localStorage.getItem('localConfig_v3');
        if (raw) {
          try {
            var cfg = JSON.parse(raw);
            var tobj = (cfg && cfg.teams) ? cfg.teams : {};
            Object.keys(tobj).forEach(function(k) {
              var t = tobj[k];
              if (t && t.token && String(t.token).indexOf('xox') === 0) {
                teams.push({ id: t.id || k, name: t.name || t.team_name || 'Slack', token: t.token, userId: t.user_id || '' });
              }
            });
          } catch(e) {}
        }
        if (teams.length === 0 && window.boot_data && window.boot_data.api_token && String(window.boot_data.api_token).indexOf('xox') === 0) {
          teams.push({ id: window.boot_data.team_id || 'T0', name: (window.boot_data.team_name || document.title || 'Slack').replace(/\\s*-\\s*Slack$/i, ''), token: window.boot_data.api_token, userId: window.boot_data.user_id || '' });
        }
        var ssbLinks = Array.prototype.slice.call(document.querySelectorAll('a[href]')).map(function(a){ return a.href; }).filter(function(h){ return /\\.slack\\.com\\/(ssb\\/redirect|messages|client)/i.test(h); });
        return JSON.stringify({ teams: teams, ssbLinks: ssbLinks.slice(0, 10) });
      } catch(e) { return JSON.stringify({ teams: [], ssbLinks: [] }); }
    })()
    """

    private func piazzaCookieSummary(from cookies: [HTTPCookie]) -> (sessionId: String?, header: String) {
        var map: [String: String] = [:]
        var sid: String?
        for c in cookies where c.domain.lowercased().contains("piazza.com") {
            map[c.name] = c.value
            if c.name == "session_id", !c.value.isEmpty {
                sid = c.value
            }
        }
        let hdr = map.map { "\($0.key)=\($0.value)" }.joined(separator: "; ")
        return (sid, hdr)
    }

    private func hasOutlookCookie(in cookies: [HTTPCookie]) -> Bool {
        for c in cookies {
            let d = c.domain.lowercased()
            if d.contains("outlook.cloud.microsoft") || d.contains("outlook.office.com") || d.contains("outlook.office365.com") {
                if c.name == "DefaultAnchorMailbox" || c.name == "OWAAppIdType" || c.name.contains("OpenIdConnect") {
                    return true
                }
            }
        }
        return false
    }

    private func parseHexColor(_ hex: String) -> UIColor? {
        var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let rgb = UInt64(s, radix: 16) else { return nil }
        let r = CGFloat((rgb >> 16) & 0xFF) / 255.0
        let g = CGFloat((rgb >> 8) & 0xFF) / 255.0
        let b = CGFloat(rgb & 0xFF) / 255.0
        return UIColor(red: r, green: g, blue: b, alpha: 1.0)
    }

    // MARK: - 1. Background Sync, Snapshot & System Bar Theme

    @objc func setBackgroundMode(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let intervalMin = call.getInt("intervalMin") ?? 15
        let lmsUser = call.getString("lmsUser")
        let lmsPass = call.getString("lmsPass")
        let notifyHours = call.getString("notifyHours") ?? "24,3"
        let promptPerms = call.getBool("promptPermissions") ?? false

        HubBackgroundSync.shared.configure(
            enabled: enabled,
            intervalMin: intervalMin,
            lmsUser: lmsUser,
            lmsPass: lmsPass,
            notifyHoursCsv: notifyHours,
            runSoon: promptPerms
        )

        if enabled && promptPerms {
            DispatchQueue.main.async {
                UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
                    // Never fail or crash if user declines notifications
                }
            }
        }

        call.resolve([
            "ok": true,
            "enabled": enabled
        ])
    }

    @objc func consumeBgSyncSnapshot(_ call: CAPPluginCall) {
        if let payload = HubBackgroundSync.shared.consumeSnapshot() {
            call.resolve([
                "found": true,
                "payload": payload
            ])
        } else {
            call.resolve(["found": false])
        }
    }

    @objc func setSystemBarTheme(_ call: CAPPluginCall) {
        let topColor = call.getString("topColor") ?? "#fafafa"
        let isDark = call.getBool("isDark") ?? false
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.bridge?.statusBarStyle = isDark ? .lightContent : .darkContent
            if let vc = self.bridge?.viewController {
                vc.overrideUserInterfaceStyle = isDark ? .dark : .light
                if let bg = self.parseHexColor(topColor) {
                    vc.view.backgroundColor = bg
                }
                vc.setNeedsStatusBarAppearanceUpdate()
            }
        }
        call.resolve(["ok": true])
    }

    @objc func checkUsbImport(_ call: CAPPluginCall) {
        // Wired Android ADB USB push does not apply on iOS/iPadOS
        call.resolve(["found": false])
    }

    @objc func installApkUpdate(_ call: CAPPluginCall) {
        call.resolve(["ok": false, "message": "Use SideStore / AltStore on iOS"])
    }

    // MARK: - 2. Zambeel Interactive Connect & Multi-Term Silent Crawler

    @objc func connectZambeel(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let guardOnce = CallOnceGuard()
            var capturedPages: [String] = []
            var seenSet = Set<String>()

            let wv = self.makeWebView(desktopMode: false)
            let navDel = SafeWebNavDelegate()
            wv.navigationDelegate = navDel

            var authSheet: AuthWebViewController?

            let finishAndResolve = { [weak self] in
                guard let self = self, guardOnce.trySettle() else { return }
                self.evalString(wv, Self.zambeelDocExtractorJs) { extra in
                    if let extra = extra, extra.count > 30, !seenSet.contains(extra) {
                        seenSet.insert(extra)
                        capturedPages.append(extra)
                    }
                    self.fetchAllCookies { _ in
                        authSheet?.dismissProgrammatically {
                            _ = navDel
                            self.detachWebView(wv)
                        }
                        let joined = capturedPages.joined(separator: "\n\n")
                        call.resolve([
                            "ok": !joined.isEmpty,
                            "text": joined
                        ])
                    }
                }
            }

            guard let sheet = self.presentAuthSheet(
                title: "Zambeel Sync",
                banner: "Sign in — once signed in, tap Done (or browse Schedule / Assignments / Grades / Exams).",
                webView: wv,
                onDone: finishAndResolve,
                onCancel: finishAndResolve
            ) else {
                self.detachWebView(wv)
                call.reject("Unable to present Zambeel login sheet")
                return
            }
            authSheet = sheet

            func pollCapture() {
                guard !guardOnce.isSettled else { return }
                self.evalString(wv, Self.zambeelDocExtractorJs) { txt in
                    if let txt = txt, txt.count > 30, !seenSet.contains(txt) {
                        seenSet.insert(txt)
                        capturedPages.append(txt)
                    }
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) {
                    pollCapture()
                }
            }

            if let url = URL(string: "https://zambeel.lums.edu.pk/psp/ps/?cmd=login&languageCd=ENG") {
                wv.load(URLRequest(url: url))
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                pollCapture()
            }
        }
    }

    @objc func syncZambeel(_ call: CAPPluginCall) {
        let username = call.getString("username") ?? ""
        let password = call.getString("password") ?? ""

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let guardOnce = CallOnceGuard()
            var chunks: [String] = []

            let wv = self.makeWebView(desktopMode: false)
            let navDel = SafeWebNavDelegate()
            wv.navigationDelegate = navDel
            self.attachOffscreen(wv)

            let pscBase = "https://zambeel.lums.edu.pk/psc/ps/EMPLOYEE/SA/c/"
            let urls = [
                pscBase + "SA_LEARNER_SERVICES.SSR_SSENRL_LIST.GBL",
                pscBase + "SA_LEARNER_SERVICES.SSR_SSENRL_EXAM_L.GBL",
                pscBase + "SA_LEARNER_SERVICES.SSR_SSENRL_GRADE.GBL",
                pscBase + "SA_LEARNER_SERVICES.SSS_STUDENT_CENTER.GBL"
            ]
            let banners = [
                "My Class Schedule",
                "My Exam Schedule",
                "View My Grades",
                "Student Center"
            ]

            let finishOk = { [weak self] in
                guard let self = self, guardOnce.trySettle() else { return }
                _ = navDel
                self.detachWebView(wv)
                self.fetchAllCookies { _ in
                    let joined = chunks.joined(separator: "\n\n")
                    call.resolve([
                        "ok": !joined.isEmpty,
                        "text": joined
                    ])
                }
            }

            let finishExpired = { [weak self] in
                guard let self = self, guardOnce.trySettle() else { return }
                _ = navDel
                self.detachWebView(wv)
                call.resolve([
                    "ok": false,
                    "expired": true
                ])
            }

            var subjIdx = 0
            var subjTotal = -1

            func crawlSubjects() {
                guard !guardOnce.isSettled else { return }
                if subjTotal == -1 {
                    let countJs = """
                    (function(){
                      var as = Array.prototype.slice.call(document.getElementsByTagName('a'))
                        .filter(function(a){ return a.id && a.id.indexOf('GRADEBOOK') === 0; });
                      return String(Math.min(as.length, 10));
                    })()
                    """
                    self.evalString(wv, countJs) { cntRaw in
                        let n = Int(cntRaw ?? "0") ?? 0
                        subjTotal = n
                        if n <= 0 {
                            finishOk()
                        } else {
                            crawlSubjects()
                        }
                    }
                    return
                }
                if subjIdx >= subjTotal {
                    finishOk()
                    return
                }
                let cur = subjIdx
                subjIdx += 1

                let clickSubject = {
                    let clickJs = """
                    (function(){
                      var as = Array.prototype.slice.call(document.getElementsByTagName('a'))
                        .filter(function(a){ return a.id && a.id.indexOf('GRADEBOOK') === 0; });
                      var el = as[\(cur)];
                      if (!el) return '';
                      var lbl = ((el.closest('tr')||el.parentElement||el).innerText||'').replace(/\\s+/g,' ').trim().slice(0,120);
                      el.click(); return lbl;
                    })()
                    """
                    self.evalString(wv, clickJs) { lblRaw in
                        let lbl = lblRaw ?? ""
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2.4) {
                            guard !guardOnce.isSettled else { return }
                            self.evalString(wv, Self.zambeelDocExtractorJs) { pageRaw in
                                if let txt = pageRaw, txt.count > 20 {
                                    chunks.append("__PS_BANNER__\tView My Assignments - \(lbl)\n\(txt)")
                                }
                                crawlSubjects()
                            }
                        }
                    }
                }

                if cur == 0 {
                    clickSubject()
                } else {
                    if let scUrl = URL(string: urls[3]) {
                        wv.load(URLRequest(url: scUrl))
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 2.2) {
                        guard !guardOnce.isSettled else { return }
                        self.evalString(wv, Self.zambeelAdvanceTermJs) { advRaw in
                            let adv = (advRaw ?? "").hasPrefix("CLICKED:")
                            DispatchQueue.main.asyncAfter(deadline: .now() + (adv ? 2.2 : 0.3)) {
                                clickSubject()
                            }
                        }
                    }
                }
            }

            var urlStep = 0
            func nextUrl() {
                guard !guardOnce.isSettled else { return }
                if urlStep >= urls.count {
                    crawlSubjects()
                    return
                }
                let idx = urlStep
                urlStep += 1
                if let u = URL(string: urls[idx]) {
                    wv.load(URLRequest(url: u))
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) {
                    guard !guardOnce.isSettled else { return }
                    self.evalString(wv, "!!(document.getElementById('userid') || location.href.indexOf('cmd=login') >= 0)") { onLoginRaw in
                        if onLoginRaw == "true" {
                            finishExpired()
                            return
                        }
                        self.evalString(wv, Self.zambeelAdvanceTermJs) { advRaw in
                            let advRes = advRaw ?? ""
                            let clicked = advRes.hasPrefix("CLICKED:")
                            let curTermLbl = clicked ? String(advRes.dropFirst("CLICKED:".count)).trimmingCharacters(in: .whitespaces) : ""

                            let checkUpcomingOrContinue = {
                                if idx != 0 && idx != 1 {
                                    nextUrl()
                                    return
                                }
                                self.evalString(wv, Self.zambeelChangeTermJs) { chgRaw in
                                    guard chgRaw == "CLICKED" else {
                                        nextUrl()
                                        return
                                    }
                                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) {
                                        guard !guardOnce.isSettled else { return }
                                        self.evalString(wv, Self.buildSelectTermJs(desiredRole: "future")) { futRaw in
                                            guard let futRes = futRaw, futRes.hasPrefix("CLICKED:") else {
                                                nextUrl()
                                                return
                                            }
                                            let futTermLbl = String(futRes.dropFirst("CLICKED:".count)).trimmingCharacters(in: .whitespaces)
                                            DispatchQueue.main.asyncAfter(deadline: .now() + 2.3) {
                                                guard !guardOnce.isSettled else { return }
                                                let grabFuture = {
                                                    self.evalString(wv, Self.zambeelDocExtractorJs) { fTxtRaw in
                                                        if let fTxt = fTxtRaw, fTxt.count > 20 {
                                                            let prefix = (!futTermLbl.isEmpty ? "__PS_TERM__\t\(futTermLbl)\n" : "")
                                                                + "__PS_BANNER__\t\(banners[idx])\n"
                                                            chunks.append(prefix + fTxt)
                                                        }
                                                        nextUrl()
                                                    }
                                                }
                                                if idx == 0 {
                                                    self.evalString(wv, Self.zambeelListViewJs) { lvRaw in
                                                        let sw = (lvRaw == "SWITCHED")
                                                        DispatchQueue.main.asyncAfter(deadline: .now() + (sw ? 1.8 : 0.2)) {
                                                            grabFuture()
                                                        }
                                                    }
                                                } else {
                                                    grabFuture()
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            DispatchQueue.main.asyncAfter(deadline: .now() + (clicked ? 2.4 : 0.4)) {
                                guard !guardOnce.isSettled else { return }
                                let grabCurrent = {
                                    self.evalString(wv, Self.zambeelDocExtractorJs) { txtRaw in
                                        if let txt = txtRaw, txt.count > 20 {
                                            let prefix = (!curTermLbl.isEmpty ? "__PS_TERM__\t\(curTermLbl)\n" : "")
                                                + "__PS_BANNER__\t\(banners[idx])\n"
                                            chunks.append(prefix + txt)
                                        }
                                        checkUpcomingOrContinue()
                                    }
                                }
                                if idx == 0 {
                                    self.evalString(wv, Self.zambeelListViewJs) { lvRaw in
                                        let sw = (lvRaw == "SWITCHED")
                                        DispatchQueue.main.asyncAfter(deadline: .now() + (sw ? 1.8 : 0.2)) {
                                            grabCurrent()
                                        }
                                    }
                                } else {
                                    grabCurrent()
                                }
                            }
                        }
                    }
                }
            }

            // Safety timeout (55s max)
            DispatchQueue.main.asyncAfter(deadline: .now() + 55.0) {
                finishOk()
            }

            if !username.isEmpty && !password.isEmpty {
                if let loginUrl = URL(string: "https://zambeel.lums.edu.pk/psp/ps/?cmd=login&languageCd=ENG") {
                    wv.load(URLRequest(url: loginUrl))
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) {
                    guard !guardOnce.isSettled else { return }
                    let uJson = self.jsonQuote(username)
                    let pJson = self.jsonQuote(password)
                    let submitJs = """
                    (function(){
                      var u = document.getElementById('userid') || document.querySelector("input[name='userid']");
                      var p = document.getElementById('pwd') || document.querySelector("input[name='pwd']");
                      if (!u || !p) return location.href.indexOf('cmd=login') < 0 ? 'ALREADY' : 'NO_FORM';
                      u.value = \(uJson); p.value = \(pJson);
                      var btn = document.querySelector("input[name='Submit'], button[type='submit'], .ps-button");
                      if (btn) btn.click(); else if (u.form) u.form.submit();
                      return 'SUBMITTED';
                    })()
                    """
                    self.evalString(wv, submitJs) { _ in
                        var loginTries = 0
                        func pollLogin() {
                            guard !guardOnce.isSettled else { return }
                            loginTries += 1
                            let chkJs = """
                            (function(){
                              var err = document.getElementById('login_error') || document.getElementById('discovery_error');
                              if (err && (err.innerText||'').trim().length > 3) return 'INVALID';
                              if (/your\\s+user\\s+id\\s+and\\/or\\s+password\\s+are\\s+invalid/i.test((document.body&&document.body.innerText)||'')) return 'INVALID';
                              var u = document.getElementById('userid');
                              if (!u && /\\/(psp|psc)\\/ps\\//i.test(location.href) && location.href.indexOf('cmd=login') < 0) return 'OK';
                              return 'WAIT';
                            })()
                            """
                            self.evalString(wv, chkJs) { st in
                                if st == "OK" {
                                    self.fetchAllCookies { _ in
                                        nextUrl()
                                    }
                                } else if st == "INVALID" {
                                    if guardOnce.trySettle() {
                                        _ = navDel
                                        self.detachWebView(wv)
                                        call.reject("Zambeel sign-in failed — check your Roll Number / User ID and Password.")
                                    }
                                } else if loginTries >= 12 {
                                    if guardOnce.trySettle() {
                                        _ = navDel
                                        self.detachWebView(wv)
                                        call.resolve(["ok": false])
                                    }
                                } else {
                                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.75) {
                                        pollLogin()
                                    }
                                }
                            }
                        }
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
                            pollLogin()
                        }
                    }
                }
            } else {
                nextUrl()
            }
        }
    }

    // MARK: - 3. Piazza Browser Sign-In & Cookie Bridge

    @objc func connectPiazza(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let guardOnce = CallOnceGuard()
            let wv = self.makeWebView(desktopMode: false)
            let navDel = SafeWebNavDelegate()
            wv.navigationDelegate = navDel
            var authSheet: AuthWebViewController?

            let finishIfAuthed = { [weak self] in
                guard let self = self, !guardOnce.isSettled else { return }
                let curUrl = wv.url?.absoluteString ?? ""
                if curUrl.contains("/login") || curUrl.contains("/signup") { return }
                self.fetchAllCookies { cookies in
                    let (sid, _) = self.piazzaCookieSummary(from: cookies)
                    if let sid = sid, !sid.isEmpty, guardOnce.trySettle() {
                        authSheet?.dismissProgrammatically {
                            _ = navDel
                            self.detachWebView(wv)
                        }
                        call.resolve([
                            "ok": true,
                            "sessionId": sid
                        ])
                    }
                }
            }

            let handleCancel = { [weak self] in
                guard let self = self, guardOnce.trySettle() else { return }
                _ = navDel
                self.detachWebView(wv)
                call.resolve([
                    "ok": false,
                    "cancelled": true
                ])
            }

            guard let sheet = self.presentAuthSheet(
                title: "Sign in to Piazza",
                banner: nil,
                webView: wv,
                onDone: finishIfAuthed,
                onCancel: handleCancel
            ) else {
                self.detachWebView(wv)
                call.reject("Unable to present Piazza login sheet")
                return
            }
            authSheet = sheet

            func poll() {
                guard !guardOnce.isSettled else { return }
                finishIfAuthed()
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                    poll()
                }
            }

            if let u = URL(string: Self.piazzaLoginUrl) {
                wv.load(URLRequest(url: u))
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                poll()
            }
        }
    }

    @objc func getPiazzaCookie(_ call: CAPPluginCall) {
        fetchAllCookies { [weak self] cookies in
            guard let self = self else { return }
            let (sid, hdr) = self.piazzaCookieSummary(from: cookies)
            call.resolve([
                "sessionId": sid ?? "",
                "cookie": hdr
            ])
        }
    }

    // MARK: - 4. Outlook Sign-In, Background Scraper & Full Email Reader

    @objc func connectOutlook(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let guardOnce = CallOnceGuard()
            let wv = self.makeWebView(desktopMode: false)
            let navDel = SafeWebNavDelegate()
            wv.navigationDelegate = navDel
            var authSheet: AuthWebViewController?

            let checkDone = { [weak self] in
                guard let self = self, !guardOnce.isSettled else { return }
                let curUrl = wv.url?.absoluteString ?? ""
                if curUrl.contains("login.microsoftonline.com") || curUrl.contains("login.live.com") {
                    let kmsiJs = "(function(){var k=document.getElementById('KmsiCheckboxField');if(k&&!k.checked)k.click();var y=document.getElementById('idSIButton9');if(y&&(document.body.innerText||'').indexOf('Stay signed in')>=0)y.click();})()"
                    wv.evaluateJavaScript(kmsiJs, completionHandler: nil)
                }
                let onMail = curUrl.contains("outlook.cloud.microsoft/mail")
                    || curUrl.contains("outlook.office.com/mail")
                    || curUrl.contains("outlook.office365.com/mail")
                guard onMail else { return }
                self.fetchAllCookies { cookies in
                    if self.hasOutlookCookie(in: cookies), guardOnce.trySettle() {
                        authSheet?.dismissProgrammatically {
                            _ = navDel
                            self.detachWebView(wv)
                            self.syncOutlook(call)
                        }
                    }
                }
            }

            let handleCancel = { [weak self] in
                guard let self = self, guardOnce.trySettle() else { return }
                _ = navDel
                self.detachWebView(wv)
                call.resolve([
                    "ok": false,
                    "cancelled": true
                ])
            }

            guard let sheet = self.presentAuthSheet(
                title: "Sign in to LUMS Outlook",
                banner: nil,
                webView: wv,
                onDone: checkDone,
                onCancel: handleCancel
            ) else {
                self.detachWebView(wv)
                call.reject("Unable to present Outlook login sheet")
                return
            }
            authSheet = sheet

            func poll() {
                guard !guardOnce.isSettled else { return }
                checkDone()
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) {
                    poll()
                }
            }

            if let u = URL(string: Self.outlookUrl) {
                wv.load(URLRequest(url: u))
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                poll()
            }
        }
    }

    @objc func syncOutlook(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let guardOnce = CallOnceGuard()
            let wv = self.ensureHiddenOutlookWebView()
            if let u = URL(string: Self.outlookUrl) {
                wv.load(URLRequest(url: u))
            }

            var attempts = 0
            func poll() {
                guard !guardOnce.isSettled else { return }
                attempts += 1
                let kmsiTileJs = """
                (function(){
                  var k=document.getElementById('KmsiCheckboxField'); if(k&&!k.checked)k.click();
                  var y=document.getElementById('idSIButton9'); if(y&&(document.body.innerText||'').indexOf('Stay signed in')>=0){y.click();return;}
                  var pw=document.querySelector("input[name='passwd']:not([type='hidden'])");
                  if(!pw || pw.offsetParent === null) {
                    var tile=document.querySelector("[data-test-id*='@lums.edu.pk'], [data-test-id*='@']");
                    if(tile) tile.click();
                  }
                })()
                """
                wv.evaluateJavaScript(kmsiTileJs, completionHandler: nil)

                self.evalString(wv, Self.outlookScrapeJs) { raw in
                    guard !guardOnce.isSettled else { return }
                    var collecting = false
                    if let jsonStr = raw,
                       let data = jsonStr.data(using: .utf8),
                       var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        collecting = (obj["collecting"] as? Bool) ?? false
                        if (obj["ready"] as? Bool) == true, guardOnce.trySettle() {
                            self.scheduleHiddenCleanup()
                            obj["ok"] = true
                            call.resolve(obj)
                            return
                        }
                        if (obj["loginPage"] as? Bool) == true && attempts >= 7 && guardOnce.trySettle() {
                            call.resolve([
                                "ok": false,
                                "expired": true
                            ])
                            return
                        }
                    }

                    if attempts >= 36 {
                        self.fetchAllCookies { cookies in
                            guard guardOnce.trySettle() else { return }
                            call.resolve([
                                "ok": self.hasOutlookCookie(in: cookies),
                                "accountName": "Outlook",
                                "domMessages": []
                            ])
                        }
                    } else {
                        DispatchQueue.main.asyncAfter(deadline: .now() + (collecting ? 0.42 : 1.2)) {
                            poll()
                        }
                    }
                }
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                poll()
            }
        }
    }

    @objc func fetchOutlookEmail(_ call: CAPPluginCall) {
        let convId = call.getString("convId") ?? ""
        let subject = (call.getString("subject") ?? "").lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        let sender = (call.getString("sender") ?? "").lowercased().trimmingCharacters(in: .whitespacesAndNewlines)

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let guardOnce = CallOnceGuard()
            let wv = self.ensureHiddenOutlookWebView()
            let curUrl = wv.url?.absoluteString ?? ""
            let needLoad = !curUrl.contains("outlook.")
            if needLoad, let u = URL(string: Self.outlookUrl) {
                wv.load(URLRequest(url: u))
            }

            var waitRows = 0
            func clickAndRead() {
                guard !guardOnce.isSettled else { return }
                let clickJs = """
                (function() {
                  var convId = \(self.jsonQuote(convId));
                  var subj = \(self.jsonQuote(subject));
                  var sender = \(self.jsonQuote(sender));
                  var sels = ['[data-convid]', '[role="listbox"] [role="option"]', '[role="grid"] [role="row"][aria-label]', 'div[draggable="true"][aria-label]'];
                  var rows = [];
                  for (var si = 0; si < sels.length; si++) {
                    var found = Array.prototype.slice.call(document.querySelectorAll(sels[si])).filter(function(el){ return (el.innerText||'').trim().length >= 12; });
                    if (found.length > 0) { rows = found; break; }
                  }
                  if (rows.length === 0) return 'WAIT';
                  var row = convId ? rows.find(function(r){ return (r.getAttribute('data-convid') || r.getAttribute('id')) === convId; }) : null;
                  if (!row) row = rows.find(function(r){ var t=(r.innerText||'').toLowerCase(); return t.indexOf(subj.slice(0,30))>=0; });
                  if (!row && sender) row = rows.find(function(r){ var t=(r.innerText||'').toLowerCase(); return t.indexOf(sender)>=0 && t.indexOf(subj.slice(0,12))>=0; });
                  if (!row && rows.length > 0) {
                    var sc = rows[0].parentElement;
                    while (sc && sc !== document.body && sc.scrollHeight <= sc.clientHeight + 20) sc = sc.parentElement;
                    if (sc && sc !== document.body && sc.scrollTop + sc.clientHeight + 10 < sc.scrollHeight) {
                      sc.scrollTop = Math.min(sc.scrollHeight - sc.clientHeight, sc.scrollTop + Math.max(480, Math.floor(sc.clientHeight * 0.85)));
                      sc.dispatchEvent(new Event('scroll', { bubbles: true }));
                      return 'SCROLLING';
                    }
                  }
                  if (!row) return 'NOT_FOUND';
                  row.scrollIntoView({block:'center'});
                  row.click();
                  return 'CLICKED';
                })()
                """

                self.evalString(wv, clickJs) { status in
                    guard !guardOnce.isSettled else { return }
                    if (status == "WAIT" || status == "SCROLLING") && waitRows < 14 {
                        waitRows += 1
                        DispatchQueue.main.asyncAfter(deadline: .now() + (status == "SCROLLING" ? 0.32 : 0.9)) {
                            clickAndRead()
                        }
                        return
                    }
                    guard status == "CLICKED" else {
                        if guardOnce.trySettle() {
                            call.resolve(["ok": false])
                        }
                        return
                    }

                    var readAttempts = 0
                    func readPane() {
                        guard !guardOnce.isSettled else { return }
                        readAttempts += 1
                        let readJs = """
                        (function() {
                          var cands = Array.prototype.slice.call(document.querySelectorAll('[aria-label="Message body"], [id*="UniqueMessageBody"], [data-test-id="mailMessageBodyContainer"], #ReadingPaneContainerId [role="document"], [role="main"] [role="document"], [role="region"][aria-label*="reading" i]'));
                          var pane = cands.find(function(el){ return (el.innerText||'').trim().length > 15; });
                          if (!pane) return JSON.stringify({ ready: false });
                          var text = (pane.innerText || '').replace(/\\u00A0/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
                          var links = Array.prototype.slice.call(pane.querySelectorAll('a[href]')).map(function(a){ return { label: (a.innerText||a.getAttribute('title')||'').replace(/\\s+/g,' ').trim(), url: a.href }; });
                          return JSON.stringify({ ready: true, text: text, links: links });
                        })()
                        """
                        self.evalString(wv, readJs) { rRaw in
                            guard !guardOnce.isSettled else { return }
                            if let s = rRaw,
                               let data = s.data(using: .utf8),
                               var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                               (obj["ready"] as? Bool) == true,
                               guardOnce.trySettle() {
                                self.scheduleHiddenCleanup()
                                obj["ok"] = true
                                call.resolve(obj)
                                return
                            }
                            if readAttempts >= 12 {
                                if guardOnce.trySettle() {
                                    call.resolve(["ok": false])
                                }
                            } else {
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                                    readPane()
                                }
                            }
                        }
                    }

                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) {
                        readPane()
                    }
                }
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + (needLoad ? 2.2 : 0.2)) {
                clickAndRead()
            }
        }
    }

    // MARK: - 5. Slack Sign-In, Cookie Bridge, Multi-Workspace Discovery & Thread Reader

    @objc func setSlackCookie(_ call: CAPPluginCall) {
        let dCookie = call.getString("dCookie") ?? ""
        setSlackDCookieInStores(dCookie) { [weak self] in
            guard let self = self else { return }
            self.fetchAllCookies { cookies in
                let (dVal, _) = self.slackCookieSummary(from: cookies)
                call.resolve(["ok": dVal != nil])
            }
        }
    }

    @objc func getSlackCookie(_ call: CAPPluginCall) {
        fetchAllCookies { [weak self] cookies in
            guard let self = self else { return }
            let (dVal, hdr) = self.slackCookieSummary(from: cookies)
            call.resolve([
                "dCookie": dVal ?? "",
                "cookieHeader": hdr
            ])
        }
    }

    @objc func connectSlack(_ call: CAPPluginCall) {
        let mode = call.getString("mode") ?? "email"
        let targetUrl = mode.caseInsensitiveCompare("workspace") == .orderedSame
            ? Self.slackWorkspaceSigninUrl
            : Self.slackSigninUrl

        fetchAllCookies { [weak self] initialCookies in
            guard let self = self else { return }
            let previousDCookie = self.slackCookieSummary(from: initialCookies).dCookie

            self.clearCookiesMatching(domains: ["slack.com"]) {
                DispatchQueue.main.async {
                    let guardOnce = CallOnceGuard()
                    // Desktop UA prevents Slack from demanding the native iOS app while mobile content mode keeps 1:1 input sizing
                    let wv = self.makeWebView(desktopMode: false)
                    wv.customUserAgent = Self.desktopUA
                    let navDel = SafeWebNavDelegate()
                    wv.navigationDelegate = navDel
                    wv.uiDelegate = navDel
                    var authSheet: AuthWebViewController?
                    var postCookieTicks = 0
                    var navigatedToApp = false

                    let checkSlackAuthed = { [weak self] in
                        guard let self = self, !guardOnce.isSettled else { return }
                        self.fetchAllCookies { cookies in
                            guard !guardOnce.isSettled else { return }
                            let summary = self.slackCookieSummary(from: cookies)
                            let hasD = summary.dCookie != nil
                            self.evalString(wv, Self.slackExtractTeamsJs) { raw in
                                guard !guardOnce.isSettled else { return }
                                var liveTeams: [[String: Any]] = []
                                var liveLinks: [String] = []
                                if let raw = raw,
                                   let d = raw.data(using: .utf8),
                                   let parsed = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
                                    liveTeams = (parsed["teams"] as? [[String: Any]]) ?? []
                                    liveLinks = (parsed["ssbLinks"] as? [String]) ?? []
                                }
                                let curUrl = wv.url?.absoluteString ?? ""
                                if hasD && liveTeams.isEmpty && liveLinks.isEmpty {
                                    postCookieTicks += 1
                                    if !navigatedToApp && postCookieTicks >= 3 && (curUrl.contains("/signin") || curUrl.contains("checkcookie")) {
                                        navigatedToApp = true
                                        if let appU = URL(string: Self.slackAppUrl) {
                                            wv.load(URLRequest(url: appU))
                                        }
                                        return
                                    }
                                    if postCookieTicks < 8 {
                                        return
                                    }
                                }
                                if !liveTeams.isEmpty || (hasD && (!liveLinks.isEmpty || postCookieTicks >= 8)), guardOnce.trySettle() {
                                    let dVal = summary.dCookie ?? ""
                                    let hdr = summary.header
                                    authSheet?.dismissProgrammatically {
                                        _ = navDel
                                        self.detachWebView(wv)
                                        if !liveTeams.isEmpty {
                                            self.ioQueue.async {
                                                let session = self.makeSlackHttpSession()
                                                defer { session.finishTasksAndInvalidate() }
                                                if let res = self.runSlackSyncWithTeams(liveTeams, dCookie: dVal, cookieHeader: hdr, session: session) {
                                                    call.resolve(res)
                                                } else {
                                                    self.syncSlack(call)
                                                }
                                            }
                                        } else {
                                            self.syncSlack(call)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    navDel.customPolicyHandler = { _, url in
                        let abs = url.absoluteString.lowercased()
                        if abs.contains("accounts.google.com") || abs.contains("appleid.apple.com") {
                            return .cancel
                        }
                        let scheme = (url.scheme ?? "").lowercased()
                        if scheme == "http" || scheme == "https" {
                            if abs.contains("apps.apple.com") || abs.contains("slack.com/downloads") {
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { checkSlackAuthed() }
                                return .cancel
                            }
                            return .allow
                        }
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { checkSlackAuthed() }
                        return .cancel
                    }

                    navDel.onFinishNavigation = { view, _ in
                        checkSlackAuthed()
                        guard !guardOnce.isSettled else { return }
                        let helperJs = """
                        (function() {
                          try {
                            window.open = function(u) { if (u && typeof u === 'string' && /^https?:/i.test(u)) { window.location.href = u; } return window; };
                            Array.prototype.slice.call(document.querySelectorAll('a[target="_blank"]')).forEach(function(a){ a.removeAttribute('target'); });
                            var st = document.getElementById('__lums_slack_css');
                            if (!st) {
                              st = document.createElement('style');
                              st.id = '__lums_slack_css';
                              st.textContent = '#google_login_button, [data-qa="google_login_button"], #apple_login_button, [data-qa="apple_login_button"], .c-google_login, .c-apple_login, .c-horizontal_content_rule, [data-qa="ssb_redirect_open_in_app"] { display: none !important; } body { padding-top: 4px !important; }';
                              document.head.appendChild(st);
                            }
                            var inp = document.querySelector('input[type="email"], input[data-qa="signin_email_input"], input[data-qa="signin_domain_input"], input[name="domain"]');
                            if (inp && !window.__lumsFocused) { window.__lumsFocused = true; inp.focus(); }
                          } catch(e) {}
                        })()
                        """
                        view.evaluateJavaScript(helperJs, completionHandler: nil)
                    }

                    let banner = mode.caseInsensitiveCompare("workspace") == .orderedSame
                        ? "Enter your workspace domain (e.g. cs200-fall26), then sign in with email & password."
                        : "Enter your email (works for Google & LUMS emails too) — Slack sends a 6-digit code."

                    let handleCancel = { [weak self] in
                        guard let self = self, guardOnce.trySettle() else { return }
                        _ = navDel
                        self.detachWebView(wv)
                        let finishCancel = {
                            call.resolve([
                                "ok": false,
                                "cancelled": true
                            ])
                        }
                        if let prev = previousDCookie, !prev.isEmpty {
                            self.setSlackDCookieInStores(prev) { finishCancel() }
                        } else {
                            finishCancel()
                        }
                    }

                    guard let sheet = self.presentAuthSheet(
                        title: "Sign in to Slack",
                        banner: banner,
                        webView: wv,
                        onDone: checkSlackAuthed,
                        onCancel: handleCancel
                    ) else {
                        self.detachWebView(wv)
                        call.reject("Unable to present Slack login sheet")
                        return
                    }
                    authSheet = sheet

                    func poll() {
                        guard !guardOnce.isSettled else { return }
                        checkSlackAuthed()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
                            poll()
                        }
                    }

                    if let u = URL(string: targetUrl) {
                        wv.load(URLRequest(url: u))
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
                        poll()
                    }
                }
            }
        }
    }

    // MARK: - Slack HTTP Engine (URLSession)

    private final class SlackNoRedirectDelegate: NSObject, URLSessionTaskDelegate {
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

    private func makeSlackHttpSession() -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 12
        cfg.timeoutIntervalForResource = 25
        cfg.httpShouldSetCookies = false
        return URLSession(configuration: cfg, delegate: SlackNoRedirectDelegate(), delegateQueue: nil)
    }

    private func syncDataTask(_ req: URLRequest, in session: URLSession) -> (Data?, HTTPURLResponse?) {
        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: HTTPURLResponse?
        session.dataTask(with: req) { d, r, _ in
            outData = d
            outResp = r as? HTTPURLResponse
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 14)
        return (outData, outResp)
    }

    private func httpGetWithCookies(urlStr: String, cookieHeader: String, session: URLSession) -> String {
        var curUrl = urlStr
        for _ in 0..<6 {
            guard let u = URL(string: curUrl) else { break }
            var req = URLRequest(url: u)
            req.httpMethod = "GET"
            req.setValue(Self.desktopUA, forHTTPHeaderField: "User-Agent")
            req.setValue("text/html,application/xhtml+xml,application/json,*/*", forHTTPHeaderField: "Accept")
            if !cookieHeader.isEmpty {
                req.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
            }
            let (data, resp) = syncDataTask(req, in: session)
            guard let http = resp else { break }
            if (300..<400).contains(http.statusCode) {
                guard let loc = http.value(forHTTPHeaderField: "Location"), !loc.isEmpty else { break }
                if loc.lowercased().hasPrefix("slack://") || loc.lowercased().hasPrefix("intent://") { break }
                if let next = URL(string: loc, relativeTo: u)?.absoluteURL {
                    curUrl = next.absoluteString
                    continue
                }
                break
            }
            guard let data = data else { return "" }
            return String(data: data, encoding: .utf8) ?? ""
        }
        return ""
    }

    private func urlEncode(_ s: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    private func slackApiPost(
        token: String,
        method: String,
        params: [String: String],
        cookieHeader: String,
        session: URLSession
    ) -> [String: Any] {
        guard let u = URL(string: "https://slack.com/api/\(method)") else { return [:] }
        var req = URLRequest(url: u)
        req.httpMethod = "POST"
        req.setValue(Self.desktopUA, forHTTPHeaderField: "User-Agent")
        req.setValue("https://app.slack.com", forHTTPHeaderField: "Origin")
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        if !cookieHeader.isEmpty {
            req.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        }
        var parts = ["token=\(urlEncode(token))"]
        for (k, v) in params {
            parts.append("\(urlEncode(k))=\(urlEncode(v))")
        }
        req.httpBody = parts.joined(separator: "&").data(using: .utf8)
        let (data, _) = syncDataTask(req, in: session)
        guard let data = data,
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return [:]
        }
        return obj
    }

    private func firstMatch(_ pattern: String, in text: String, options: NSRegularExpression.Options = []) -> [String]? {
        guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return nil }
        let ns = text as NSString
        guard let m = re.firstMatch(in: text, options: [], range: NSRange(location: 0, length: ns.length)) else {
            return nil
        }
        var groups: [String] = []
        for idx in 0..<m.numberOfRanges {
            let r = m.range(at: idx)
            groups.append(r.location != NSNotFound ? ns.substring(with: r) : "")
        }
        return groups
    }

    private func allMatches(_ pattern: String, in text: String, options: NSRegularExpression.Options = []) -> [String] {
        guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return [] }
        let ns = text as NSString
        return re.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length)).map {
            ns.substring(with: $0.range(at: 0))
        }
    }

    private func discoverSlackTeamsHttp(cookieHeader: String, session: URLSession) -> [[String: Any]] {
        var teams: [[String: Any]] = []
        var seenIds = Set<String>()
        var ssbUrls: [String] = []
        var ssbSet = Set<String>()

        let discoveryPages = [
            "https://slack.com/signin",
            "https://my.slack.com/ssb/signin_redirect",
            "https://app.slack.com/"
        ]

        for pageUrl in discoveryPages {
            let html = httpGetWithCookies(urlStr: pageUrl, cookieHeader: cookieHeader, session: session)
            if html.isEmpty { continue }

            if let tokMatch = firstMatch("xoxc-[0-9a-zA-Z-]+", in: html),
               let tidMatch = firstMatch("\"team_id\"\\s*:\\s*\"(T[A-Z0-9]+)\"|/client/(T[A-Z0-9]+)", in: html, options: [.caseInsensitive]) {
                let tid = !tidMatch[1].isEmpty ? tidMatch[1] : (tidMatch.count > 2 ? tidMatch[2] : "")
                if !tid.isEmpty && !seenIds.contains(tid) {
                    seenIds.insert(tid)
                    let name = firstMatch("\"team_name\"\\s*:\\s*\"([^\"]+)\"", in: html)?[1] ?? "Slack"
                    let uid = firstMatch("\"user_id\"\\s*:\\s*\"(U[A-Z0-9]+)\"", in: html)?[1] ?? ""
                    teams.append([
                        "id": tid,
                        "name": name,
                        "token": tokMatch[0],
                        "userId": uid
                    ])
                }
            }

            let foundLinks = allMatches("https://[a-zA-Z0-9-]+\\.slack\\.com/ssb/redirect[^\"'\\s<>]*", in: html, options: [.caseInsensitive])
            for rawLink in foundLinks {
                let clean = rawLink.replacingOccurrences(of: "&amp;", with: "&")
                if !ssbSet.contains(clean) {
                    ssbSet.insert(clean)
                    ssbUrls.append(clean)
                }
            }
            if !ssbUrls.isEmpty { break }
        }

        var orderedLinks: [String] = []
        for u in ssbUrls where firstMatch("(26|27|fall|spring)", in: u, options: [.caseInsensitive]) != nil {
            orderedLinks.append(u)
        }
        for u in ssbUrls where !orderedLinks.contains(u) {
            orderedLinks.append(u)
        }

        for href in orderedLinks.prefix(6) {
            let html = httpGetWithCookies(urlStr: href, cookieHeader: cookieHeader, session: session)
            guard let tm = firstMatch("xoxc-[0-9a-zA-Z-]+", in: html),
                  let idm = firstMatch("\"team_id\"\\s*:\\s*\"(T[A-Z0-9]+)\"|/client/(T[A-Z0-9]+)", in: html, options: [.caseInsensitive]) else {
                continue
            }
            let tid = !idm[1].isEmpty ? idm[1] : (idm.count > 2 ? idm[2] : "")
            if tid.isEmpty || seenIds.contains(tid) { continue }
            seenIds.insert(tid)

            let domain = firstMatch("https?://([a-zA-Z0-9-]+)\\.slack\\.com", in: href, options: [.caseInsensitive])?[1] ?? "Slack"
            let name = firstMatch("\"team_name\"\\s*:\\s*\"([^\"]+)\"", in: html)?[1] ?? domain
            let uid = firstMatch("\"user_id\"\\s*:\\s*\"(U[A-Z0-9]+)\"", in: html)?[1] ?? ""

            teams.append([
                "id": tid,
                "name": name,
                "domain": domain,
                "token": tm[0],
                "userId": uid
            ])
        }

        return teams
    }

    private func runSlackSyncWithTeams(
        _ teams: [[String: Any]],
        dCookie: String,
        cookieHeader: String,
        session: URLSession
    ) -> [String: Any]? {
        var allMsgs: [[String: Any]] = []
        var validTeams: [[String: Any]] = []
        var workspaceNames: [String] = []

        for team in teams.prefix(5) {
            let token = (team["token"] as? String) ?? ""
            let teamId = (team["id"] as? String) ?? "T0"
            let teamName = (team["name"] as? String) ?? "Slack"
            let myUserId = (team["userId"] as? String) ?? ""
            if token.isEmpty { continue }

            let conv = slackApiPost(
                token: token,
                method: "users.conversations",
                params: [
                    "types": "public_channel,private_channel,im",
                    "exclude_archived": "true",
                    "limit": "45"
                ],
                cookieHeader: cookieHeader,
                session: session
            )
            guard (conv["ok"] as? Bool) == true else { continue }
            validTeams.append(team)
            workspaceNames.append(teamName)

            var userCache: [String: String] = [:]
            guard let chs = conv["channels"] as? [[String: Any]] else { continue }

            for ch in chs.prefix(12) {
                let chId = (ch["id"] as? String) ?? ""
                let chName = (ch["name"] as? String) ?? "channel"
                let isIm = (ch["is_im"] as? Bool) ?? false
                if chId.isEmpty { continue }

                let hist = slackApiPost(
                    token: token,
                    method: "conversations.history",
                    params: ["channel": chId, "limit": "8"],
                    cookieHeader: cookieHeader,
                    session: session
                )
                guard (hist["ok"] as? Bool) == true,
                      let msgs = hist["messages"] as? [[String: Any]] else { continue }

                for m in msgs {
                    let subtype = (m["subtype"] as? String) ?? ""
                    if !subtype.isEmpty && subtype != "bot_message" && subtype != "thread_broadcast" {
                        continue
                    }
                    let txt = ((m["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    if txt.isEmpty { continue }

                    var author = (m["username"] as? String) ?? ""
                    if author.isEmpty {
                        let uid = (m["user"] as? String) ?? ""
                        if uid.isEmpty {
                            author = "Slack"
                        } else if let cached = userCache[uid] {
                            author = cached
                        } else {
                            let uRes = slackApiPost(
                                token: token,
                                method: "users.info",
                                params: ["user": uid],
                                cookieHeader: cookieHeader,
                                session: session
                            )
                            let uObj = uRes["user"] as? [String: Any]
                            let prof = uObj?["profile"] as? [String: Any]
                            let pReal = (prof?["real_name"] as? String) ?? ""
                            let pDisp = (prof?["display_name"] as? String) ?? ""
                            let uReal = (uObj?["real_name"] as? String) ?? ""
                            let resolved = !pReal.isEmpty ? pReal : (!pDisp.isEmpty ? pDisp : (!uReal.isEmpty ? uReal : uid))
                            userCache[uid] = resolved
                            author = resolved
                        }
                    }

                    allMsgs.append([
                        "teamId": teamId,
                        "workspace": teamName,
                        "userId": myUserId,
                        "channelId": chId,
                        "channelName": chName,
                        "isIm": isIm,
                        "author": author,
                        "text": txt,
                        "ts": (m["ts"] as? String) ?? "",
                        "replyCount": (m["reply_count"] as? Int) ?? 0
                    ])
                }
            }
        }

        guard !validTeams.isEmpty else { return nil }
        return [
            "ok": true,
            "account": workspaceNames.joined(separator: ", "),
            "dCookie": dCookie,
            "teams": validTeams,
            "messages": allMsgs
        ]
    }

    @objc func syncSlack(_ call: CAPPluginCall) {
        let passedDCookie = call.getString("dCookie") ?? ""
        let savedTeamsJson = call.getString("teamsJson") ?? ""

        let proceedWithCookies = { [weak self] in
            guard let self = self else { return }
            self.fetchAllCookies { cookies in
                let (dVal, cookieHeader) = self.slackCookieSummary(from: cookies)
                guard let dCookie = dVal, !dCookie.isEmpty else {
                    call.resolve([
                        "ok": false,
                        "expired": true
                    ])
                    return
                }

                self.ioQueue.async {
                    let session = self.makeSlackHttpSession()
                    defer { session.finishTasksAndInvalidate() }

                    var teams: [[String: Any]] = []
                    if savedTeamsJson.hasPrefix("["),
                       let data = savedTeamsJson.data(using: .utf8),
                       let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] {
                        teams = arr.filter { (($0["token"] as? String) ?? "").hasPrefix("xox") }
                    }

                    if teams.isEmpty {
                        teams = self.discoverSlackTeamsHttp(cookieHeader: cookieHeader, session: session)
                    }

                    if let res = self.runSlackSyncWithTeams(teams, dCookie: dCookie, cookieHeader: cookieHeader, session: session) {
                        call.resolve(res)
                        return
                    }

                    // Retry with fresh HTTP workspace discovery if cached tokens expired
                    if !savedTeamsJson.isEmpty {
                        let fresh = self.discoverSlackTeamsHttp(cookieHeader: cookieHeader, session: session)
                        if !fresh.isEmpty,
                           let retryRes = self.runSlackSyncWithTeams(fresh, dCookie: dCookie, cookieHeader: cookieHeader, session: session) {
                            call.resolve(retryRes)
                            return
                        }
                    }

                    self.syncSlackViaHiddenWebView(call, dCookie: dCookie, cookieHeader: cookieHeader)
                }
            }
        }

        if !passedDCookie.isEmpty {
            setSlackDCookieInStores(passedDCookie) { proceedWithCookies() }
        } else {
            proceedWithCookies()
        }
    }

    private func syncSlackViaHiddenWebView(_ call: CAPPluginCall, dCookie: String, cookieHeader: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let guardOnce = CallOnceGuard()
            let wv = self.ensureHiddenSlackWebView()
            if let u = URL(string: Self.slackAppUrl) {
                wv.load(URLRequest(url: u))
            }

            var attempts = 0
            var jumpedWorkspace = false
            func poll() {
                guard !guardOnce.isSettled else { return }
                attempts += 1
                self.evalString(wv, Self.slackExtractTeamsJs) { val in
                    guard !guardOnce.isSettled else { return }
                    var liveTeams: [[String: Any]] = []
                    var liveLinks: [String] = []
                    if let val = val,
                       let data = val.data(using: .utf8),
                       let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        liveTeams = (parsed["teams"] as? [[String: Any]]) ?? []
                        liveLinks = (parsed["ssbLinks"] as? [String]) ?? []
                    }
                    if !liveTeams.isEmpty, guardOnce.trySettle() {
                        self.scheduleHiddenCleanup()
                        self.ioQueue.async {
                            let session = self.makeSlackHttpSession()
                            defer { session.finishTasksAndInvalidate() }
                            if let res = self.runSlackSyncWithTeams(liveTeams, dCookie: dCookie, cookieHeader: cookieHeader, session: session) {
                                call.resolve(res)
                            } else {
                                call.resolve(["ok": false])
                            }
                        }
                        return
                    }
                    if !liveLinks.isEmpty && !jumpedWorkspace {
                        jumpedWorkspace = true
                        if let firstU = URL(string: liveLinks[0]) {
                            wv.load(URLRequest(url: firstU))
                        }
                    }
                    if attempts >= 15 {
                        if guardOnce.trySettle() {
                            self.scheduleHiddenCleanup()
                            call.resolve(["ok": false])
                        }
                    } else {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                            poll()
                        }
                    }
                }
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                poll()
            }
        }
    }

    @objc func fetchSlackThread(_ call: CAPPluginCall) {
        let token = call.getString("token") ?? ""
        let channelId = call.getString("channelId") ?? ""
        let ts = call.getString("ts") ?? ""
        guard !token.isEmpty, !channelId.isEmpty, !ts.isEmpty else {
            call.resolve(["ok": false])
            return
        }

        fetchAllCookies { [weak self] cookies in
            guard let self = self else { return }
            let cookieHeader = self.slackCookieSummary(from: cookies).header
            self.ioQueue.async {
                let session = self.makeSlackHttpSession()
                defer { session.finishTasksAndInvalidate() }

                let rep = self.slackApiPost(
                    token: token,
                    method: "conversations.replies",
                    params: ["channel": channelId, "ts": ts, "limit": "30"],
                    cookieHeader: cookieHeader,
                    session: session
                )
                guard (rep["ok"] as? Bool) == true else {
                    call.resolve(["ok": false])
                    return
                }
                var replies: [[String: Any]] = []
                var userCache: [String: String] = [:]
                if let msgs = rep["messages"] as? [[String: Any]], msgs.count > 1 {
                    for r in msgs.dropFirst() {
                        let rTxt = ((r["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                        if rTxt.isEmpty { continue }
                        var author = (r["username"] as? String) ?? ""
                        if author.isEmpty {
                            let uid = (r["user"] as? String) ?? ""
                            if let cached = userCache[uid] {
                                author = cached
                            } else if !uid.isEmpty {
                                let uRes = self.slackApiPost(
                                    token: token,
                                    method: "users.info",
                                    params: ["user": uid],
                                    cookieHeader: cookieHeader,
                                    session: session
                                )
                                let uObj = uRes["user"] as? [String: Any]
                                let prof = uObj?["profile"] as? [String: Any]
                                let pReal = (prof?["real_name"] as? String) ?? ""
                                let uReal = (uObj?["real_name"] as? String) ?? ""
                                author = !pReal.isEmpty ? pReal : (!uReal.isEmpty ? uReal : uid)
                                userCache[uid] = author
                            } else {
                                author = "Slack"
                            }
                        }
                        replies.append([
                            "author": author,
                            "text": rTxt,
                            "ts": (r["ts"] as? String) ?? ""
                        ])
                    }
                }
                call.resolve([
                    "ok": true,
                    "replies": replies
                ])
            }
        }
    }

    // MARK: - 6. Disconnect & Offscreen WebView Lifecycle

    @objc func disconnectWeb(_ call: CAPPluginCall) {
        let service = (call.getString("service") ?? "").lowercased()
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let domains: [String]
            switch service {
            case "slack":
                domains = ["slack.com"]
                self.destroyHiddenWebViews()
            case "piazza":
                domains = ["piazza.com"]
            case "outlook":
                domains = ["outlook.cloud.microsoft", "outlook.office.com", "outlook.office365.com", "microsoftonline.com", "live.com"]
                self.destroyHiddenWebViews()
            case "zambeel":
                domains = ["zambeel.lums.edu.pk"]
            case "lms":
                domains = ["lms.lums.edu.pk"]
            default:
                domains = []
                self.destroyHiddenWebViews()
            }
            self.clearCookiesMatching(domains: domains) {
                call.resolve(["ok": true])
            }
        }
    }

    private func ensureHiddenOutlookWebView() -> WKWebView {
        if let existing = hiddenOutlookWebView {
            scheduleHiddenCleanup()
            return existing
        }
        let wv = makeWebView(desktopMode: true)
        let del = SafeWebNavDelegate()
        wv.navigationDelegate = del
        attachOffscreen(wv)
        hiddenOutlookWebView = wv
        hiddenOutlookDelegate = del
        scheduleHiddenCleanup()
        return wv
    }

    private func ensureHiddenSlackWebView() -> WKWebView {
        if let existing = hiddenSlackWebView {
            scheduleHiddenCleanup()
            return existing
        }
        let wv = makeWebView(desktopMode: true)
        let del = SafeWebNavDelegate()
        wv.navigationDelegate = del
        attachOffscreen(wv)
        hiddenSlackWebView = wv
        hiddenSlackDelegate = del
        scheduleHiddenCleanup()
        return wv
    }

    private func scheduleHiddenCleanup() {
        hiddenCleanupWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.destroyHiddenWebViews()
        }
        hiddenCleanupWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 90.0, execute: item)
    }

    private func destroyHiddenWebViews() {
        hiddenCleanupWorkItem?.cancel()
        hiddenCleanupWorkItem = nil
        if let wv = hiddenOutlookWebView {
            detachWebView(wv)
            hiddenOutlookWebView = nil
            hiddenOutlookDelegate = nil
        }
        if let wv = hiddenSlackWebView {
            detachWebView(wv)
            hiddenSlackWebView = nil
            hiddenSlackDelegate = nil
        }
    }
}
