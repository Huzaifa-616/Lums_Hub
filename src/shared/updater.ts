export const APP_VERSION = '1.0.2'
export const GITHUB_REPO = 'Huzaifa-616/Lums_Hub'
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`

export interface UpdateInfo {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  releaseUrl: string
  notes?: string
  publishedAt?: string
  winUrl?: string
  macZipUrl?: string
  macDmgUrl?: string
  androidApkUrl?: string
  iosIpaUrl?: string
}

export function normalizeSemver(v: string): number[] {
  return String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((n) => {
      const parsed = parseInt(n, 10)
      return Number.isFinite(parsed) ? parsed : 0
    })
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = normalizeSemver(latest)
  const b = normalizeSemver(current)
  const len = Math.max(a.length, b.length, 3)
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0
    const bv = b[i] ?? 0
    if (av > bv) return true
    if (av < bv) return false
  }
  return false
}

export function parseGitHubReleaseJson(raw: Record<string, any>, currentVersion = APP_VERSION): UpdateInfo {
  const tag = String(raw?.tag_name || '').trim()
  const latestVersion = tag.replace(/^v/i, '') || currentVersion
  const assets: Record<string, any>[] = Array.isArray(raw?.assets) ? raw.assets : []

  const findAsset = (pred: (name: string) => boolean): string | undefined => {
    const hit = assets.find((a) => typeof a?.name === 'string' && pred(a.name.toLowerCase()))
    return typeof hit?.browser_download_url === 'string' ? hit.browser_download_url : undefined
  }

  return {
    currentVersion,
    latestVersion,
    hasUpdate: isNewerVersion(latestVersion, currentVersion),
    releaseUrl: typeof raw?.html_url === 'string' ? raw.html_url : RELEASES_PAGE_URL,
    notes: typeof raw?.body === 'string' ? raw.body.trim() : undefined,
    publishedAt: typeof raw?.published_at === 'string' ? raw.published_at : undefined,
    winUrl: findAsset((n) => n.endsWith('.exe') && !n.includes('blockmap')),
    macZipUrl: findAsset((n) => n.includes('macos') && n.endsWith('.zip')),
    macDmgUrl: findAsset((n) => n.endsWith('.dmg')),
    androidApkUrl: findAsset((n) => n.endsWith('.apk')),
    iosIpaUrl: findAsset((n) => n.endsWith('.ipa'))
  }
}
