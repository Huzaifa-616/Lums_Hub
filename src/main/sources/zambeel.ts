import { BrowserWindow } from 'electron'
import type { ClassSession, Course, SourceData } from '../../shared/types'
import {
  ZAMBEEL_DOM_EXTRACTOR_JS,
  classifyTermRole,
  extractTermLabel,
  isBogusCourseId,
  parseZambeelBundle,
  type ZambeelParsedBundle
} from '../../shared/zambeelParser'
import type { Store } from '../store'
import { emptySourceData } from '../store'
import type { DataSource, SyncLog } from '../hub'
import { AuthError, partition, persistSessionCookies, shortHash } from './common'

const PARTITION = 'zambeel'
const SECRET_CREDS = 'zambeel.creds'
const LOGIN_URL = 'https://zambeel.lums.edu.pk/psp/ps/?cmd=login&languageCd=ENG'
const PSC_BASE = 'https://zambeel.lums.edu.pk/psc/ps/EMPLOYEE/SA/c'

const COMP_URLS = {
  studentCenter: `${PSC_BASE}/SA_LEARNER_SERVICES.SSS_STUDENT_CENTER.GBL`,
  schedule: `${PSC_BASE}/SA_LEARNER_SERVICES.SSR_SSENRL_LIST.GBL`,
  exams: `${PSC_BASE}/SA_LEARNER_SERVICES.SSR_SSENRL_EXAM_L.GBL`,
  grades: `${PSC_BASE}/SA_LEARNER_SERVICES.SSR_SSENRL_GRADE.GBL`
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Waits until PeopleSoft's `#WAIT_win0` / `#SAVED_win0` AJAX overlay finishes.
 */
async function waitForPeopleSoftIdle(win: BrowserWindow, maxMs = 6000): Promise<void> {
  const start = Date.now()
  await sleep(350)
  while (!win.isDestroyed() && Date.now() - start < maxMs) {
    try {
      const busy = await win.webContents.executeJavaScript(`
        (() => {
          const w = document.getElementById('WAIT_win0');
          if (w && w.style && w.style.display !== 'none' && w.style.visibility !== 'hidden') return true;
          return document.readyState !== 'complete';
        })()
      `)
      if (!busy) break
    } catch {
      /* navigating */
    }
    await sleep(300)
  }
  await sleep(250)
}

/**
 * Loads a URL in `win` and resolves cleanly even if PeopleSoft fires internal redirects.
 */
async function safeLoad(win: BrowserWindow, url: string, timeoutMs = 15000): Promise<void> {
  if (win.isDestroyed()) return
  await Promise.race([
    win.loadURL(url).catch(() => undefined),
    sleep(timeoutMs)
  ])
  await waitForPeopleSoftIdle(win, 5000)
}

interface SelectorTermOption {
  index: number
  rowText: string
  termLabel: string | null
  role: 'current' | 'future' | 'past' | 'unknown'
}

function allFrames(win: BrowserWindow) {
  if (win.isDestroyed()) return []
  return [win.webContents.mainFrame, ...win.webContents.mainFrame.frames]
}

async function listTermsOnSelector(win: BrowserWindow): Promise<SelectorTermOption[]> {
  for (const frame of allFrames(win)) {
    try {
      const rawRows = (await frame.executeJavaScript(`
        (() => {
          const radios = Array.from(document.querySelectorAll("input[type='radio'][id*='SSR_DUMMY_RECV1'], input[type='radio'][name*='SSR_DUMMY_RECV1']"));
          const goBtn = document.querySelector("input[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='PB_GO'], input[value='Continue']");
          if (!radios.length || !goBtn) return [];
          return radios.map((r, idx) => {
            const tr = r.closest('tr');
            const rowText = ((tr && tr.innerText) || '').replace(/\\s+/g, ' ').trim();
            return { index: idx, rowText };
          });
        })()
      `)) as { index: number; rowText: string }[]
      if (Array.isArray(rawRows) && rawRows.length > 0) {
        return rawRows.map((r) => {
          const termLabel = extractTermLabel(r.rowText)
          return {
            index: r.index,
            rowText: r.rowText,
            termLabel,
            role: classifyTermRole(termLabel ?? r.rowText)
          }
        })
      }
    } catch {
      /* ignore frame error */
    }
  }
  return []
}

async function selectTermIndexAndContinue(win: BrowserWindow, radioIndex: number): Promise<boolean> {
  for (const frame of allFrames(win)) {
    try {
      const clicked = await frame.executeJavaScript(`
        (() => {
          const radios = Array.from(document.querySelectorAll("input[type='radio'][id*='SSR_DUMMY_RECV1'], input[type='radio'][name*='SSR_DUMMY_RECV1']"));
          const goBtn = document.querySelector("input[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='DERIVED_SSS_SCT_SSR_PB_GO'], a[id*='PB_GO'], input[value='Continue']");
          const target = radios[${radioIndex}];
          if (!target || !goBtn) return false;
          target.checked = true;
          target.click();
          goBtn.click();
          return true;
        })()
      `)
      if (clicked) {
        await waitForPeopleSoftIdle(win, 6500)
        return true
      }
    } catch {
      /* ignore */
    }
  }
  return false
}

async function clickChangeTermIfPresent(win: BrowserWindow): Promise<boolean> {
  for (const frame of allFrames(win)) {
    try {
      const clicked = await frame.executeJavaScript(`
        (() => {
          const byId = document.querySelector("input[id*='DERIVED_SSS_SCT_SSS_TERM_LINK'], a[id*='DERIVED_SSS_SCT_SSS_TERM_LINK'], a[id*='TERM_LINK'], input[id*='TERM_LINK']");
          if (byId) { byId.click(); return true; }
          const candidates = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"]'));
          const byTxt = candidates.find((el) => /^change\\s+term$/i.test((el.innerText || el.value || '').trim()));
          if (byTxt) { byTxt.click(); return true; }
          return false;
        })()
      `)
      if (clicked) {
        await waitForPeopleSoftIdle(win, 5500)
        return true
      }
    } catch {
      /* ignore */
    }
  }
  return false
}

async function switchToListViewIfPresent(win: BrowserWindow): Promise<void> {
  for (const frame of allFrames(win)) {
    try {
      const switched = await frame.executeJavaScript(`
        (() => {
          const listRadio = document.querySelector("input[type='radio'][id*='DERIVED_REGFRM1_SSR_SCHED_FORMAT'][value='L']");
          if (listRadio && !listRadio.checked) { listRadio.click(); return true; }
          return false;
        })()
      `)
      if (switched) {
        await waitForPeopleSoftIdle(win, 4500)
        return
      }
    } catch {
      /* ignore */
    }
  }
}

async function readActiveTermBanner(win: BrowserWindow): Promise<string | null> {
  for (const frame of allFrames(win)) {
    try {
      const txt = String(
        (await frame.executeJavaScript(`
        (() => {
          const el = document.querySelector("[id*='DERIVED_REGFRM1_SSR_STDNTKEY_DESCR'], [id*='STDNTKEY_DESCR'], [id*='TERM_DESCR'], .PSSRCHSUBTITLE");
          return el ? (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : '';
        })()
      `)) ?? ''
      )
      const lbl = extractTermLabel(txt)
      if (lbl) return lbl
    } catch {
      /* ignore */
    }
  }
  return null
}

export class ZambeelSource implements DataSource {
  id = 'zambeel' as const
  label = 'Zambeel'
  private lastFullSyncAt = 0

  constructor(
    private store: Store,
    private parent: () => BrowserWindow | null,
    private getKnownCourses: () => Course[] = () => []
  ) {}

  private get ses() {
    return partition(PARTITION)
  }

  private getCreds(): { username: string; password: string } | null {
    const raw = this.store.getSecret(SECRET_CREDS)
    if (raw) {
      try {
        const p = JSON.parse(raw)
        if (p?.username && p?.password) return { username: String(p.username), password: String(p.password) }
      } catch {
        /* ignore */
      }
    }
    // Fallback to saved LUMS LMS Roll Number + Campus Password when user hasn't set separate Zambeel creds
    const lmsRaw = this.store.getSecret('lms.creds') ?? this.store.getSecret('lms.credentials')
    if (lmsRaw) {
      try {
        const lp = JSON.parse(lmsRaw)
        const u = String(lp.eid ?? lp.username ?? '').split('@')[0].trim()
        const pw = String(lp.pw ?? lp.password ?? '')
        if (u && pw) return { username: u, password: pw }
      } catch {
        /* ignore */
      }
    }
    return null
  }

  hasCredentials(): boolean {
    return !!this.getCreds()
  }

  isConnected(): boolean {
    const d = this.store.getSourceData('zambeel')
    return (
      !!this.store.meta('zambeel').connected ||
      this.hasCredentials() ||
      d.sessions.length > 0 ||
      d.grades.length > 0 ||
      d.items.length > 0
    )
  }

  async loginWithCredentials(username: string, password: string): Promise<string> {
    const cleanUser = username.trim()
    if (!cleanUser || !password) throw new Error('Enter your Zambeel User ID and Password')

    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      show: false,
      webPreferences: { partition: `persist:${PARTITION}`, contextIsolation: true, nodeIntegration: false }
    })

    try {
      const st = await this.authenticateInWindow(win, cleanUser, password)
      if (st === 'OFFLINE') {
        throw new Error('Network unreachable — check your internet connection and try again.')
      }
      if (st !== 'OK') {
        throw new Error('Zambeel sign-in failed — check your Roll Number / User ID and Password.')
      }
      this.store.setSecret(SECRET_CREDS, JSON.stringify({ username: cleanUser, password }))
      await persistSessionCookies(this.ses, 'zambeel.lums.edu.pk')
      this.lastFullSyncAt = 0
      const meta = this.store.meta('zambeel')
      meta.connected = true
      meta.lastError = undefined
      this.store.save()
      return cleanUser
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
  }

  private async authenticateInWindow(
    win: BrowserWindow,
    username: string,
    password: string
  ): Promise<'OK' | 'INVALID' | 'OFFLINE'> {
    await safeLoad(win, LOGIN_URL, 15000)
    if (win.isDestroyed()) return 'OFFLINE'

    const submitted = await win.webContents
      .executeJavaScript(`
        (() => {
          const u = document.getElementById('userid') || document.querySelector("input[name='userid']");
          const p = document.getElementById('pwd') || document.querySelector("input[name='pwd']");
          const f = document.getElementById('login') || (u && u.form);
          if (!u || !p) {
            return /^https?:\\/\\/zambeel\\.lums\\.edu\\.pk\\/(psp|psc)\\/ps\\//i.test(location.href) && !location.search.includes('cmd=login')
              ? 'ALREADY_IN'
              : 'NO_FORM';
          }
          u.value = ${JSON.stringify(username)};
          p.value = ${JSON.stringify(password)};
          u.dispatchEvent(new Event('input', { bubbles: true }));
          p.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = document.querySelector("input[name='Submit'], button[type='submit'], .ps-button");
          if (btn) btn.click();
          else if (f) f.submit();
          return 'SUBMITTED';
        })()
      `)
      .catch(() => 'ERR')

    if (submitted === 'ALREADY_IN') return 'OK'
    if (submitted !== 'SUBMITTED') return 'OFFLINE'

    // Wait for PeopleSoft login redirect
    for (let attempt = 0; attempt < 16; attempt++) {
      await sleep(500)
      if (win.isDestroyed()) return 'OFFLINE'
      const state = await win.webContents
        .executeJavaScript(`
          (() => {
            const url = location.href;
            const err = document.getElementById('login_error') || document.getElementById('discovery_error');
            if (err && (err.innerText || '').trim().length > 3) return 'INVALID';
            if (/your\\s+user\\s+id\\s+and\\/or\\s+password\\s+are\\s+invalid/i.test(document.body?.innerText || '')) return 'INVALID';
            const u = document.getElementById('userid');
            if (!u && /\\/(psp|psc)\\/ps\\//i.test(url) && !url.includes('cmd=login')) return 'OK';
            return 'WAIT';
          })()
        `)
        .catch(() => 'WAIT')
      if (state === 'OK') return 'OK'
      if (state === 'INVALID') return 'INVALID'
    }
    return 'OFFLINE'
  }

  /**
   * Headlessly crawls:
   * 1) `My Class Schedule` (`SSR_SSENRL_LIST`) -> courses, titles, credits, sections, rooms, slots
   * 2) `My Exam Schedule` (`SSR_SSENRL_EXAM_L`) -> official Final & Midterm exam dates, times & venues
   * 3) `View My Grades` (`SSR_SSENRL_GRADE`) -> official letter grades, Term GPA & CGPA
   * 4) `View My Assignments` (`LAM_STDNT_GRADES`) -> iterates EVERY enrolled subject to extract
   *    all quizzes, assignments, labs, midterms & ongoing marks posted on Zambeel!
   */
  private async crawlAllComponents(win: BrowserWindow, log?: SyncLog): Promise<string[]> {
    const chunks: string[] = []
    const grabFrameTexts = async (prefixBanner?: string, termOverride?: string) => {
      if (win.isDestroyed()) return
      const frames = allFrames(win)
      for (const frame of frames) {
        try {
          const txt = await frame.executeJavaScript(ZAMBEEL_DOM_EXTRACTOR_JS)
          if (txt && typeof txt === 'string' && txt.trim().length > 20) {
            const headers: string[] = []
            if (termOverride) headers.push(`__PS_TERM__\t${termOverride}`)
            if (prefixBanner) headers.push(`__PS_BANNER__\t${prefixBanner}`)
            chunks.push(headers.length > 0 ? `${headers.join('\n')}\n${txt}` : txt)
          }
        } catch {
          /* ignore */
        }
      }
    }

    const crawlCurrentAndUpcomingTerms = async (url: string, banner: string, switchListView: boolean) => {
      await safeLoad(win, url)
      let terms = await listTermsOnSelector(win)
      if (terms.length > 0) {
        const orderedTargets = [
          ...terms.filter((t) => t.role === 'current'),
          ...terms.filter((t) => t.role === 'future')
        ]
        const targets = orderedTargets.length > 0 ? orderedTargets : [terms[0]]
        for (let tIdx = 0; tIdx < targets.length; tIdx++) {
          const target = targets[tIdx]
          if (tIdx > 0) {
            const reopened = await clickChangeTermIfPresent(win)
            if (!reopened) await safeLoad(win, url)
          }
          const ok = await selectTermIndexAndContinue(win, target.index)
          if (!ok) continue
          if (switchListView) await switchToListViewIfPresent(win)
          await grabFrameTexts(banner, target.termLabel ?? undefined)
        }
      } else {
        // PeopleSoft jumped straight into the default term — scrape it, then click "Change Term" to check for an upcoming semester!
        if (switchListView) await switchToListViewIfPresent(win)
        const initialTerm = await readActiveTermBanner(win)
        await grabFrameTexts(banner, initialTerm ?? undefined)

        const openedSelector = await clickChangeTermIfPresent(win)
        if (openedSelector) {
          terms = await listTermsOnSelector(win)
          const extraTargets = [
            ...terms.filter((t) => t.role === 'current'),
            ...terms.filter((t) => t.role === 'future')
          ].filter((t) => !initialTerm || (t.termLabel && t.termLabel.toLowerCase() !== initialTerm.toLowerCase()))

          for (let eIdx = 0; eIdx < extraTargets.length; eIdx++) {
            const target = extraTargets[eIdx]
            if (eIdx > 0) {
              const reopened = await clickChangeTermIfPresent(win)
              if (!reopened) break
            }
            const ok = await selectTermIndexAndContinue(win, target.index)
            if (!ok) continue
            if (switchListView) await switchToListViewIfPresent(win)
            await grabFrameTexts(banner, target.termLabel ?? undefined)
          }
        }
      }
    }

    // Check if session is alive by loading My Class Schedule first
    await safeLoad(win, COMP_URLS.schedule)
    const onLoginScreen = await win.webContents
      .executeJavaScript(`!!(document.getElementById('userid') || location.href.includes('cmd=login'))`)
      .catch(() => true)

    if (onLoginScreen) {
      const creds = this.getCreds()
      if (!creds) {
        throw new AuthError('Zambeel session expired — sign in once in Settings → Zambeel.')
      }
      log?.('Signing in to Zambeel…')
      const st = await this.authenticateInWindow(win, creds.username, creds.password)
      if (st === 'OFFLINE') {
        log?.('Offline — keeping cached Zambeel schedule & grades.')
        return []
      }
      if (st !== 'OK') {
        throw new AuthError('Zambeel sign-in failed — please reconnect Zambeel in Settings.')
      }
      await persistSessionCookies(this.ses, 'zambeel.lums.edu.pk')
    }

    // 1. My Class Schedule (scans BOTH current semester AND pre-enrolled upcoming semester!)
    log?.('Reading Zambeel Class Schedule (current & upcoming terms)…')
    await crawlCurrentAndUpcomingTerms(COMP_URLS.schedule, 'My Class Schedule', true)

    // 2. My Exam Schedule (scans BOTH current semester AND upcoming semester!)
    log?.('Reading Zambeel Exam Schedule…')
    await crawlCurrentAndUpcomingTerms(COMP_URLS.exams, 'My Exam Schedule', false)

    // 3. View My Grades (Official Letter Grades + Term GPA + CGPA for current/recent term)
    log?.('Reading Zambeel Official Grades & GPA…')
    await safeLoad(win, COMP_URLS.grades)
    let gradeTerms = await listTermsOnSelector(win)
    if (gradeTerms.length === 0) {
      const initialGradeTerm = await readActiveTermBanner(win)
      if (initialGradeTerm && classifyTermRole(initialGradeTerm) === 'future') {
        const opened = await clickChangeTermIfPresent(win)
        if (opened) gradeTerms = await listTermsOnSelector(win)
      }
    }
    if (gradeTerms.length > 0) {
      const primaryGradeTerm =
        gradeTerms.find((t) => t.role === 'current') ??
        gradeTerms.find((t) => t.role === 'past') ??
        gradeTerms[0]
      await selectTermIndexAndContinue(win, primaryGradeTerm.index)
      await grabFrameTexts('View My Grades', primaryGradeTerm.termLabel ?? undefined)

      const hasAnyGpaYet = chunks.some(
        (c) => /\b(?:Term|Cumulative)\s+GPA\s*:\s*[0-4]\.\d/i.test(c) || /Cumulative\s+Total\t[^\n]*[1-4]\.\d{2}/i.test(c)
      )
      const pastTerm = gradeTerms.find((t) => t.role === 'past' && t.index !== primaryGradeTerm.index)
      if (!hasAnyGpaYet && pastTerm) {
        const reopened = await clickChangeTermIfPresent(win)
        if (!reopened) await safeLoad(win, COMP_URLS.grades)
        const ok = await selectTermIndexAndContinue(win, pastTerm.index)
        if (ok) await grabFrameTexts('View My Grades', pastTerm.termLabel ?? undefined)
      }
    } else {
      await grabFrameTexts('View My Grades')
    }

    // 4. Student Center Gradebooks (`GRADEBOOK$0`, `GRADEBOOK$6`, etc. -> subject-wise Zambeel marks!)
    log?.('Checking subject-wise Zambeel Gradebooks…')
    await safeLoad(win, COMP_URLS.studentCenter)
    await grabFrameTexts('Student Center')

    const gbButtons: { id: string; label: string }[] = await win.webContents
      .executeJavaScript(`
        (() => {
          try {
            return Array.from(document.getElementsByTagName('a'))
              .filter((a) => a.id && a.id.indexOf('GRADEBOOK') === 0)
              .map((a) => ({
                id: a.id,
                label: ((a.closest('tr') || a.parentElement)?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120)
              }));
          } catch { return []; }
        })()
      `)
      .catch(() => [])

    for (let gIdx = 0; gIdx < gbButtons.length; gIdx++) {
      const btn = gbButtons[gIdx]
      if (gIdx > 0) {
        await safeLoad(win, COMP_URLS.studentCenter)
      }
      const clicked = await win.webContents
        .executeJavaScript(`
          (() => {
            const el = document.getElementById(${JSON.stringify(btn.id)});
            if (!el) return false;
            el.click();
            return true;
          })()
        `)
        .catch(() => false)
      if (clicked) {
        await waitForPeopleSoftIdle(win, 5500)
        await grabFrameTexts(`View Assignments and Grades - ${btn.label}`)
      }
    }

    return chunks
  }

  async connect(): Promise<boolean> {
    return new Promise((resolve) => {
      const win = new BrowserWindow({
        width: 1160,
        height: 820,
        title: 'Zambeel — Sign in once (auto-scans Schedule, Subject Grades, Official GPA & Exams)',
        parent: this.parent() ?? undefined,
        autoHideMenuBar: true,
        webPreferences: { partition: `persist:${PARTITION}`, contextIsolation: true, nodeIntegration: false }
      })

      let resolved = false
      let autoCrawling = false
      const capturedChunks: string[] = []
      const seenHashes = new Set<string>()

      const finish = async (ok: boolean) => {
        if (resolved) return
        resolved = true
        clearInterval(timer)
        await persistSessionCookies(this.ses, 'zambeel.lums.edu.pk').catch(() => undefined)
        if (!win.isDestroyed()) win.close()
        resolve(ok)
      }

      const scrapeAllFrames = async (): Promise<void> => {
        if (win.isDestroyed() || autoCrawling) return
        const frames = [win.webContents.mainFrame, ...win.webContents.mainFrame.frames]
        for (const frame of frames) {
          try {
            const text = await frame.executeJavaScript(ZAMBEEL_DOM_EXTRACTOR_JS)
            if (text && typeof text === 'string' && text.length > 40) {
              const h = shortHash(text)
              if (!seenHashes.has(h)) {
                seenHashes.add(h)
                capturedChunks.push(text)
                const bundle = parseZambeelBundle(capturedChunks.join('\n\n'), this.getKnownCourses())
                if (
                  bundle.sessions.length > 0 ||
                  bundle.grades.length > 0 ||
                  bundle.items.length > 0 ||
                  bundle.courses.some((c) => c.credits || c.officialGrade) ||
                  bundle.summary?.cgpa ||
                  bundle.summary?.termGpa
                ) {
                  this.mergeParsedBundle(bundle)
                }
              }
            }
          } catch {
            /* frame navigating */
          }
        }

        // Check if user requested 1-click Auto-Scan inside the Zambeel window
        try {
          const triggerScan = await win.webContents.executeJavaScript(`
            (() => {
              if (window.__lumsTriggerZambeelAutoScan) {
                window.__lumsTriggerZambeelAutoScan = false;
                return true;
              }
              return false;
            })()
          `)
          if (triggerScan) {
            autoCrawling = true
            try {
              const crawled = await this.crawlAllComponents(win)
              if (crawled.length > 0) {
                const bundle = parseZambeelBundle([...capturedChunks, ...crawled].join('\n\n'), this.getKnownCourses())
                this.mergeParsedBundle(bundle, true)
              }
              await finish(true)
              return
            } finally {
              autoCrawling = false
            }
          }
        } catch {
          /* ignore */
        }

        // Inject floating status & 1-click "Auto-Scan All & Finish" button once signed in
        try {
          const d = this.store.getSourceData('zambeel')
          const statusLabel = `${d.sessions.length} slots · ${d.grades.length} grades · ${d.items.length} exams`
          await win.webContents.executeJavaScript(`
            (() => {
              const onLogin = !!(document.getElementById('userid') || location.href.includes('cmd=login'));
              let pill = document.getElementById('__lums_zambeel_pill');
              if (!pill && document.body) {
                pill = document.createElement('div');
                pill.id = '__lums_zambeel_pill';
                pill.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:2147483647;background:#111215;color:#fff;padding:9px 14px;border-radius:999px;font:600 12px Inter,system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,0.35);display:flex;align-items:center;gap:10px;';
                document.body.appendChild(pill);
              }
              if (pill) {
                pill.innerHTML = '';
                const span = document.createElement('span');
                span.textContent = onLogin
                  ? 'Sign in to Zambeel, then click Auto-Scan All'
                  : 'LUMS Hub: ${statusLabel}';
                pill.appendChild(span);
                if (!onLogin) {
                  const btn = document.createElement('button');
                  btn.textContent = 'Auto-Scan All & Done';
                  btn.style.cssText = 'background:#fff;color:#111215;border:none;padding:5px 11px;border-radius:999px;font:700 11.5px Inter,system-ui,sans-serif;cursor:pointer;';
                  btn.onclick = () => {
                    btn.textContent = 'Scanning Schedule, Grades & Exams…';
                    btn.disabled = true;
                    window.__lumsTriggerZambeelAutoScan = true;
                  };
                  pill.appendChild(btn);
                }
              }
            })()
          `)
        } catch {
          /* ignore */
        }
      }

      const timer = setInterval(scrapeAllFrames, 1600)

      win.on('closed', () => {
        if (resolved) return
        void finish(this.isConnected())
      })

      win.loadURL(LOGIN_URL).catch(() => undefined)
    })
  }

  async disconnect(): Promise<void> {
    this.store.setSecret(SECRET_CREDS, null)
    await this.ses.clearStorageData().catch(() => undefined)
    const meta = this.store.meta('zambeel')
    meta.connected = false
    meta.account = undefined
    this.store.setSourceData('zambeel', emptySourceData())
    this.store.save()
  }

  addSessions(newSessions: Omit<ClassSession, 'id'>[]): void {
    const data = this.store.getSourceData('zambeel')
    for (const s of newSessions) {
      const id = `zam:manual:${shortHash(`${s.courseId}-${s.day}-${s.start}-${s.end}`)}`
      const idx = data.sessions.findIndex((x) => x.id === id)
      const full: ClassSession = { id, ...s }
      if (idx >= 0) data.sessions[idx] = full
      else data.sessions.push(full)
    }
    this.persistZambeelData(data)
  }

  deleteSession(sessionId: string): void {
    const data = this.store.getSourceData('zambeel')
    data.sessions = data.sessions.filter((s) => s.id !== sessionId)
    this.persistZambeelData(data)
  }

  private mergeParsedBundle(bundle: ZambeelParsedBundle, replaceAutoSessions = false): SourceData {
    const data = this.store.getSourceData('zambeel')

    const cMap = new Map<string, Course>(
      data.courses
        .filter((c) => !isBogusCourseId(c.id))
        .map((c) => [
          c.id,
          {
            ...c,
            section: c.section && /^([SLRT]\d{1,2}|0?\d{1,2})$/i.test(c.section) ? c.section : undefined
          }
        ])
    )
    for (const nc of bundle.courses) {
      if (isBogusCourseId(nc.id)) continue
      const ex = cMap.get(nc.id)
      if (!ex) {
        cMap.set(nc.id, nc)
      } else {
        if ((ex.name === ex.code || ex.name.length < 4 || nc.name.length > ex.name.length) && nc.name && nc.name !== nc.code) ex.name = nc.name
        if (nc.credits) ex.credits = nc.credits
        if (nc.section) ex.section = nc.section
        if (nc.instructor && (!ex.instructor || nc.instructor.length < ex.instructor.length)) ex.instructor = nc.instructor
        if (nc.officialGrade) ex.officialGrade = nc.officialGrade
        if (nc.zambeelStanding !== undefined) ex.zambeelStanding = nc.zambeelStanding
        if (nc.term) ex.term = nc.term
        if (nc.isFutureTerm !== undefined) ex.isFutureTerm = nc.isFutureTerm
      }
    }
    data.courses = [...cMap.values()]

    if (bundle.sessions.length > 0) {
      if (replaceAutoSessions) {
        const manualSessions = data.sessions.filter((s) => s.id.includes(':manual:'))
        const sMap = new Map(manualSessions.map((s) => [s.id, s]))
        for (const ns of bundle.sessions) sMap.set(ns.id, ns)
        data.sessions = [...sMap.values()]
      } else {
        const sMap = new Map(data.sessions.map((s) => [s.id, s]))
        for (const ns of bundle.sessions) sMap.set(ns.id, ns)
        data.sessions = [...sMap.values()]
      }
    }

    if (bundle.grades.length > 0) {
      const nowMs = Date.now()
      const fallbackPastIso = new Date(nowMs - 21 * 86400_000).toISOString()
      const hadExistingGrades = data.grades.length > 0
      const gMap = new Map(
        data.grades.map((g) => {
          const ms = Date.parse(g.releasedAt)
          return [g.id, !Number.isFinite(ms) || ms > nowMs ? { ...g, releasedAt: fallbackPastIso } : g]
        })
      )
      for (const ng of bundle.grades) {
        const old = gMap.get(ng.id)
        const ngMs = ng.releasedAt ? Date.parse(ng.releasedAt) : NaN
        const oldMs = old?.releasedAt ? Date.parse(old.releasedAt) : NaN
        let releasedAt: string
        if (Number.isFinite(ngMs) && ngMs <= nowMs) {
          releasedAt = ng.releasedAt
        } else if (old && Number.isFinite(oldMs) && oldMs <= nowMs && old.score === ng.score) {
          releasedAt = old.releasedAt
        } else if (hadExistingGrades && (!old || old.score !== ng.score)) {
          releasedAt = new Date(nowMs).toISOString()
        } else {
          releasedAt = fallbackPastIso
        }
        gMap.set(ng.id, { ...ng, releasedAt })
      }
      data.grades = [...gMap.values()]
    }

    if (bundle.items.length > 0) {
      const iMap = new Map(data.items.map((i) => [i.id, i]))
      for (const ni of bundle.items) iMap.set(ni.id, ni)
      data.items = [...iMap.values()]
    }

    if (bundle.events.length > 0) {
      const eMap = new Map(data.events.map((e) => [e.id, e]))
      for (const ne of bundle.events) eMap.set(ne.id, ne)
      data.events = [...eMap.values()]
    }

    if (bundle.summary) {
      data.zambeelSummary = { ...(data.zambeelSummary ?? {}), ...bundle.summary }
    }

    this.persistZambeelData(data)
    return data
  }

  private persistZambeelData(data: SourceData): void {
    this.store.setSourceData('zambeel', data)
    const meta = this.store.meta('zambeel')
    const parts: string[] = []
    if (data.sessions.length > 0) parts.push(`${data.sessions.length} slots`)
    if (data.grades.length > 0) parts.push(`${data.grades.length} grades`)
    if (data.items.length > 0) parts.push(`${data.items.length} exams`)
    if (data.zambeelSummary?.cgpa) parts.push(`CGPA ${data.zambeelSummary.cgpa.toFixed(2)}`)
    else if (data.zambeelSummary?.termGpa) parts.push(`GPA ${data.zambeelSummary.termGpa.toFixed(2)}`)
    meta.connected = parts.length > 0 || data.courses.length > 0 || this.hasCredentials()
    meta.account = parts.join(' · ') || this.getCreds()?.username || undefined
    meta.lastSync = new Date().toISOString()
    meta.lastError = undefined
    meta.log = [parts.join(', ') || 'Synced']
    this.store.save()
  }

  async sync(prev: SourceData, log: SyncLog): Promise<SourceData> {
    // Avoid spawning a heavy PeopleSoft BrowserWindow on every Sync click if synced within the last 30 minutes
    const hasLegacyUndated = prev.sessions.some((s) => !s.id.includes(':manual:') && !s.startDate)
    const hasExistingData = prev.sessions.length > 0 || prev.grades.length > 0 || prev.items.length > 0
    if (hasExistingData && !hasLegacyUndated && Date.now() - this.lastFullSyncAt < 30 * 60_000) {
      log(
        `Cached (${prev.sessions.length} slots, ${prev.grades.length} grades, ${prev.items.length} exams — next check in ${Math.ceil((30 * 60_000 - (Date.now() - this.lastFullSyncAt)) / 60_000)}m)`
      )
      return prev
    }

    // Check if we have saved Zambeel credentials OR existing PeopleSoft session cookies
    const creds = this.getCreds()
    const cookies = await this.ses.cookies.get({ domain: 'zambeel.lums.edu.pk' }).catch(() => [])
    const hasSessionCookie = cookies.some((c) => /PS_TOKEN|SignOnDefault/i.test(c.name))

    if (!creds && !hasSessionCookie) {
      log(`Timetable only (${prev.sessions.length} slots) — sign in to Zambeel to auto-sync grades & exams`)
      return prev
    }

    const win = new BrowserWindow({
      width: 1120,
      height: 800,
      show: false,
      webPreferences: { partition: `persist:${PARTITION}`, contextIsolation: true, nodeIntegration: false }
    })

    try {
      const chunks = await this.crawlAllComponents(win, log)
      if (chunks.length > 0) {
        this.lastFullSyncAt = Date.now()
        const bundle = parseZambeelBundle(chunks.join('\n\n'), this.getKnownCourses())
        const merged = this.mergeParsedBundle(bundle, true)
        log(
          `Synced ${merged.sessions.length} slots, ${merged.grades.length} grades, ${merged.items.length} exams`
        )
        return merged
      }
    } catch (err) {
      if (err instanceof AuthError && !creds) {
        // User only imported timetable earlier without saving credentials — keep timetable intact without noisy error
        log(`Timetable preserved (${prev.sessions.length} slots)`)
        return prev
      }
      throw err
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }

    return prev
  }
}
