import { app, BrowserWindow, ipcMain, Menu, nativeTheme, powerMonitor, shell, Tray } from 'electron'
import { execFile } from 'child_process'
import { existsSync, unlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import type { ClassSession, CourseResource, GradeStatOverride, NewTodo, ProseReviewPatch, Settings, SourceId } from '../shared/types'
import { resolveThemeSpec } from '../shared/themes'
import { Hub } from './hub'
import { createAppIcon, ensureAppIco } from './icon'
import { Notifier } from './notifier'
import { partition } from './sources/common'
import { LmsSource } from './sources/lms'
import { OutlookSource } from './sources/outlook'
import { PiazzaSource } from './sources/piazza'
import { SlackSource } from './sources/slack'
import { ZambeelSource } from './sources/zambeel'
import { Store } from './store'
import { checkDesktopUpdate, installDesktopUpdate } from './updater'
import type { UpdateInfo } from '../shared/updater'

app.setAppUserModelId('pk.lums.hub') // needed for Windows notifications
app.setName('LUMS Hub')

// Developer tool: `HUB_SCREENSHOT_DIR=... npm start` saves clean-install screenshots; `HUB_VERIFY_LIVE_DIR=...` runs live E2E verification.
const SCREENSHOT_DIR = process.env['HUB_SCREENSHOT_DIR']
const VERIFY_LIVE_DIR = process.env['HUB_VERIFY_LIVE_DIR']
if (SCREENSHOT_DIR) app.setPath('userData', join(SCREENSHOT_DIR, 'userdata'))

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let syncTimer: NodeJS.Timeout | null = null

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

function windowColors(settings: Settings): { color: string; symbolColor: string } {
  const spec = resolveThemeSpec(settings.theme, nativeTheme.shouldUseDarkColors)
  return { color: spec.bg, symbolColor: spec.symbolColor }
}

app.whenReady().then(async () => {
  const store = new Store()
  const hub = new Hub(store)
  hub.register(new LmsSource(store, () => win))
  hub.register(new PiazzaSource(store, () => win, () => hub.getKnownCourses()))
  hub.register(new OutlookSource(store, () => win, () => hub.getKnownCourses()))
  hub.register(new SlackSource(store, () => win, () => hub.getKnownCourses()))
  hub.register(new ZambeelSource(store, () => win, () => hub.getKnownCourses()))

  const broadcast = () => win?.webContents.send('state-changed', hub.getState())

  const showWindow = (route?: string) => {
    if (!win) createWindow()
    if (win!.isMinimized()) win!.restore()
    win!.show()
    win!.focus()
    if (route) win!.webContents.send('navigate', route)
  }

  const notifier = new Notifier(
    store,
    () => hub.getState(),
    () => showWindow('/deadlines'),
    () => showWindow('/today')
  )

  const applyTitleBar = () => {
    if (!win) return
    const c = windowColors(store.state.settings)
    if (process.platform === 'win32') {
      try {
        win.setTitleBarOverlay({ ...c, height: 40 })
      } catch {
        /* not supported */
      }
    }
    win.setBackgroundColor(c.color)
  }

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { label: 'Sync Now', accelerator: 'CmdOrCtrl+R', click: () => void doSync() },
            { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => showWindow('/settings') },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            {
              label: 'Quit LUMS Hub',
              accelerator: 'CmdOrCtrl+Q',
              click: () => {
                quitting = true
                app.quit()
              }
            }
          ]
        },
        { role: 'editMenu' },
        {
          label: 'View',
          submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }]
        },
        { role: 'windowMenu' }
      ])
    )
  }

  function createWindow() {
    const c = windowColors(store.state.settings)
    const isMac = process.platform === 'darwin'
    win = new BrowserWindow({
      width: 1320,
      height: 840,
      minWidth: 960,
      minHeight: 620,
      show: false,
      title: 'LUMS Hub',
      icon: createAppIcon(256),
      backgroundColor: c.color,
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      ...(isMac
        ? { trafficLightPosition: { x: 14, y: 15 } }
        : { titleBarOverlay: { ...c, height: 40 }, autoHideMenuBar: true }),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    const applyZoom = () => {
      if (!win || win.isDestroyed()) return
      const pct = Math.min(160, Math.max(70, store.state.settings.uiZoom || 100))
      win.webContents.setZoomFactor(pct / 100)
    }

    const stepZoom = (deltaPct: number | 'reset') => {
      if (!win || win.isDestroyed()) return
      const cur = store.state.settings.uiZoom || 100
      const next = deltaPct === 'reset' ? 100 : Math.min(160, Math.max(70, Math.round((cur + deltaPct) / 10) * 10))
      store.state.settings.uiZoom = next
      store.save()
      win.webContents.setZoomFactor(next / 100)
      broadcast()
    }

    win.webContents.on('did-finish-load', () => {
      applyZoom()
    })

    // Reliable Windows & macOS zoom shortcuts: Ctrl+= (without Shift!), Ctrl++, Ctrl+Numpad+, Ctrl+-, Ctrl+0
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
      const k = input.key
      const c = input.code
      if (k === '=' || k === '+' || c === 'Equal' || c === 'NumpadAdd') {
        event.preventDefault()
        stepZoom(10)
      } else if (k === '-' || k === '_' || c === 'Minus' || c === 'NumpadSubtract') {
        event.preventDefault()
        stepZoom(-10)
      } else if (k === '0' || c === 'Digit0' || c === 'Numpad0') {
        event.preventDefault()
        stepZoom('reset')
      }
    })

    win.once('ready-to-show', () => {
      applyZoom()
      win?.show()
    })

    win.on('close', () => {
      // When minimizeToTray is off, closing the window quits the app completely.
      // When minimizeToTray is on, let the BrowserWindow close to free ~180 MB of renderer RAM
      // while the lightweight tray process stays running in the background; clicking the tray recreates it.
      if (!quitting && !store.state.settings.minimizeToTray) {
        quitting = true
        app.quit()
      }
    })
    win.on('closed', () => (win = null))

    // Open links in the real browser, never inside the app
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url)
      return { action: 'deny' }
    })

    if (process.env['ELECTRON_RENDERER_URL']) {
      win.loadURL(process.env['ELECTRON_RENDERER_URL'])
    } else {
      win.loadFile(join(__dirname, '../renderer/index.html'))
    }
  }

  const doSync = async () => {
    await hub.syncAll()
    broadcast()
    notifier.check()
  }

  const scheduleSync = () => {
    if (syncTimer) clearInterval(syncTimer)
    const mins = Math.max(5, store.state.settings.syncIntervalMin)
    syncTimer = setInterval(doSync, mins * 60_000)
  }

  // ---- IPC: the API the UI can call ----
  ipcMain.handle('hub:getState', () => hub.getState())
  ipcMain.handle('hub:syncNow', async () => {
    await doSync()
    return hub.getState()
  })
  ipcMain.handle('hub:setDone', (_e, id: string, done: boolean) => {
    hub.setDone(id, done)
    return hub.getState()
  })
  ipcMain.handle('hub:markRead', (_e, ids: string[]) => {
    hub.markRead(ids)
    return hub.getState()
  })
  ipcMain.handle('hub:addTodo', (_e, todo: NewTodo) => {
    hub.addTodo(todo)
    notifier.check()
    return hub.getState()
  })
  ipcMain.handle('hub:deleteTodo', (_e, id: string) => {
    hub.deleteTodo(id)
    return hub.getState()
  })
  ipcMain.handle('hub:updateSettings', (_e, patch: Partial<Settings>) => {
    store.state.settings = { ...store.state.settings, ...patch }
    store.save()
    if (patch.theme) applyTitleBar()
    if (patch.uiZoom !== undefined && win && !win.isDestroyed()) {
      const pct = Math.min(160, Math.max(70, store.state.settings.uiZoom || 100))
      win.webContents.setZoomFactor(pct / 100)
    }
    if (patch.syncIntervalMin) scheduleSync()
    if (patch.launchAtLogin !== undefined) {
      try {
        app.setLoginItemSettings({
          openAtLogin: !!patch.launchAtLogin,
          ...(app.isPackaged ? {} : { path: process.execPath, args: [app.getAppPath()] })
        })
      } catch {
        /* ignore on unsupported environments */
      }
    }
    return hub.getState()
  })
  ipcMain.handle('hub:openExternal', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url)
  })
  ipcMain.handle('hub:connect', async (_e, id: SourceId) => {
    await hub.connect(id)
    notifier.check()
    return hub.getState()
  })
  ipcMain.handle('hub:loginLmsWithCredentials', async (_e, username: string, password: string) => {
    await hub.loginLmsWithCredentials(username, password)
    notifier.check()
    return hub.getState()
  })
  ipcMain.handle('hub:loginZambeelWithCredentials', async (_e, username: string, password: string) => {
    await hub.loginZambeelWithCredentials(username, password)
    notifier.check()
    return hub.getState()
  })
  ipcMain.handle('hub:loginPiazzaWithCredentials', async (_e, email: string, password: string) => {
    await hub.loginPiazzaWithCredentials(email, password)
    notifier.check()
    return hub.getState()
  })
  ipcMain.handle('hub:reviewProseItem', (_e, itemId: string, action: 'confirm' | 'dismiss' | 'edit', patch?: ProseReviewPatch) => {
    hub.reviewProseItem(itemId, action, patch)
    return hub.getState()
  })
  ipcMain.handle('hub:setGradeStats', (_e, gradeId: string, stats: GradeStatOverride | null) => {
    hub.setGradeStats(gradeId, stats)
    return hub.getState()
  })
  ipcMain.handle('hub:disconnect', async (_e, id: SourceId) => {
    await hub.disconnect(id)
    return hub.getState()
  })
  ipcMain.handle('hub:addClassSessions', (_e, sessions: Omit<ClassSession, 'id'>[]) => {
    hub.addClassSessions(sessions)
    return hub.getState()
  })
  ipcMain.handle('hub:deleteClassSession', (_e, sessionId: string) => {
    hub.deleteClassSession(sessionId)
    return hub.getState()
  })
  ipcMain.handle('hub:openResource', (_e, resource: CourseResource) => {
    return hub.openResource(resource)
  })
  ipcMain.handle('hub:downloadResource', (_e, resource: CourseResource) => {
    return hub.downloadResource(resource, win)
  })
  ipcMain.handle('hub:getInboxDetail', async (_e, kind: 'email' | 'piazza' | 'slack', id: string) => {
    const detail = await hub.getInboxDetail(kind, id)
    broadcast()
    return detail
  })
  ipcMain.handle('hub:checkForUpdates', (_e, silent = true) => {
    return checkDesktopUpdate(store, () => showWindow('/today'), silent)
  })
  ipcMain.handle('hub:installUpdate', (_e, info: UpdateInfo) => {
    return installDesktopUpdate(
      info,
      (percent, stage) => win?.webContents.send('update-progress', { percent, stage }),
      () => {
        quitting = true
      }
    )
  })
  const ensureShortcuts = (force = false): boolean => {
    if (process.platform !== 'win32') return false
    try {
      const icoPath = ensureAppIco(join(app.getPath('userData'), 'lums-hub.ico'))
      const linkOpts = {
        target: process.execPath,
        args: `"${app.getAppPath()}"`,
        cwd: app.getAppPath(),
        icon: icoPath,
        iconIndex: 0,
        appUserModelId: 'pk.lums.hub',
        description: 'LUMS Hub — LMS, Piazza, Outlook, Slack & Zambeel'
      }
      const desktopLink = join(app.getPath('desktop'), 'LUMS Hub.lnk')
      let ok = true
      if (force || !existsSync(desktopLink)) {
        ok = shell.writeShortcutLink(desktopLink, linkOpts)
      }
      const startMenuDir = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      if (existsSync(startMenuDir)) {
        shell.writeShortcutLink(join(startMenuDir, 'LUMS Hub.lnk'), linkOpts)
      }
      return ok
    } catch {
      return false
    }
  }

  ipcMain.handle('hub:syncToUsbPhone', async (_e, cleanOnly = false) => {
    const isOwnerAccount = Object.values(store.state.meta ?? {}).some(
      (m) => m?.connected && /\b30100471\b/.test(String(m.account ?? ''))
    )
    if (!isOwnerAccount) {
      return { ok: false, message: 'Wired USB installation is restricted to the developer account.' }
    }
    const execFileAsync = promisify(execFile)
    const adbCandidates =
      process.platform === 'win32'
        ? [join(process.env['LOCALAPPDATA'] || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe')]
        : [
            join(homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
            '/opt/homebrew/bin/adb',
            '/usr/local/bin/adb',
            join(homedir(), 'Android', 'Sdk', 'platform-tools', 'adb'),
            '/usr/bin/adb'
          ]
    const adbPath = adbCandidates.find((p) => p && existsSync(p))
    if (!adbPath) {
      return { ok: false, message: 'ADB tool not found on this computer.' }
    }
    try {
      await execFileAsync(adbPath, ['start-server'])
      const { stdout } = await execFileAsync(adbPath, ['devices'])
      const lines = stdout
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim())
        .filter(Boolean)
      const authorized = lines.find((l) => /\tdevice$/.test(l))
      if (!authorized) {
        if (lines.some((l) => /\tunauthorized$/.test(l))) {
          return { ok: false, message: 'Tap "Allow USB debugging" on the phone screen, then click again.' }
        }
        return {
          ok: false,
          message: 'No Android phone detected over USB. Plug in your cable and enable USB Debugging in Developer Options.'
        }
      }

      // Install/update the latest APK if available
      const apkCandidates = [
        join(app.getAppPath(), 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
        join(app.getPath('desktop'), 'LUMS-Hub.apk')
      ]
      const apk = apkCandidates.find((p) => existsSync(p))
      if (apk) {
        await execFileAsync(adbPath, ['install', '-r', apk]).catch(() => undefined)
      }

      if (cleanOnly) {
        await execFileAsync(adbPath, ['shell', 'rm', '-f', '/sdcard/Android/data/pk.lums.hub/files/usb-sync.json']).catch(
          () => undefined
        )
        await execFileAsync(adbPath, [
          'shell',
          'monkey',
          '-p',
          'pk.lums.hub',
          '-c',
          'android.intent.category.LAUNCHER',
          '1'
        ]).catch(() => undefined)
        return {
          ok: true,
          message: 'Installed clean LUMS Hub app only — zero personal credentials or courses were transferred!'
        }
      }

      // Gather LMS, Piazza & Slack session tokens so the phone can continue syncing natively on its own
      let lmsUser: string | undefined
      let lmsPass: string | undefined
      const rawLmsCreds = store.getSecret('lms.creds') ?? store.getSecret('lms.credentials')
      if (rawLmsCreds) {
        try {
          const parsed = JSON.parse(rawLmsCreds)
          lmsUser = parsed.eid ?? parsed.username
          lmsPass = parsed.pw ?? parsed.password
        } catch {
          /* ignore */
        }
      }

      let zambeelUser: string | undefined
      let zambeelPass: string | undefined
      const rawZamCreds = store.getSecret('zambeel.creds')
      if (rawZamCreds) {
        try {
          const parsed = JSON.parse(rawZamCreds)
          zambeelUser = parsed.username
          zambeelPass = parsed.password
        } catch {
          /* ignore */
        }
      }

      let piazzaSessionId: string | undefined
      let piazzaEmail: string | undefined
      let piazzaPass: string | undefined
      try {
        const pzCookies = await partition('piazza').cookies.get({ domain: 'piazza.com', name: 'session_id' })
        if (pzCookies[0]?.value) piazzaSessionId = pzCookies[0].value
        const rawPz = store.getSecret('piazza.creds')
        if (rawPz) {
          const parsed = JSON.parse(rawPz)
          piazzaEmail = parsed.email
          piazzaPass = parsed.password
        }
      } catch {
        /* ignore */
      }

      let slackDCookie: string | undefined
      let slackTeams: unknown[] | undefined
      try {
        const slCookies = await partition('slack').cookies.get({ name: 'd' })
        const hit = slCookies.find((c) => c.domain?.includes('slack.com') && c.value.includes('xoxd-'))
        if (hit?.value) slackDCookie = hit.value
        const rawTeams = store.getSecret('slack.teams')
        if (rawTeams) {
          const parsedTeams = JSON.parse(rawTeams)
          if (Array.isArray(parsedTeams) && parsedTeams.length > 0) slackTeams = parsedTeams
        }
      } catch {
        /* ignore */
      }

      const cleanData = { ...store.state.data }
      delete (cleanData as Record<string, unknown>).sample

      const payload = {
        data: cleanData,
        meta: store.state.meta,
        user: store.state.user,
        userName: store.state.settings.userName,
        creds: {
          ...(lmsUser && lmsPass ? { lmsUser, lmsPass } : {}),
          ...(zambeelUser && zambeelPass ? { zambeelUser, zambeelPass } : {}),
          ...(piazzaEmail && piazzaPass ? { piazzaEmail, piazzaPass } : {}),
          ...(piazzaSessionId ? { piazzaSessionId } : {}),
          ...(slackDCookie
            ? {
                slackConnected: true,
                slackDCookie,
                ...(slackTeams ? { slackTeams } : {})
              }
            : {})
        }
      }

      const tmpFile = join(tmpdir(), `lums-hub-usb-${Date.now()}.json`)
      writeFileSync(tmpFile, JSON.stringify(payload), 'utf-8')
      try {
        await execFileAsync(adbPath, ['shell', 'mkdir', '-p', '/sdcard/Android/data/pk.lums.hub/files'])
        await execFileAsync(adbPath, ['push', tmpFile, '/sdcard/Android/data/pk.lums.hub/files/usb-sync.json'])
        await execFileAsync(adbPath, ['shell', 'am', 'force-stop', 'pk.lums.hub']).catch(() => undefined)
        await execFileAsync(adbPath, [
          'shell',
          'monkey',
          '-p',
          'pk.lums.hub',
          '-c',
          'android.intent.category.LAUNCHER',
          '1'
        ]).catch(() => undefined)
      } finally {
        try {
          unlinkSync(tmpFile)
        } catch {
          /* ignore */
        }
      }

      return { ok: true, message: 'App & all courses, timetable, deadlines, and accounts synced to your phone over USB!' }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  })

  nativeTheme.on('updated', () => {
    if (store.state.settings.theme === 'system') applyTitleBar()
  })

  // Ensure Desktop and Start Menu shortcuts exist in dev mode (packaged installer creates its own)
  if (!SCREENSHOT_DIR && !app.isPackaged) ensureShortcuts(true)

  // ---- Tray / Menu Bar icon ----
  const trayImg = createAppIcon(process.platform === 'darwin' ? 18 : 32)
  tray = new Tray(trayImg)
  tray.setToolTip('LUMS Hub')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open LUMS Hub', click: () => showWindow() },
      { label: 'Deadlines', click: () => showWindow('/deadlines') },
      { label: 'Grades', click: () => showWindow('/grades') },
      { label: 'Sync now', click: () => doSync() },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', () => showWindow())

  app.on('activate', () => showWindow())
  app.on('second-instance', () => showWindow())
  app.on('before-quit', () => (quitting = true))

  createWindow()
  if (!SCREENSHOT_DIR && !VERIFY_LIVE_DIR) {
    notifier.start()
    scheduleSync()
    doSync()
    setTimeout(() => void checkDesktopUpdate(store, () => showWindow('/today'), true), 8_000)
    setInterval(() => void checkDesktopUpdate(store, () => showWindow('/today'), true), 6 * 3600_000)
    powerMonitor.on('resume', () => {
      setTimeout(() => void doSync(), 3500)
    })
  }

  if (VERIFY_LIVE_DIR) {
    const { mkdirSync } = await import('fs')
    mkdirSync(VERIFY_LIVE_DIR, { recursive: true })
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    win!.webContents.once('did-finish-load', async () => {
      win!.setMinimumSize(320, 480)
      await doSync()
      await wait(800)
      const st = hub.getState()
      writeFileSync(
        join(VERIFY_LIVE_DIR, 'report.json'),
        JSON.stringify(
          {
            courses: st.courses.length,
            activeCourses: st.courses.filter((c) => !c.isFutureTerm).length,
            futureCourses: st.courses.filter((c) => c.isFutureTerm).length,
            sessions: st.sessions.length,
            items: st.items.length,
            grades: st.grades.length,
            announcements: st.announcements.length,
            emails: st.emails.length,
            piazza: st.piazza.length,
            slack: st.slack.length,
            resources: st.resources.length,
            sources: st.sources.map((s) => ({
              id: s.id,
              connected: s.connected,
              lastSync: s.lastSync,
              lastError: s.lastError,
              log: s.log
            }))
          },
          null,
          2
        )
      )
      // Desktop (1320x840)
      win!.setSize(1320, 840)
      await wait(500)
      for (const r of ['/today', '/calendar', '/grades', '/inbox', '/settings']) {
        win!.webContents.send('navigate', r)
        await wait(650)
        if (r === '/inbox') {
          await win!.webContents
            .executeJavaScript(
              `Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Outlook'))?.click()`
            )
            .catch(() => undefined)
          await wait(450)
        }
        const img = await win!.webContents.capturePage()
        writeFileSync(join(VERIFY_LIVE_DIR, `desktop-${r.slice(1)}.png`), img.toPNG())
      }
      // iPad (820x1080)
      win!.setSize(820, 1080)
      await wait(450)
      win!.webContents.send('navigate', '/courses')
      await wait(600)
      writeFileSync(join(VERIFY_LIVE_DIR, 'ipad-courses.png'), (await win!.webContents.capturePage()).toPNG())
      // iPhone (393x852)
      win!.setSize(393, 852)
      await wait(500)
      for (const r of ['/today', '/inbox', '/calendar', '/settings']) {
        win!.webContents.send('navigate', r)
        await wait(600)
        if (r === '/inbox') {
          await win!.webContents
            .executeJavaScript(
              `Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Outlook'))?.click()`
            )
            .catch(() => undefined)
          await wait(400)
        }
        const img = await win!.webContents.capturePage()
        writeFileSync(join(VERIFY_LIVE_DIR, `phone-${r.slice(1)}.png`), img.toPNG())
      }
      quitting = true
      app.quit()
    })
  }

  if (SCREENSHOT_DIR) {
    const { mkdirSync } = await import('fs')
    mkdirSync(SCREENSHOT_DIR, { recursive: true })
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    win!.webContents.once('did-finish-load', async () => {
      win!.setMinimumSize(320, 480)
      await wait(1200)
      const st = hub.getState()
      writeFileSync(
        join(SCREENSHOT_DIR, 'clean-report.json'),
        JSON.stringify({
          courses: st.courses.length,
          items: st.items.length,
          emails: st.emails.length,
          connectedCount: st.sources.filter((s) => s.connected).length
        })
      )
      win!.setSize(1320, 840)
      await wait(400)
      win!.webContents.send('navigate', '/today')
      await wait(500)
      writeFileSync(join(SCREENSHOT_DIR, 'clean-desktop-today.png'), (await win!.webContents.capturePage()).toPNG())
      win!.setSize(393, 852)
      await wait(400)
      writeFileSync(join(SCREENSHOT_DIR, 'clean-phone-today.png'), (await win!.webContents.capturePage()).toPNG())
      quitting = true
      app.quit()
    })
  }
})

app.on('window-all-closed', () => {
  // Keep running in the system tray / macOS menu bar unless quitting explicitly
  if (quitting) app.quit()
})
