import { app, Notification, shell } from 'electron'
import { execFile, spawn } from 'child_process'
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { promisify } from 'util'
import { APP_VERSION, parseGitHubReleaseJson, RELEASES_API_URL, RELEASES_PAGE_URL, type UpdateInfo } from '../shared/updater'
import type { Store } from './store'

const execFileAsync = promisify(execFile)

async function downloadWithProgress(
  url: string,
  destPath: string,
  onProgress: (percent: number) => void
): Promise<void> {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': `LUMS-Hub/${APP_VERSION}` }
  })
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (HTTP ${res.status})`)
  }
  const total = Number(res.headers.get('content-length') || 0)
  let received = 0
  let lastReported = -1

  const fileStream = createWriteStream(destPath)
  const reader = res.body.getReader()

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        received += value.byteLength
        if (!fileStream.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => fileStream.once('drain', resolve))
        }
        if (total > 0) {
          const pct = Math.min(99, Math.round((received / total) * 100))
          if (pct !== lastReported) {
            lastReported = pct
            onProgress(pct)
          }
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()))
    })
    onProgress(100)
  } catch (err) {
    fileStream.destroy()
    throw err
  }
}

export async function checkDesktopUpdate(
  store: Store,
  onNotificationClick: () => void,
  silent = true
): Promise<UpdateInfo> {
  const currentVersion = app.getVersion() && app.getVersion() !== '0.1.0' ? app.getVersion() : APP_VERSION
  try {
    const res = await fetch(RELEASES_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `LUMS-Hub/${currentVersion}`
      }
    })
    if (!res.ok) {
      if (!silent) throw new Error(`GitHub check returned HTTP ${res.status}`)
      return { currentVersion, latestVersion: currentVersion, hasUpdate: false, releaseUrl: RELEASES_PAGE_URL }
    }
    const json = (await res.json()) as Record<string, any>
    const info = parseGitHubReleaseJson(json, currentVersion)

    if (info.hasUpdate && store.state.settings.notificationsEnabled && Notification.isSupported()) {
      const notifKey = `appupdate:${info.latestVersion}`
      if (!store.state.user.notified[notifKey]) {
        store.state.user.notified[notifKey] = true
        store.save()
        const n = new Notification({
          title: `LUMS Hub v${info.latestVersion} Available`,
          body: 'Click to update in one click — all your accounts, courses & data stay saved.'
        })
        n.on('click', onNotificationClick)
        n.show()
      }
    }
    return info
  } catch (err) {
    if (!silent) throw err
    return { currentVersion, latestVersion: currentVersion, hasUpdate: false, releaseUrl: RELEASES_PAGE_URL }
  }
}

export async function installDesktopUpdate(
  info: UpdateInfo,
  onProgress: (percent: number, stage: string) => void,
  prepareQuit: () => void
): Promise<{ ok: boolean; message: string }> {
  if (process.platform === 'win32' && info.winUrl) {
    const dest = join(tmpdir(), `LUMS-Hub-Setup-v${info.latestVersion}.exe`)
    onProgress(1, 'Downloading Windows update…')
    await downloadWithProgress(info.winUrl, dest, (pct) => onProgress(pct, `Downloading update… ${pct}%`))
    onProgress(100, 'Installing & restarting…')

    // Launch one-click NSIS installer detached; it overwrites %LOCALAPPDATA%\Programs\lums-hub
    // while keeping %APPDATA%\LUMS Hub\hub-data.json + cookies 100% intact, then relaunches!
    const child = spawn(dest, [], {
      detached: true,
      stdio: 'ignore'
    })
    child.unref()
    setTimeout(() => {
      prepareQuit()
      app.quit()
    }, 350)
    return { ok: true, message: 'Installing update — LUMS Hub will restart automatically in a few seconds.' }
  }

  if (process.platform === 'darwin') {
    const exe = process.execPath
    const appIdx = exe.indexOf('.app/Contents/MacOS/')
    const currentAppBundle = appIdx > 0 ? exe.slice(0, appIdx + 4) : null

    if (currentAppBundle && info.macZipUrl) {
      try {
        accessSync(dirname(currentAppBundle), constants.W_OK)
        const workDir = join(tmpdir(), `lumshub-mac-upd-${Date.now()}`)
        mkdirSync(workDir, { recursive: true })
        const zipPath = join(workDir, 'update.zip')
        const extractDir = join(workDir, 'extracted')
        mkdirSync(extractDir, { recursive: true })

        onProgress(1, 'Downloading macOS update…')
        await downloadWithProgress(info.macZipUrl, zipPath, (pct) => onProgress(pct, `Downloading update… ${pct}%`))
        onProgress(99, 'Applying update…')

        await execFileAsync('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir])
        const newAppBundle = join(extractDir, 'LUMS Hub.app')
        if (existsSync(newAppBundle)) {
          await execFileAsync('/usr/bin/xattr', ['-cr', newAppBundle]).catch(() => undefined)
          rmSync(currentAppBundle, { recursive: true, force: true })
          await execFileAsync('/bin/mv', [newAppBundle, currentAppBundle])
          rmSync(workDir, { recursive: true, force: true })
          onProgress(100, 'Restarting LUMS Hub…')
          setTimeout(() => {
            prepareQuit()
            app.relaunch()
            app.exit(0)
          }, 300)
          return { ok: true, message: 'Updated! Restarting LUMS Hub…' }
        }
      } catch {
        // Fallback to DMG download if /Applications requires admin password
      }
    }

    if (info.macDmgUrl) {
      const dmgDest = join(app.getPath('downloads'), `LUMS-Hub-v${info.latestVersion}.dmg`)
      onProgress(1, 'Downloading macOS installer…')
      await downloadWithProgress(info.macDmgUrl, dmgDest, (pct) => onProgress(pct, `Downloading… ${pct}%`))
      await shell.openPath(dmgDest)
      return { ok: true, message: 'Opened installer DMG — drag LUMS Hub to Applications to finish updating.' }
    }
  }

  await shell.openExternal(info.releaseUrl || RELEASES_PAGE_URL)
  return { ok: true, message: 'Opened download page in your browser.' }
}
