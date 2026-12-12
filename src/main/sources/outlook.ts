import { BrowserWindow } from 'electron'
import type { Course, Email, InboxDetail, InboxLink, SourceData } from '../../shared/types'
import type { Store } from '../store'
import { emptySourceData } from '../store'
import type { DataSource, SyncLog } from '../hub'
import {
  AuthError,
  extractLinks,
  openSignInWindow,
  parseCourseCode,
  partition,
  persistSessionCookies,
  shortHash,
  stripHtml,
  toIso
} from './common'

const PARTITION = 'outlook'
const OUTLOOK_URL = 'https://outlook.cloud.microsoft/mail/'

type Any = Record<string, any>

/**
 * Connects to LUMS Microsoft 365 Outlook (`@lums.edu.pk`).
 * You sign in through Microsoft's normal login page (including 2FA / Authenticator).
 */
export class OutlookSource implements DataSource {
  id = 'outlook' as const
  label = 'Outlook'
  private lastWebSyncAt = 0
  private readerWin: BrowserWindow | null = null
  private readerIdleTimer: NodeJS.Timeout | null = null
  private readerLock: Promise<any> = Promise.resolve()

  constructor(
    private store: Store,
    private parent: () => BrowserWindow | null,
    private getKnownCourses: () => Course[] = () => []
  ) {}

  private get ses() {
    return partition(PARTITION)
  }

  isConnected(): boolean {
    return !!this.store.meta('outlook').connected
  }

  async probeExistingSession(): Promise<boolean> {
    if (this.store.meta('outlook').connected) return true
    const who = await this.whoAmI()
    if (who) {
      const meta = this.store.meta('outlook')
      meta.connected = true
      meta.account = who
      meta.lastError = undefined
      this.store.save()
      return true
    }
    return false
  }

  /** Check if the user has completed Microsoft sign-in inside the window or session. */
  private async whoAmI(win?: BrowserWindow): Promise<string | null> {
    if (win && !win.isDestroyed()) {
      try {
        const u = win.webContents.getURL()
        if (/outlook\.(office|office365|live|cloud)\.(com|microsoft)\/mail/i.test(u)) {
          const info = await win.webContents.executeJavaScript(
            `(() => {
              let email = null;
              let displayName = null;
              const titleMatch = (document.title || '').match(/^Mail\\s*-\\s*(.+?)\\s*-\\s*Outlook/i);
              if (titleMatch) displayName = titleMatch[1].trim();

              for (const store of [window.localStorage, window.sessionStorage]) {
                try {
                  for (let i = 0; i < store.length; i++) {
                    const k = store.key(i) || '';
                    const v = store.getItem(k) || '';
                    const keyMail = k.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);
                    if (keyMail && !email) email = keyMail[1];
                    if (v.includes('@lums.edu.pk') || (k.toLowerCase().includes('account') && v.includes('"username"'))) {
                      try {
                        const parsed = JSON.parse(v);
                        if (parsed && (parsed.username || parsed.name)) {
                          if (parsed.username) email = parsed.username;
                          if (parsed.name) displayName = parsed.name;
                        }
                      } catch {}
                    }
                  }
                } catch {}
              }
              if (displayName && email) return displayName + ' (' + email + ')';
              if (displayName) return displayName;
              if (email) return email;

              const folderPane = document.querySelector('[data-convid], [role="tree"], [data-app-section="NavigationPane"], [aria-label*="Inbox"], #MainModule');
              if (folderPane) return 'Signed in to Outlook';
              return null;
            })()`
          )
          if (info) return String(info)
        }
      } catch {
        /* ignore */
      }
    }

    // Check cookies in the persist:outlook partition (both outlook.cloud.microsoft and outlook.office.com)
    try {
      const cookies = await this.ses.cookies.get({})
      const hasOwa = cookies.some(
        (c) =>
          (c.domain?.includes('outlook.office') ||
            c.domain?.includes('outlook.cloud.microsoft') ||
            c.domain?.includes('cloud.microsoft') ||
            c.domain?.includes('office.com')) &&
          (c.name === 'DefaultAnchorMailbox' ||
            c.name === 'OWAAppIdType' ||
            c.name === 'OIDC' ||
            c.name.startsWith('OpenIdConnect'))
      )
      if (hasOwa) {
        const anchor = cookies.find((c) => c.name === 'DefaultAnchorMailbox')?.value
        if (anchor && anchor.includes('@')) return decodeURIComponent(anchor)
        return this.store.meta('outlook').account ?? 'Signed in'
      }
    } catch {
      /* ignore */
    }
    return null
  }

  private check = async (win?: BrowserWindow) => {
    return (await this.whoAmI(win)) !== null
  }

  async connect(): Promise<boolean> {
    const ok = await openSignInWindow({
      partitionId: PARTITION,
      url: OUTLOOK_URL,
      title: 'Sign in to LUMS Outlook (Microsoft 365)',
      check: this.check,
      parent: this.parent()
    })
    if (ok) {
      await persistSessionCookies(this.ses, 'office')
      await persistSessionCookies(this.ses, 'microsoft')
      const meta = this.store.meta('outlook')
      meta.connected = true
      meta.account = (await this.whoAmI().catch(() => null)) ?? 'Signed in'
      meta.lastError = undefined
      this.store.save()
    }
    return ok
  }

  async disconnect(): Promise<void> {
    await this.ses.clearStorageData()
    const meta = this.store.meta('outlook')
    meta.connected = false
    meta.account = undefined
    this.store.save()
  }

  async sync(prev: SourceData, log: SyncLog): Promise<SourceData> {
    const meta = this.store.meta('outlook')
    const out = emptySourceData()
    const knownCourses = this.getKnownCourses()

    if (meta.connected) {
      // Refresh Outlook at most every 5 minutes unless we have fewer than 12 cached emails
      if (prev.emails.length >= 12 && Date.now() - this.lastWebSyncAt < 5 * 60_000) {
        out.emails.push(...prev.emails)
        out.events.push(...prev.events)
        log(`Emails: ${out.emails.length} cached (next web check in ${Math.ceil((5 * 60_000 - (Date.now() - this.lastWebSyncAt)) / 60_000)}m)`)
      } else {
        try {
          await this.syncFromWebSession(out, knownCourses, log)
          // Preserve previously cached full email bodies/links & retain recent history up to 80 emails
          const prevById = new Map(prev.emails.map((e) => [e.id, e]))
          const seenIds = new Set<string>()
          for (const em of out.emails) {
            seenIds.add(em.id)
            const old = prevById.get(em.id)
            if (old?.body && !em.body) em.body = old.body
            if (old?.links?.length && !em.links?.length) em.links = old.links
          }
          for (const old of prev.emails) {
            if (!seenIds.has(old.id) && out.emails.length < 80) {
              seenIds.add(old.id)
              out.emails.push(old)
            }
          }
          out.emails.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
          this.lastWebSyncAt = Date.now()
        } catch (err) {
          log(`Outlook web sync: ${(err as Error).message}`)
          throw err
        }
      }
    }

    return out
  }

  private async syncFromWebSession(out: SourceData, knownCourses: Course[], log: SyncLog): Promise<void> {
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 850,
      webPreferences: { partition: `persist:${PARTITION}`, contextIsolation: true, nodeIntegration: false }
    })

    try {
      await win.loadURL(OUTLOOK_URL)
      // Wait up to 14 seconds for either MSAL tokens or the inbox DOM ([data-convid]) to be ready
      const payload = await new Promise<Any>((resolve) => {
        let settled = false
        let polling = false
        const finish = (val: Any) => {
          if (settled) return
          settled = true
          clearInterval(timer)
          clearTimeout(timeout)
          resolve(val)
        }

        const poll = async () => {
          if (settled || polling || win.isDestroyed()) return
          polling = true
          try {
          const url = win.webContents.getURL()
          if (/login\.microsoftonline\.com|login\.live\.com/i.test(url)) {
            // Auto-confirm Microsoft's "Stay signed in?" prompt (#idSIButton9) or click signed-in @lums.edu.pk tile!
            await win.webContents
              .executeJavaScript(`
                (() => {
                  const kmsi = document.getElementById('KmsiCheckboxField');
                  const yesBtn = document.getElementById('idSIButton9');
                  if (kmsi && yesBtn) {
                    kmsi.checked = true;
                    yesBtn.click();
                    return;
                  }
                  if (yesBtn && (document.body?.innerText || '').includes('Stay signed in')) {
                    yesBtn.click();
                    return;
                  }
                  const pw = document.querySelector("input[name='passwd']:not([type='hidden'])");
                  if (!pw || pw.offsetParent === null) {
                    const tile = document.querySelector("[data-test-id*='@lums.edu.pk'], [data-test-id*='@']");
                    if (tile) tile.click();
                  }
                })()
              `)
              .catch(() => undefined)
            return
          }
          try {
            const res = await win.webContents.executeJavaScript(`
              (async () => {
                let graphToken = null;
                let accountName = null;
                let emailAddr = null;

                const titleMatch = (document.title || '').match(/^Mail\\s*-\\s*(.+?)\\s*-\\s*Outlook/i);
                const titleName = titleMatch ? titleMatch[1].trim() : null;

                for (const store of [window.localStorage, window.sessionStorage]) {
                  try {
                    for (let i = 0; i < store.length; i++) {
                      const k = store.key(i) || '';
                      const v = store.getItem(k) || '';
                      const keyMail = k.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);
                      if (keyMail && !emailAddr) emailAddr = keyMail[1];
                      if (!v.startsWith('{')) continue;
                      const obj = JSON.parse(v);
                      if (obj && obj.credentialType === 'AccessToken' && obj.secret) {
                        const target = String(obj.target || '').toLowerCase();
                        if (target.includes('graph.microsoft.com') && (target.includes('mail') || target.includes('calendars'))) {
                          graphToken = obj.secret;
                        }
                      }
                      if (obj && obj.username && obj.username.includes('@')) {
                        emailAddr = obj.username;
                        accountName = obj.name ? obj.name + ' (' + obj.username + ')' : obj.username;
                      }
                    }
                  } catch {}
                }
                if (!accountName) {
                  if (titleName && emailAddr) accountName = titleName + ' (' + emailAddr + ')';
                  else if (titleName) accountName = titleName;
                  else if (emailAddr) accountName = emailAddr;
                }

                // 1) If we have a Graph token with Mail scope, fetch messages & calendar events via Graph
                if (graphToken) {
                  try {
                    const mRes = await fetch('https://graph.microsoft.com/v1.0/me/messages?$top=60&$select=id,subject,bodyPreview,body,from,receivedDateTime,webLink,importance,isRead', {
                      headers: { Authorization: 'Bearer ' + graphToken }
                    });
                    if (mRes.ok) {
                      const mJson = await mRes.json();
                      let cJson = { value: [] };
                      const start = new Date(Date.now() - 7 * 86400000).toISOString();
                      const end = new Date(Date.now() + 30 * 86400000).toISOString();
                      const cRes = await fetch('https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=' + encodeURIComponent(start) + '&endDateTime=' + encodeURIComponent(end) + '&$top=50', {
                        headers: { Authorization: 'Bearer ' + graphToken }
                      }).catch(() => null);
                      if (cRes && cRes.ok) cJson = await cRes.json();
                      return { ready: true, mode: 'graph', accountName, messages: mJson.value || [], events: cJson.value || [] };
                    }
                  } catch {}
                }

                // 2) Multi-scroll virtualized DOM harvester (collects 50+ emails across OWA's virtual scroll list!)
                const rowSelectors = [
                  '[data-convid]',
                  '[role="listbox"] [role="option"]',
                  '[role="grid"] [role="row"][aria-label]',
                  'div[draggable="true"][aria-label]'
                ];
                const queryRows = () => {
                  for (const sel of rowSelectors) {
                    const found = Array.from(document.querySelectorAll(sel)).filter(el => (el.innerText || '').trim().length >= 12);
                    if (found.length > 0) return found;
                  }
                  return [];
                };
                const initialRows = queryRows();
                if (initialRows.length === 0) return { ready: false };

                // Give OWA 400ms to finish mounting initial batch if it just started rendering
                await new Promise(r => setTimeout(r, 400));

                const findScroller = (el) => {
                  let cur = el ? el.parentElement : null;
                  while (cur && cur !== document.body && cur !== document.documentElement) {
                    const st = window.getComputedStyle(cur);
                    if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) {
                      return cur;
                    }
                    cur = cur.parentElement;
                  }
                  cur = el ? el.parentElement : null;
                  while (cur && cur !== document.body && cur !== document.documentElement) {
                    if (cur.scrollHeight > cur.clientHeight + 40) return cur;
                    cur = cur.parentElement;
                  }
                  return null;
                };

                const collected = new Map();
                const harvest = () => {
                  const curRows = queryRows();
                  for (let i = 0; i < curRows.length; i++) {
                    const el = curRows[i];
                    const text = (el.innerText || '').trim();
                    if (text.length < 12) continue;
                    const aria = el.getAttribute('aria-label') || '';
                    const convId = el.getAttribute('data-convid') || el.getAttribute('id') || '';
                    const key = convId || (aria ? aria.slice(0, 120) : text.slice(0, 120));
                    if (!collected.has(key)) {
                      collected.set(key, { id: convId || ('dom-' + collected.size), aria, text });
                    }
                  }
                  return curRows;
                };

                let lastRows = harvest();
                const scroller = findScroller(lastRows[0] || initialRows[0]);
                if (scroller) {
                  for (let step = 0; step < 8 && collected.size < 60; step++) {
                    const prevTop = scroller.scrollTop;
                    const maxTop = scroller.scrollHeight - scroller.clientHeight;
                    if (maxTop <= 10 || prevTop >= maxTop - 8) break;
                    scroller.scrollTop = Math.min(maxTop, prevTop + Math.max(480, Math.floor(scroller.clientHeight * 0.85)));
                    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
                    await new Promise(r => setTimeout(r, 260));
                    harvest();
                    if (scroller.scrollTop === prevTop) break;
                  }
                  scroller.scrollTop = 0;
                }

                // Also harvest AND scroll "Other" tab if Focused Inbox split is active in OWA
                const focusedTab = document.querySelector('button[name="Focused"], [role="tab"][aria-label*="Focused" i], button[aria-label*="Focused" i]');
                const otherTab = document.querySelector('button[name="Other"], [role="tab"][aria-label*="Other" i], button[aria-label*="Other" i]');
                if (focusedTab && otherTab && collected.size < 65) {
                  try {
                    otherTab.click();
                    await new Promise(r => setTimeout(r, 650));
                    const otherRows = harvest();
                    const otherScroller = findScroller(otherRows[0]);
                    if (otherScroller) {
                      for (let step = 0; step < 5 && collected.size < 65; step++) {
                        const prevTop = otherScroller.scrollTop;
                        const maxTop = otherScroller.scrollHeight - otherScroller.clientHeight;
                        if (maxTop <= 10 || prevTop >= maxTop - 8) break;
                        otherScroller.scrollTop = Math.min(maxTop, prevTop + Math.max(480, Math.floor(otherScroller.clientHeight * 0.85)));
                        otherScroller.dispatchEvent(new Event('scroll', { bubbles: true }));
                        await new Promise(r => setTimeout(r, 260));
                        harvest();
                        if (otherScroller.scrollTop === prevTop) break;
                      }
                      otherScroller.scrollTop = 0;
                    }
                    focusedTab.click();
                    await new Promise(r => setTimeout(r, 200));
                  } catch {}
                }

                const domMessages = Array.from(collected.values()).slice(0, 65);
                if (domMessages.length > 0) {
                  return { ready: true, mode: 'dom', accountName, domMessages };
                }
                return { ready: false };
              })()
            `)
            if (res && res.ready) finish(res)
          } catch {
            /* keep waiting */
          }
          } finally {
            polling = false
          }
        }

        const timer = setInterval(poll, 1400)
        const timeout = setTimeout(async () => {
          const url = win.isDestroyed() ? '' : win.webContents.getURL()
          if (/login\.microsoftonline\.com|login\.live\.com/i.test(url)) {
            finish({ ready: false, expired: true })
          } else {
            finish({ ready: true, mode: 'empty', messages: [] })
          }
        }, 18_000)
      })

      if (payload.expired) {
        throw new AuthError('Outlook sign-in expired. Open Settings and sign in to Outlook again.')
      }

      await persistSessionCookies(this.ses, 'office')
      await persistSessionCookies(this.ses, 'microsoft')

      if (payload.accountName) {
        this.store.meta('outlook').account = String(payload.accountName)
      }

      const rawEmails: Email[] = []
      if (payload.mode === 'graph' && Array.isArray(payload.messages)) {
        for (const m of payload.messages) {
          const subject = String(m.subject ?? '(No subject)').trim()
          const preview = String(m.bodyPreview ?? '').trim()
          const rawBodyContent = String(m.body?.content ?? '')
          const fullBody = rawBodyContent ? stripHtml(rawBodyContent) : preview
          const links = rawBodyContent ? extractLinks(rawBodyContent) : extractLinks(preview)
          const fromAddr = String(m.from?.emailAddress?.address ?? '').trim()
          const fromName = cleanSenderName(String(m.from?.emailAddress?.name ?? (fromAddr || 'Outlook')).trim())
          const match = classifyEmail(subject, preview, fromName, fromAddr, knownCourses, m.importance === 'high')
          rawEmails.push({
            id: `out-em-${m.id ?? shortHash(subject + m.receivedDateTime)}`,
            from: fromAddr,
            fromName,
            subject,
            preview,
            body: fullBody || undefined,
            links: links.length ? links : undefined,
            receivedAt: toIso(m.receivedDateTime) ?? new Date().toISOString(),
            important: match.important,
            courseId: match.courseId,
            url: m.webLink ?? OUTLOOK_URL,
            source: 'outlook'
          })
        }

        if (Array.isArray(payload.events)) {
          for (const ev of payload.events) {
            const title = String(ev.subject ?? 'Event').trim()
            const start = toIso(ev.start?.dateTime ? `${ev.start.dateTime}Z` : ev.start)
            const end = toIso(ev.end?.dateTime ? `${ev.end.dateTime}Z` : ev.end)
            if (!start || !end) continue
            const match = classifyEmail(title, stripHtml(ev.bodyPreview), '', '', knownCourses, false)
            out.events.push({
              id: `out-ev-${ev.id ?? shortHash(title + start)}`,
              title,
              start,
              end,
              location: ev.location?.displayName || undefined,
              courseId: match.courseId,
              source: 'outlook',
              url: ev.webLink ?? 'https://outlook.cloud.microsoft/calendar/'
            })
          }
        }
      } else if (payload.mode === 'dom' && Array.isArray(payload.domMessages)) {
        for (let idx = 0; idx < payload.domMessages.length; idx++) {
          const row = payload.domMessages[idx]
          const rawLines = String(row.text ?? '')
            .replace(/[\uE000-\uF8FF]/g, '') // Strip Private Use Area icon glyphs
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0)

          // Drop leading 1-3 char avatar initials (e.g., "S", "DH", "W", "2K", "PT")
          const lines =
            rawLines.length > 2 && /^[A-Z0-9]{1,3}$/.test(rawLines[0]) ? rawLines.slice(1) : rawLines
          if (lines.length < 2) continue

          let fromName = cleanSenderName(lines[0] ?? 'Outlook')
          let subject = lines[1] ?? '(No subject)'

          // Check if lines[1] itself is a timestamp (OWA compact/grouped row where sender or subject was collapsed)
          let receivedAt = new Date(Date.now() - idx * 60_000).toISOString()
          let previewStartIdx = 2
          if (isOutlookTimeLine(subject)) {
            receivedAt = parseOutlookTimeLine(subject, idx)
            const ariaParts = String(row.aria ?? '')
              .replace(/^(?:unread|flagged|pinned|collapsed|expanded|has attachment)[,\s]+/gi, '')
              .split(/\s{2,}|,\s+/)
              .map((s) => s.trim())
              .filter((s) => s.length > 1 && !isOutlookTimeLine(s))
            if (ariaParts.length >= 2 && ariaParts[0].toLowerCase() !== lines[0].toLowerCase()) {
              fromName = cleanSenderName(ariaParts[0])
              subject = lines[0]
            } else {
              subject = lines[2] && !isOutlookTimeLine(lines[2]) ? lines[2] : lines[0]
              if (subject === lines[2]) previewStartIdx = 3
            }
          } else if (lines[2] && isOutlookTimeLine(lines[2])) {
            receivedAt = parseOutlookTimeLine(lines[2], idx)
            previewStartIdx = 3
          } else if (lines[3] && isOutlookTimeLine(lines[3])) {
            receivedAt = parseOutlookTimeLine(lines[3], idx)
            previewStartIdx = 4
          }

          const preview = lines.slice(previewStartIdx).join(' ').slice(0, 280)
          const match = classifyEmail(
            subject,
            preview,
            fromName,
            '',
            knownCourses,
            /flagged|important/i.test(row.aria)
          )
          rawEmails.push({
            id: `out-dom-${shortHash(row.id + subject)}`,
            from: '',
            fromName,
            subject,
            preview,
            convId: String(row.id || ''),
            receivedAt,
            important: match.important,
            courseId: match.courseId,
            url: OUTLOOK_URL,
            source: 'outlook'
          })
        }
      }

      // Keep ALL scanned emails (never drop non-keyword emails — Inbox tabs handle Important vs Outlook filtering!)
      out.emails = rawEmails.slice(0, 65)
      log(`Emails: ${out.emails.length} synced (from ${rawEmails.length} scanned), calendar events: ${out.events.length}`)
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
  }

  private scheduleReaderCleanup(): void {
    if (this.readerIdleTimer) clearTimeout(this.readerIdleTimer)
    this.readerIdleTimer = setTimeout(() => {
      if (this.readerWin && !this.readerWin.isDestroyed()) {
        this.readerWin.destroy()
      }
      this.readerWin = null
    }, 120_000)
  }

  /** Fetch the complete email body & all clickable links from the live Outlook session on demand. */
  async fetchFullEmail(email: Email): Promise<InboxDetail> {
    if (email.body && email.body.length > email.preview.length + 20) {
      return { body: email.body, bodyHtml: email.bodyHtml, links: email.links }
    }

    const run = async (): Promise<InboxDetail> => {
      this.scheduleReaderCleanup()
      if (!this.readerWin || this.readerWin.isDestroyed()) {
        this.readerWin = new BrowserWindow({
          show: false,
          width: 1280,
          height: 900,
          webPreferences: { partition: `persist:${PARTITION}`, contextIsolation: true, nodeIntegration: false }
        })
        await this.readerWin.loadURL(OUTLOOK_URL)
        // Wait for message list to mount
        for (let i = 0; i < 14; i++) {
          if (this.readerWin.isDestroyed()) break
          const ready = await this.readerWin.webContents
            .executeJavaScript(
              `document.querySelectorAll('[data-convid], [role="listbox"] [role="option"], div[draggable="true"][aria-label]').length > 0`
            )
            .catch(() => false)
          if (ready) break
          await new Promise((r) => setTimeout(r, 800))
        }
      }

      const win = this.readerWin
      if (!win || win.isDestroyed()) {
        return { body: email.preview, links: extractLinks(email.preview) }
      }

      const targetConvId = JSON.stringify(email.convId || '')
      const targetSubject = JSON.stringify(email.subject.toLowerCase().trim())
      const targetSender = JSON.stringify(email.fromName.toLowerCase().trim())

      const extracted = await win.webContents.executeJavaScript(`
        (async () => {
          const convId = ${targetConvId};
          const subj = ${targetSubject};
          const sender = ${targetSender};

          // First try Graph API if token exists in storage
          try {
            let graphToken = null;
            for (const store of [window.localStorage, window.sessionStorage]) {
              for (let i = 0; i < store.length; i++) {
                const v = store.getItem(store.key(i)) || '';
                if (!v.startsWith('{')) continue;
                try {
                  const obj = JSON.parse(v);
                  if (obj && obj.credentialType === 'AccessToken' && obj.secret && String(obj.target || '').toLowerCase().includes('graph.microsoft.com')) {
                    graphToken = obj.secret;
                    break;
                  }
                } catch {}
              }
              if (graphToken) break;
            }
            if (graphToken) {
              const q = encodeURIComponent('"' + subj.slice(0, 60) + '"');
              const r = await fetch('https://graph.microsoft.com/v1.0/me/messages?$search=' + q + '&$top=3&$select=subject,body', {
                headers: { Authorization: 'Bearer ' + graphToken }
              });
              if (r.ok) {
                const j = await r.json();
                const hit = (j.value || []).find(m => String(m.subject || '').toLowerCase().includes(subj.slice(0, 25))) || (j.value || [])[0];
                if (hit && hit.body && hit.body.content) {
                  return { html: hit.body.content, text: '', links: [] };
                }
              }
            }
          } catch {}

          // Multi-layer DOM & ARIA row click fallback (with virtual-scroll search for older emails)
          const rowSelectors = [
            '[data-convid]',
            '[role="listbox"] [role="option"]',
            '[role="grid"] [role="row"][aria-label]',
            'div[draggable="true"][aria-label]'
          ];
          const queryRows = () => {
            for (const sel of rowSelectors) {
              const found = Array.from(document.querySelectorAll(sel)).filter(el => (el.innerText || '').trim().length >= 12);
              if (found.length > 0) return found;
            }
            return [];
          };
          const matchRow = (rows) => {
            let hit = convId ? rows.find(r => (r.getAttribute('data-convid') || r.getAttribute('id')) === convId) : null;
            if (!hit) {
              hit = rows.find(r => {
                const txt = (r.innerText || '').toLowerCase();
                return txt.includes(subj.slice(0, 32)) || (subj.length > 6 && txt.includes(subj));
              });
            }
            if (!hit && sender) {
              hit = rows.find(r => (r.innerText || '').toLowerCase().includes(sender) && (r.innerText || '').toLowerCase().includes(subj.slice(0, 14)));
            }
            return hit || null;
          };

          let rows = queryRows();
          let row = matchRow(rows);
          if (!row && rows.length > 0) {
            let scroller = rows[0].parentElement;
            while (scroller && scroller !== document.body && scroller.scrollHeight <= scroller.clientHeight + 20) {
              scroller = scroller.parentElement;
            }
            if (scroller && scroller !== document.body) {
              scroller.scrollTop = 0;
              await new Promise(r => setTimeout(r, 150));
              row = matchRow(queryRows());
              for (let s = 0; !row && s < 8; s++) {
                const maxTop = scroller.scrollHeight - scroller.clientHeight;
                if (scroller.scrollTop >= maxTop - 8) break;
                scroller.scrollTop = Math.min(maxTop, scroller.scrollTop + Math.max(480, Math.floor(scroller.clientHeight * 0.85)));
                scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
                await new Promise(r => setTimeout(r, 240));
                row = matchRow(queryRows());
              }
            }
          }
          if (!row) return null;

          row.scrollIntoView({ block: 'center' });
          row.click();

          // Wait up to 4.5s for the reading pane to render the message body
          let pane = null;
          for (let attempt = 0; attempt < 15; attempt++) {
            await new Promise(r => setTimeout(r, 300));
            const candidates = Array.from(document.querySelectorAll(
              '[aria-label="Message body"], [id*="UniqueMessageBody"], [data-test-id="mailMessageBodyContainer"], #ReadingPaneContainerId [role="document"], [role="main"] [role="document"], [role="region"][aria-label*="reading" i]'
            ));
            pane = candidates.find(el => (el.innerText || '').trim().length > 15) || null;
            if (pane) {
              const paneTxt = (pane.innerText || '').trim();
              // Make sure it finished switching away from a previous email if possible
              if (paneTxt.length > 20) break;
            }
          }
          if (!pane) return null;

          const text = (pane.innerText || '').replace(/\\u00A0/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
          const anchors = Array.from(pane.querySelectorAll('a[href]')).map(a => ({
            label: (a.innerText || a.getAttribute('title') || '').replace(/\\s+/g, ' ').trim(),
            url: a.href
          }));
          return { text, html: '', links: anchors };
        })()
      `).catch(() => null)

      this.scheduleReaderCleanup()

      if (!extracted) {
        return { body: email.preview, links: extractLinks(email.preview) }
      }

      const rawText = extracted.text ? String(extracted.text).trim() : extracted.html ? stripHtml(String(extracted.html)) : email.preview
      const domLinks: InboxLink[] = []
      const seen = new Set<string>()
      const addLink = (url: string, label?: string) => {
        // Unwrap Microsoft SafeLinks (safelinks.protection.outlook.com/?url=...)
        let finalUrl = url
        try {
          const parsed = new URL(url)
          if (parsed.hostname.includes('safelinks.protection.outlook.com')) {
            const inner = parsed.searchParams.get('url')
            if (inner && /^https?:\/\//i.test(inner)) finalUrl = inner
          }
        } catch {
          /* ignore */
        }
        if (!/^https?:\/\//i.test(finalUrl) || seen.has(finalUrl)) return
        seen.add(finalUrl)
        let lbl = (label || '').trim()
        if (!lbl || lbl.length > 72 || /^https?:\/\//i.test(lbl)) {
          try {
            const u = new URL(finalUrl)
            lbl = u.hostname.replace(/^www\./, '') + (u.pathname && u.pathname !== '/' ? u.pathname.slice(0, 28) : '')
          } catch {
            lbl = finalUrl.slice(0, 48)
          }
        }
        domLinks.push({ label: lbl, url: finalUrl })
      }

      for (const l of Array.isArray(extracted.links) ? extracted.links : []) {
        if (l?.url) addLink(String(l.url), String(l.label || ''))
      }
      for (const l of extractLinks(extracted.html || rawText)) {
        addLink(l.url, l.label)
      }

      return { body: rawText || email.preview, links: domLinks.slice(0, 25) }
    }

    const p = this.readerLock.then(run, run)
    this.readerLock = p.catch(() => undefined)
    return p
  }
}

function cleanSenderName(raw: string): string {
  return raw
    .replace(/^\d{7,8}\s+/, '') // Strip LUMS roll number prefix ("26100005 Iman Kashaf" -> "Iman Kashaf")
    .replace(/^[a-z0-9._-]+\s+(?=[A-Z])/, '') // Strip LUMS handle prefix ("waqas.azhar Waqas Ali Azhar" -> "Waqas Ali Azhar")
    .trim()
}

function isOutlookTimeLine(s: string): boolean {
  return (
    /^yesterday$/i.test(s) ||
    /^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?\d{1,2}:\d{2}\s*(?:AM|PM)$/i.test(s) ||
    /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}/i.test(s) ||
    /^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/i.test(s)
  )
}

function parseOutlookTimeLine(s: string, fallbackIndex: number): string {
  const now = new Date()
  if (/^yesterday$/i.test(s.trim())) {
    const d = new Date(now)
    d.setDate(d.getDate() - 1)
    return d.toISOString()
  }
  const m = s.match(/^(?:(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?(\d{1,2}):(\d{2})\s*(AM|PM)$/i)
  if (m) {
    const dayStr = m[1]
    let hh = parseInt(m[2], 10)
    const mm = parseInt(m[3], 10)
    const ampm = m[4].toUpperCase()
    if (ampm === 'PM' && hh < 12) hh += 12
    if (ampm === 'AM' && hh === 12) hh = 0

    const d = new Date(now)
    d.setHours(hh, mm, 0, 0)
    if (dayStr) {
      const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
      const targetDow = days.indexOf(dayStr.toLowerCase())
      if (targetDow >= 0) {
        let diff = (d.getDay() - targetDow + 7) % 7
        if (diff === 0 && d.getTime() > now.getTime()) diff = 7
        d.setDate(d.getDate() - diff)
      }
    } else if (d.getTime() > now.getTime()) {
      d.setDate(d.getDate() - 1)
    }
    return d.toISOString()
  }
  const mdSlash = s.match(/^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/i)
  if (mdSlash) {
    const mo = parseInt(mdSlash[1], 10) - 1
    const dy = parseInt(mdSlash[2], 10)
    let yr = mdSlash[3] ? parseInt(mdSlash[3], 10) : now.getFullYear()
    if (yr < 100) yr += 2000
    const d = new Date(yr, mo, dy, 12, 0, 0)
    if (!mdSlash[3] && d.getTime() > now.getTime() + 86400_000) d.setFullYear(yr - 1)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  const mMon = s.match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})(?:,?\s*(\d{4}))?/i)
  if (mMon) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    const mo = months.indexOf(mMon[1].toLowerCase())
    const dy = parseInt(mMon[2], 10)
    const yr = mMon[3] ? parseInt(mMon[3], 10) : now.getFullYear()
    const d = new Date(yr, mo, dy, 12, 0, 0)
    if (!mMon[3] && d.getTime() > now.getTime() + 86400_000) d.setFullYear(yr - 1)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  return new Date(now.getTime() - fallbackIndex * 3600_000).toISOString()
}

function classifyEmail(
  subject: string,
  preview: string,
  fromName: string,
  fromAddr: string,
  knownCourses: Course[],
  flaggedHigh: boolean
): { courseId?: string; important: boolean } {
  const combined = `${subject} ${preview} ${fromName}`

  // 1) Match against known courses (by course code, course title, or instructor name)
  for (const c of knownCourses) {
    const compactCode = c.code.replace(/\s+/g, '\\s*[-_]?\\s*')
    const codeRe = new RegExp(`\\b${compactCode}\\b`, 'i')
    if (codeRe.test(combined)) {
      return { courseId: c.id, important: true }
    }
    const cleanCourseName = c.name
      .replace(/^\d{4}\s+[A-Za-z]+\s+/i, '')
      .replace(/\([^)]*\)/g, '')
      .trim()
      .toLowerCase()
    if (cleanCourseName.length >= 5 && combined.toLowerCase().includes(cleanCourseName)) {
      return { courseId: c.id, important: true }
    }
    if (c.instructor && c.instructor.length >= 5) {
      if (fromName.toLowerCase().includes(c.instructor.toLowerCase())) {
        return { courseId: c.id, important: true }
      }
    }
  }

  // 2) Match generic course code pattern
  const parsed = parseCourseCode(combined)
  const courseId = parsed && knownCourses.some((c) => c.id === `course:${parsed.key}`) ? `course:${parsed.key}` : undefined

  // 3) Check academic / LUMS importance keywords
  const isAcademic =
    flaggedHigh ||
    !!courseId ||
    /@lums\.edu\.pk$/i.test(fromAddr) ||
    /\b(registrar|zambeel|lms|piazza|sbasse|sdsb|mgshss|sahsol|soe|quiz|exam|midterm|final|assignment|deadline|grade|marks|recitation|tutorial|lab|class|classes|lecture|cancelled|canceled|rescheduled|postponed|makeup|venue|room|instructor|ta\b|office hours|ro\b|osa\b|advising|enrol+ment)\b/i.test(
      combined
    )

  return { courseId, important: isAcademic }
}
