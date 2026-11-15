import { app, BrowserWindow, ipcMain, Menu, nativeTheme, shell, Tray } from 'electron'
import { join } from 'path'
import type { NewTodo, Settings, SourceId } from '../shared/types'
import { Hub } from './hub'
import { createAppIcon } from './icon'
import { Notifier } from './notifier'
import { LmsSource } from './sources/lms'
import { PiazzaSource } from './sources/piazza'
import { Store } from './store'

app.setAppUserModelId('pk.lums.hub') // needed for Windows notifications
app.setName('LUMS Hub')

// Developer tool: `HUB_SCREENSHOT_DIR=... npm start` saves a screenshot of every page and quits.
const SCREENSHOT_DIR = process.env['HUB_SCREENSHOT_DIR']
if (SCREENSHOT_DIR) app.setPath('userData', join(SCREENSHOT_DIR, 'userdata'))

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let syncTimer: NodeJS.Timeout | null = null

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

const DARK = { color: '#1b1916', symbolColor: '#d8d0c4' }
const LIGHT = { color: '#f4f0e8', symbolColor: '#4a423a' }

function isDark(settings: Settings): boolean {
  return settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
}

app.whenReady().then(async () => {
  const store = new Store()
  const hub = new Hub(store)
  hub.register(new LmsSource(store, () => win))
  hub.register(new PiazzaSource(store, () => win))

  // First launch: show sample data so the app isn't empty
  if (store.isFirstRun) hub.loadSampleData()

  const broadcast = () => win?.webContents.send('state-changed', hub.getState())

  const showWindow = (route?: string) => {
    if (!win) createWindow()
    if (win!.isMinimized()) win!.restore()
    win!.show()
    win!.focus()
    if (route) win!.webContents.send('navigate', route)
  }

  const notifier = new Notifier(store, () => hub.getState(), () => showWindow('/deadlines'))

  const applyTitleBar = () => {
    if (!win || process.platform !== 'win32') return
    const c = isDark(store.state.settings) ? DARK : LIGHT
    try {
      win.setTitleBarOverlay({ ...c, height: 40 })
    } catch {
      /* not supported */
    }
    win.setBackgroundColor(c.color)
  }

  function createWindow() {
    const c = isDark(store.state.settings) ? DARK : LIGHT
    win = new BrowserWindow({
      width: 1320,
      height: 840,
      minWidth: 960,
      minHeight: 620,
      show: false,
      title: 'LUMS Hub',
      icon: createAppIcon(256),
      backgroundColor: c.color,
      titleBarStyle: 'hidden',
      titleBarOverlay: { ...c, height: 40 },
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    win.once('ready-to-show', () => win?.show())

    win.on('close', (e) => {
      if (!quitting && store.state.settings.minimizeToTray) {
        e.preventDefault()
        win?.hide()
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
    if (patch.syncIntervalMin) scheduleSync()
    return hub.getState()
  })
  ipcMain.handle('hub:clearSampleData', () => {
    hub.clearSampleData()
    return hub.getState()
  })
  ipcMain.handle('hub:loadSampleData', () => {
    hub.loadSampleData()
    return hub.getState()
  })
  ipcMain.handle('hub:openExternal', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url)
  })
  ipcMain.handle('hub:testNotification', () => notifier.test())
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
  ipcMain.handle('hub:disconnect', async (_e, id: SourceId) => {
    await hub.disconnect(id)
    return hub.getState()
  })
  ipcMain.handle('hub:setLmsCalendarLink', async (_e, url: string) => {
    await hub.setLmsCalendarLink(url)
    notifier.check()
    return hub.getState()
  })

  nativeTheme.on('updated', () => {
    if (store.state.settings.theme === 'system') applyTitleBar()
  })

  // ---- Tray icon ----
  tray = new Tray(createAppIcon(32))
  tray.setToolTip('LUMS Hub')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open LUMS Hub', click: () => showWindow() },
      { label: 'Deadlines', click: () => showWindow('/deadlines') },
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

  app.on('second-instance', () => showWindow())
  app.on('before-quit', () => (quitting = true))

  createWindow()
  if (!SCREENSHOT_DIR) notifier.start()
  scheduleSync()
  doSync()

  if (SCREENSHOT_DIR) {
    const { writeFileSync, mkdirSync } = await import('fs')
    mkdirSync(SCREENSHOT_DIR, { recursive: true })
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    win!.webContents.once('did-finish-load', async () => {
      await wait(1500)
      const themes = (process.env['HUB_SCREENSHOT_THEMES'] ?? 'dark').split(',')
      const routes = (process.env['HUB_SCREENSHOT_ROUTES'] ?? '/today,/deadlines,/calendar,/courses,/courses/s-cs100,/grades,/inbox,/settings').split(',')
      for (const theme of themes) {
        store.state.settings.theme = theme as Settings['theme']
        applyTitleBar()
        broadcast()
        for (const r of routes) {
          win!.webContents.send('navigate', r)
          await wait(700)
          const img = await win!.webContents.capturePage()
          writeFileSync(join(SCREENSHOT_DIR, `${theme}-${r.replace(/\//g, '_').slice(1)}.png`), img.toPNG())
        }
      }
      quitting = true
      app.quit()
    })
  }
})

app.on('window-all-closed', () => {
  // Keep running in the tray; quit only from the tray menu
  if (process.platform !== 'win32' && process.platform !== 'linux') app.quit()
})
