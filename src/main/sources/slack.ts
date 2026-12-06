import { BrowserWindow } from 'electron'
import type { Course, InboxDetail, InboxLink, InboxReply, SlackMessage, SourceData } from '../../shared/types'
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

const PARTITION = 'slack'
const SLACK_SIGNIN_URL = 'https://app.slack.com/'
const SLACK_APP_URL = 'https://app.slack.com/'
const SECRET_TEAMS = 'slack.teams'
const SECRET_DCOOKIE = 'slack.dCookie'

type Any = Record<string, any>

interface SlackTeamCred {
  id: string
  name: string
  domain?: string
  token: string
  userId?: string
}

/**
 * Connects to your Slack workspace(s) using your normal Slack web login.
 * Automatically reads your course channels, announcements, DMs, and @mentions
 * without needing workspace admin approval for a bot app.
 */
export class SlackSource implements DataSource {
  id = 'slack' as const
  label = 'Slack'

  constructor(
    private store: Store,
    private parent: () => BrowserWindow | null,
    private getKnownCourses: () => Course[] = () => []
  ) {}

  private get ses() {
    return partition(PARTITION)
  }

  isConnected(): boolean {
    return (
      !!this.store.meta('slack').connected ||
      !!this.store.getSecret(SECRET_DCOOKIE) ||
      this.getSavedTeams().length > 0
    )
  }

  async probeExistingSession(): Promise<boolean> {
    if (this.isConnected()) return true
    if (await this.hasAuthCookie()) {
      const meta = this.store.meta('slack')
      meta.connected = true
      meta.lastError = undefined
      this.store.save()
      return true
    }
    return false
  }

  private async hasAuthCookie(): Promise<boolean> {
    try {
      const cookies = await this.ses.cookies.get({ name: 'd' })
      return cookies.some(
        (c) =>
          c.domain?.includes('slack.com') &&
          (c.value.startsWith('xoxd-') || decodeURIComponent(c.value).startsWith('xoxd-'))
      )
    } catch {
      return false
    }
  }

  private getSavedTeams(): SlackTeamCred[] {
    const raw = this.store.getSecret(SECRET_TEAMS)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      return parsed.map((t: SlackTeamCred) => ({
        ...t,
        name: cleanWorkspaceName(t.name)
      }))
    } catch {
      return []
    }
  }

  private async resolveSsbLinks(links: { text: string; href: string }[]): Promise<SlackTeamCred[]> {
    const out: SlackTeamCred[] = []
    const seen = new Set<string>()

    for (const wl of links) {
      if (seen.has(wl.href)) continue
      seen.add(wl.href)
      try {
        const res = await this.ses.fetch(wl.href, { credentials: 'include', redirect: 'follow' })
        const html = await res.text()
        const tokMatch = html.match(/xoxc-[0-9a-zA-Z-]+/)
        const teamIdMatch =
          html.match(/"team_id"\s*:\s*"(T[A-Z0-9]+)"/i) || html.match(/\/client\/(T[A-Z0-9]+)/i)
        if (!tokMatch || !teamIdMatch) continue

        const userIdMatch = html.match(/"user_id"\s*:\s*"(U[A-Z0-9]+)"/i)
        const teamNameMatch = html.match(/"team_name"\s*:\s*"([^"]+)"/i)
        const domainMatch = wl.href.match(/https?:\/\/([a-z0-9-]+)\.slack\.com/i)
        const domain = domainMatch?.[1]

        let cleanName = teamNameMatch?.[1] ?? ''
        if (!cleanName && wl.text) {
          cleanName = cleanWorkspaceName(wl.text)
        }
        if (!cleanName) cleanName = domain ?? 'Slack'

        if (!out.some((t) => t.id === teamIdMatch[1])) {
          out.push({
            id: teamIdMatch[1],
            name: cleanName,
            domain,
            token: tokMatch[0],
            userId: userIdMatch?.[1]
          })
        }
      } catch {
        /* ignore single workspace failure */
      }
    }
    return out
  }

  /** Extract signed-in Slack workspaces (`xoxc-...` tokens) from a live Slack window. */
  private async extractTeamsFromWindow(win: BrowserWindow): Promise<SlackTeamCred[]> {
    if (win.isDestroyed()) return []
    try {
      const url = win.webContents.getURL()
      if (!/slack\.com/i.test(url) || /\/signin|\/workspace-signin/i.test(url)) return []

      const res = await win.webContents.executeJavaScript(`
        (() => {
          try {
            // 1) Check localConfig_v2 / localConfig_v3 in localStorage
            const raw = localStorage.getItem('localConfig_v2') || localStorage.getItem('localConfig_v3');
            if (raw) {
              const cfg = JSON.parse(raw);
              const teamsObj = cfg && cfg.teams ? cfg.teams : {};
              const out = [];
              for (const k of Object.keys(teamsObj)) {
                const t = teamsObj[k];
                if (t && t.token && String(t.token).startsWith('xox')) {
                  out.push({
                    id: t.id || k,
                    name: t.name || t.team_name || 'Slack',
                    domain: t.domain,
                    token: t.token,
                    userId: t.user_id
                  });
                }
              }
              if (out.length > 0) return { teams: out, ssbLinks: [] };
            }

            // 2) Check "Choose a workspace" / ssb/redirect links in DOM
            const ssbLinks = Array.from(document.querySelectorAll('a[href]'))
              .map(a => ({
                text: (a.innerText || '').replace(/\\s+/g, ' ').trim(),
                href: a.href
              }))
              .filter(x => /\\.slack\\.com\\/ssb\\/redirect/i.test(x.href));

            return { teams: [], ssbLinks };
          } catch {
            return { teams: [], ssbLinks: [] };
          }
        })()
      `)

      let teams: SlackTeamCred[] = Array.isArray(res?.teams) ? res.teams : []
      if (teams.length === 0 && Array.isArray(res?.ssbLinks) && res.ssbLinks.length > 0) {
        // Keep ALL workspaces (sorting active semester / course-matching ones first, never dropping non-tagged subjects)
        const allLinks: { text: string; href: string }[] = res.ssbLinks
        const ordered = [...allLinks].sort((a, b) => {
          const sa = /26|27|fall|spring|\b[a-z]{2,5}\s*-?\s*\d{3}/i.test(a.text + a.href) ? 1 : 0
          const sb = /26|27|fall|spring|\b[a-z]{2,5}\s*-?\s*\d{3}/i.test(b.text + b.href) ? 1 : 0
          return sb - sa
        })
        teams = await this.resolveSsbLinks(ordered.slice(0, 8))
      }

      if (teams.length > 0) {
        this.store.setSecret(SECRET_TEAMS, JSON.stringify(teams))
        return teams
      }
    } catch {
      /* ignore */
    }
    return []
  }

  private check = async (win?: BrowserWindow): Promise<boolean> => {
    if (win && !win.isDestroyed()) {
      const teams = await this.extractTeamsFromWindow(win)
      if (teams.length > 0) return true
    }
    if (this.getSavedTeams().length > 0) return true
    // Also check if the user signed in (`d=xoxd-...` cookie exists) and is on the workspace chooser page
    if (win && !win.isDestroyed()) {
      const url = win.webContents.getURL()
      if (/app\.slack\.com/i.test(url) && !/signin/i.test(url) && (await this.hasAuthCookie())) {
        return true
      }
    }
    return false
  }

  async connect(): Promise<boolean> {
    const ok = await openSignInWindow({
      partitionId: PARTITION,
      url: SLACK_SIGNIN_URL,
      title: 'Sign in to Slack',
      check: this.check,
      parent: this.parent()
    })
    if (ok) {
      await persistSessionCookies(this.ses, 'slack.com')
      let teams = this.getSavedTeams()
      if (teams.length === 0) {
        teams = await this.refreshTeamsQuietly()
      }
      const meta = this.store.meta('slack')
      meta.connected = true
      meta.account = teams.map((t) => t.name).join(', ') || 'Signed in'
      meta.lastError = undefined
      this.store.save()
    }
    return ok
  }

  private async backupOrRestoreDCookie(): Promise<void> {
    try {
      const cookies = await this.ses.cookies.get({ name: 'd' })
      const hit = cookies.find(
        (c) =>
          c.domain?.includes('slack.com') &&
          (c.value.startsWith('xoxd-') || decodeURIComponent(c.value).startsWith('xoxd-'))
      )
      if (hit?.value) {
        this.store.setSecret(SECRET_DCOOKIE, hit.value)
        return
      }
      const savedD = this.store.getSecret(SECRET_DCOOKIE)
      if (savedD) {
        const exp = Math.floor(Date.now() / 1000) + 365 * 86400
        await this.ses.cookies.set({
          url: 'https://slack.com/',
          name: 'd',
          value: savedD,
          domain: '.slack.com',
          path: '/',
          secure: true,
          httpOnly: true,
          expirationDate: exp
        })
        await this.ses.cookies.flushStore().catch(() => undefined)
      }
    } catch {
      /* ignore */
    }
  }

  async disconnect(): Promise<void> {
    await this.ses.clearStorageData()
    this.store.setSecret(SECRET_TEAMS, null)
    this.store.setSecret(SECRET_DCOOKIE, null)
    const meta = this.store.meta('slack')
    meta.connected = false
    meta.account = undefined
    this.store.save()
  }

  private async refreshTeamsQuietly(): Promise<SlackTeamCred[]> {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { partition: `persist:${PARTITION}`, contextIsolation: true, nodeIntegration: false }
    })
    try {
      await win.loadURL(SLACK_APP_URL)
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 1500))
        const teams = await this.extractTeamsFromWindow(win)
        if (teams.length > 0) return teams
      }
      return []
    } catch {
      return []
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
  }

  private async slackApi(token: string, method: string, params: Record<string, string> = {}): Promise<Any> {
    const body = new URLSearchParams({ token, ...params }).toString()
    const res = await this.ses.fetch(`https://slack.com/api/${method}`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${method}`)
    return (await res.json()) as Any
  }

  async sync(prev: SourceData, log: SyncLog, isRetry = false): Promise<SourceData> {
    const out = emptySourceData()
    await this.backupOrRestoreDCookie()
    let teams = this.getSavedTeams()
    if (teams.length === 0) {
      log('Discovering Slack workspaces…')
      teams = await this.refreshTeamsQuietly()
    }
    if (teams.length === 0) {
      throw new AuthError('Slack sign-in expired. Open Settings and sign in to Slack again.')
    }

    await persistSessionCookies(this.ses, 'slack.com')
    const knownCourses = this.getKnownCourses()
    let validTeams = 0
    let sawAuthRejection = false

    await Promise.all(
      teams.map(async (team) => {
      try {
        const convRes = await this.slackApi(team.token, 'users.conversations', {
          types: 'public_channel,private_channel,im',
          exclude_archived: 'true',
          limit: '60'
        })
        if (!convRes.ok) {
          const errCode = String(convRes.error ?? 'auth failed')
          log(`${team.name}: ${errCode}`)
          if (/invalid_auth|token_revoked|token_expired|not_authed|account_inactive/i.test(errCode)) {
            sawAuthRejection = true
          }
          return
        }
        validTeams++
        const channels: Any[] = convRes.channels ?? []
        const userCache = new Map<string, string>()

        const resolveUser = async (uid?: string): Promise<string> => {
          if (!uid) return 'Slack'
          const cached = userCache.get(uid)
          if (cached) return cached
          try {
            const uRes = await this.slackApi(team.token, 'users.info', { user: uid })
            const name =
              uRes?.user?.profile?.real_name ||
              uRes?.user?.real_name ||
              uRes?.user?.profile?.display_name ||
              uRes?.user?.name ||
              uid
            userCache.set(uid, String(name))
            return String(name)
          } catch {
            return uid
          }
        }

        // Prioritize course channels, announcements, general, and DMs (up to 12 active channels per workspace)
        const scoredChannels = channels
          .map((ch) => {
            const name = String(ch.name ?? '')
            const courseId = matchCourse(name, team.name, knownCourses)
            let priority = 0
            if (courseId) priority += 3
            if (/announce|general|deadline|quiz|exam|assignment|lab/i.test(name)) priority += 2
            if (ch.is_im) priority += 1
            return { ch, name, courseId, priority }
          })
          .sort((a, b) => b.priority - a.priority)
          .slice(0, 12)

        await Promise.all(
          scoredChannels.map(async ({ ch, name, courseId }) => {
          try {
            const hist = await this.slackApi(team.token, 'conversations.history', {
              channel: String(ch.id),
              limit: '8'
            })
            if (!hist.ok || !Array.isArray(hist.messages)) return

            for (const m of hist.messages) {
              if (m.subtype && m.subtype !== 'bot_message' && m.subtype !== 'thread_broadcast') continue
              const rawText = String(m.text ?? '').trim()
              if (!rawText) continue

              const isMention =
                (!!team.userId && rawText.includes(`<@${team.userId}>`)) ||
                /<!(channel|here|everyone)>/i.test(rawText) ||
                !!ch.is_im

              const cleanText = cleanSlackMrkdwn(rawText)
              const links = extractSlackLinks(rawText, m)
              const extraAttachmentText = Array.isArray(m.attachments)
                ? m.attachments
                    .map((a: Any) => [a.title, a.text].filter(Boolean).join('\n'))
                    .filter(Boolean)
                    .join('\n\n')
                : ''
              const fullText = [cleanText, extraAttachmentText ? cleanSlackMrkdwn(extraAttachmentText) : '']
                .filter(Boolean)
                .join('\n\n')
              const author = m.username ? String(m.username) : await resolveUser(m.user)
              const tsSeconds = parseFloat(String(m.ts ?? '0'))
              const postedAt =
                tsSeconds > 0 ? toIso(tsSeconds * 1000) ?? new Date().toISOString() : new Date().toISOString()
              const chLabel = ch.is_im ? `DM · ${author}` : `#${name || 'channel'}`
              const matchedCourse = courseId ?? matchCourse(fullText, team.name, knownCourses)

              out.slack.push({
                id: `sl-${team.id}-${ch.id}-${m.ts ?? shortHash(fullText)}`,
                workspace: team.name,
                channel: chLabel,
                author,
                text: fullText.slice(0, 12_000),
                links: links.length ? links : undefined,
                teamId: team.id,
                channelId: String(ch.id),
                ts: m.ts ? String(m.ts) : undefined,
                replyCount: Number(m.reply_count ?? 0) || undefined,
                postedAt,
                mention: isMention,
                courseId: matchedCourse,
                url: `https://app.slack.com/client/${team.id}/${ch.id}`,
                source: 'slack'
              })
            }
          } catch {
            /* ignore single channel error */
          }
          })
        )
      } catch (err) {
        log(`${team.name}: ${(err as Error).message}`)
      }
      })
    )

    if (validTeams === 0) {
      if (!sawAuthRejection) {
        log('Offline — keeping cached Slack messages until connection returns.')
        return prev
      }
      // Clear rotated xoxc- tokens and auto-refresh once using the persistent d=xoxd- cookie!
      this.store.setSecret(SECRET_TEAMS, null)
      await this.backupOrRestoreDCookie()
      if (!isRetry && (await this.hasAuthCookie())) {
        log('Slack workspace token rotated — refreshing automatically…')
        return this.sync(prev, log, true)
      }
      throw new AuthError('Slack session expired. Please sign in to Slack again in Settings.')
    }

    out.slack.sort((a, b) => b.postedAt.localeCompare(a.postedAt))
    this.store.meta('slack').account = teams.map((t) => t.name).join(', ')
    log(`Workspaces: ${validTeams}, messages synced: ${out.slack.length}`)
    return out
  }

  /** Fetch full Slack thread replies & links on demand when a message is opened. */
  async fetchFullMessage(msg: SlackMessage): Promise<InboxDetail> {
    const baseLinks = msg.links && msg.links.length > 0 ? msg.links : extractLinks(msg.text)
    let teamId = msg.teamId
    let channelId = msg.channelId
    let ts = msg.ts
    if (!teamId || !channelId || !ts) {
      const m = msg.id.match(/^sl-([^-]+)-([^-]+)-(.+)$/)
      if (m) {
        teamId = m[1]
        channelId = m[2]
        ts = m[3]
      }
    }
    const team = this.getSavedTeams().find((t) => t.id === teamId)
    if (!team || !channelId || !ts || !/^\d+\.\d+$/.test(ts)) {
      return { body: msg.text, links: baseLinks, replies: msg.replies }
    }

    try {
      const repRes = await this.slackApi(team.token, 'conversations.replies', {
        channel: channelId,
        ts,
        limit: '30'
      })
      if (!repRes.ok || !Array.isArray(repRes.messages) || repRes.messages.length === 0) {
        return { body: msg.text, links: baseLinks, replies: msg.replies }
      }
      const userCache = new Map<string, string>()
      const resolveUser = async (uid?: string): Promise<string> => {
        if (!uid) return 'Slack'
        if (userCache.has(uid)) return userCache.get(uid)!
        try {
          const u = await this.slackApi(team.token, 'users.info', { user: uid })
          const name =
            u?.user?.profile?.real_name ||
            u?.user?.real_name ||
            u?.user?.profile?.display_name ||
            u?.user?.name ||
            uid
          userCache.set(uid, String(name))
          return String(name)
        } catch {
          return uid
        }
      }

      const [parent, ...rest] = repRes.messages
      const parentRaw = String(parent?.text ?? '')
      const parentBody = parentRaw ? cleanSlackMrkdwn(parentRaw) : msg.text
      const parentLinks = parentRaw ? extractSlackLinks(parentRaw, parent) : baseLinks
      const replies: InboxReply[] = []

      for (const r of rest) {
        const rRaw = String(r.text ?? '').trim()
        if (!rRaw) continue
        const rAuthor = r.username ? String(r.username) : await resolveUser(r.user)
        const rTs = parseFloat(String(r.ts ?? '0'))
        replies.push({
          author: rAuthor,
          body: cleanSlackMrkdwn(rRaw),
          postedAt: rTs > 0 ? toIso(rTs * 1000) : undefined,
          links: extractSlackLinks(rRaw, r)
        })
      }

      return { body: parentBody || msg.text, links: parentLinks, replies }
    } catch {
      return { body: msg.text, links: baseLinks, replies: msg.replies }
    }
  }
}

function cleanWorkspaceName(raw: string): string {
  return raw
    .replace(/^Open\s+/i, '')
    .replace(/^[A-Z0-9]{1,2}(?=[A-Z][a-z]+\s+\d{3})/, '')
    .replace(/\s+[a-z0-9-]+\.slack\.com.*$/i, '')
    .replace(/\s+\d+\s+members?.*$/i, '')
    .trim()
}

function matchCourse(text: string, workspaceName: string, knownCourses: Course[]): string | undefined {
  const combined = `${text} ${workspaceName}`
  for (const c of knownCourses) {
    const compact = c.code.replace(/\s+/g, '\\s*[-_]?\\s*')
    if (new RegExp(`(?:^|[^A-Za-z])${compact}\\b`, 'i').test(combined)) return c.id
  }
  const parsed = parseCourseCode(combined)
  if (parsed && knownCourses.some((c) => c.id === `course:${parsed.key}`)) {
    return `course:${parsed.key}`
  }
  return undefined
}

function extractSlackLinks(rawText: string, m: Any): InboxLink[] {
  const seen = new Set<string>()
  const out: InboxLink[] = []
  const add = (url?: string, label?: string) => {
    if (!url || !/^https?:\/\//i.test(url)) return
    const clean = url.replace(/[),.;:]+$/, '').trim()
    if (seen.has(clean)) return
    seen.add(clean)
    let lbl = (label || '').trim()
    if (!lbl || lbl.length > 72 || /^https?:\/\//i.test(lbl)) {
      try {
        const u = new URL(clean)
        lbl = u.hostname.replace(/^www\./, '') + (u.pathname && u.pathname !== '/' ? u.pathname.slice(0, 28) : '')
      } catch {
        lbl = clean.slice(0, 48)
      }
    }
    out.push({ label: lbl, url: clean })
  }

  const re = /<(https?:\/\/[^>|]+)(?:\|([^>]+))?>/g
  let hit: RegExpExecArray | null
  while ((hit = re.exec(rawText)) !== null) {
    add(hit[1], hit[2])
  }
  for (const l of extractLinks(rawText)) add(l.url, l.label)
  if (Array.isArray(m?.attachments)) {
    for (const a of m.attachments) {
      add(a.title_link || a.from_url || a.original_url, a.title || a.service_name)
      for (const l of extractLinks(a.text)) add(l.url, l.label)
    }
  }
  if (Array.isArray(m?.files)) {
    for (const f of m.files) {
      add(f.permalink || f.url_private, f.title || f.name)
    }
  }
  return out.slice(0, 25)
}

function cleanSlackMrkdwn(text: string): string {
  return stripHtml(
    text
      .replace(/<!(channel|here|everyone)>/gi, '@$1')
      .replace(/<@[A-Z0-9]+(?:\|([^>]+))?>/g, (_m, name) => (name ? `@${name}` : '@user'))
      .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
      .replace(/<(https?:\/\/[^>|]+)\|([^>]+)>/g, '$2 ($1)')
      .replace(/<(https?:\/\/[^>]+)>/g, '$1')
  )
}
