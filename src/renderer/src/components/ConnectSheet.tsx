import { useEffect, useRef, useState } from 'react'
import { BookOpen, Eye, EyeOff, Globe, Hash, KeyRound, Loader2, Mail, MessageSquare, School, X } from 'lucide-react'
import { useHub } from '@/store'
import { Button } from './ui'
import {
  isAndroidMobileRuntime,
  isIosMobileRuntime,
  loginPiazzaBrowserOnAndroid,
  loginSlackOnAndroid,
  loginSlackWithCookieOnAndroid
} from '@/mobile/androidHub'

export function ConnectSheet({
  source,
  onClose
}: {
  source: 'lms' | 'zambeel' | 'piazza' | 'slack'
  onClose: () => void
}) {
  const { state, loginLmsWithCredentials, loginZambeelWithCredentials, loginPiazzaWithCredentials, connect } = useHub()
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const [slackCookie, setSlackCookie] = useState('')
  const [showManualSlack, setShowManualSlack] = useState(false)
  const [showPass, setShowPass] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const userRef = useRef<HTMLInputElement>(null)
  const isAndroid = isAndroidMobileRuntime()
  const isIos = isIosMobileRuntime()
  const isOwner = state.sources.some((src) => src.connected && /\b30100471\b/.test(src.account ?? ''))

  useEffect(() => {
    const t = setTimeout(() => {
      if (source !== 'slack') userRef.current?.focus()
    }, 80)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(t)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose, source])

  const isLms = source === 'lms'
  const isZambeel = source === 'zambeel'
  const isSlack = source === 'slack'

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user.trim() || !pass) return
    setErr(null)
    setBusy(true)
    try {
      if (isLms) {
        await loginLmsWithCredentials(user.trim(), pass)
      } else if (isZambeel) {
        await loginZambeelWithCredentials(user.trim(), pass)
      } else {
        await loginPiazzaWithCredentials(user.trim(), pass)
      }
      onClose()
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex))
    } finally {
      setBusy(false)
    }
  }

  const handleBrowserSignIn = async () => {
    setErr(null)
    setBusy(true)
    try {
      if (isLms) {
        await connect('lms')
      } else if (isZambeel) {
        await connect('zambeel')
      } else if (isAndroid) {
        await loginPiazzaBrowserOnAndroid()
      } else {
        await connect('piazza')
      }
      onClose()
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex))
    } finally {
      setBusy(false)
    }
  }

  const handleSlackMode = async (mode: 'email' | 'workspace') => {
    setErr(null)
    setBusy(true)
    try {
      const res = await loginSlackOnAndroid(mode)
      if (res.ok) {
        onClose()
      } else if (!res.cancelled) {
        setErr('Sign-in did not finish loading a workspace. After entering your 6-digit email code, tap Open on your course workspace inside the Slack sheet.')
      }
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex))
    } finally {
      setBusy(false)
    }
  }

  const handleSlackManualCookie = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!slackCookie.trim()) return
    setErr(null)
    setBusy(true)
    try {
      await loginSlackWithCookieOnAndroid(slackCookie.trim())
      onClose()
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="sheet-in max-h-[92dvh] w-full max-w-[420px] overflow-y-auto rounded-t-3xl border border-line bg-panel p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-panel-2 text-fg">
              {isLms ? <BookOpen size={17} /> : isZambeel ? <School size={17} /> : isSlack ? <Hash size={17} /> : <MessageSquare size={17} />}
            </span>
            <div>
              <h3 className="text-base font-semibold text-fg">
                {isLms ? 'Connect LUMS LMS' : isZambeel ? 'Connect Zambeel' : isSlack ? 'Connect Slack' : 'Connect Piazza'}
              </h3>
              <p className="text-xs text-muted">Saved locally on this device only</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-panel-2 hover:text-fg"
          >
            <X size={17} />
          </button>
        </div>

        {isSlack ? (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-muted">
              Choose how to sign in below. Even if your Slack uses Google or LUMS email, entering your email sends a quick 6-digit login code that signs in all your course workspaces at once.
            </p>

            <button
              type="button"
              disabled={busy}
              onClick={() => handleSlackMode('email')}
              className="flex w-full items-center gap-3 rounded-xl border border-fg bg-accent px-4 py-3 text-left text-accent-fg transition hover:opacity-92 disabled:opacity-50"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/15">
                {busy ? <Loader2 size={16} className="spin" /> : <Mail size={16} />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold">Sign in with Email Code</div>
                <div className="text-[11px] opacity-80">Works for Google, LUMS &amp; all Slack accounts</div>
              </div>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => handleSlackMode('workspace')}
              className="flex w-full items-center gap-3 rounded-xl border border-line bg-panel-2/60 px-4 py-3 text-left text-fg transition hover:bg-panel-2 disabled:opacity-50"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-panel text-fg shadow-2xs">
                <KeyRound size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold">Sign in with Workspace Password</div>
                <div className="text-[11px] text-muted">Enter workspace domain (e.g. cs200-fall26) &amp; password</div>
              </div>
            </button>

            {err && (
              <div className="rounded-xl border border-danger/25 bg-danger/5 px-3 py-2 text-xs text-danger">
                {err}
              </div>
            )}

            <div className="border-t border-line pt-3">
              {!isIos && isOwner && (
                <p className="mb-2 text-[11px] leading-relaxed text-muted">
                  <strong className="font-semibold text-fg">Owner USB tip:</strong> Already signed into Slack on your laptop? Plug in USB and click <strong className="font-semibold text-fg">Sync My Account</strong> in Laptop Settings to transfer Slack automatically.
                </p>
              )}

              <button
                type="button"
                onClick={() => setShowManualSlack((v) => !v)}
                className="text-[11px] font-medium text-muted underline-offset-2 hover:text-fg hover:underline"
              >
                {showManualSlack ? 'Hide manual cookie input' : 'Or paste Slack d-cookie (xoxd-…) manually'}
              </button>

              {showManualSlack && (
                <form onSubmit={handleSlackManualCookie} className="mt-2.5 flex gap-2">
                  <input
                    type="password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="xoxd-..."
                    value={slackCookie}
                    onChange={(e) => setSlackCookie(e.target.value)}
                    className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-panel-2/70 px-3 text-sm text-fg outline-none focus:border-fg focus:bg-panel"
                  />
                  <Button type="submit" variant="primary" size="sm" disabled={busy || !slackCookie.trim()} className="h-10 px-3.5">
                    Save
                  </Button>
                </form>
              )}
            </div>
          </div>
        ) : (
          <>
            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-muted">
                  {isLms ? 'LUMS ID / Roll Number' : isZambeel ? 'Zambeel ID / Roll Number' : 'Piazza Email'}
                </label>
                <input
                  ref={userRef}
                  name="username"
                  type={isLms || isZambeel ? 'text' : 'email'}
                  inputMode={isLms || isZambeel ? 'text' : 'email'}
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={isLms || isZambeel ? 'e.g. 27100123' : 'you@lums.edu.pk'}
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  className="h-12 w-full rounded-xl border border-line bg-panel-2/70 px-3.5 text-base text-fg outline-none transition focus:border-fg focus:bg-panel sm:h-10 sm:text-sm"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-muted">Password</label>
                <div className="relative">
                  <input
                    name="password"
                    type={showPass ? 'text' : 'password'}
                    autoComplete="current-password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="Enter password"
                    value={pass}
                    onChange={(e) => setPass(e.target.value)}
                    className="h-12 w-full rounded-xl border border-line bg-panel-2/70 pr-11 pl-3.5 text-base text-fg outline-none transition focus:border-fg focus:bg-panel sm:h-10 sm:text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:text-fg"
                    tabIndex={-1}
                    aria-label={showPass ? 'Hide password' : 'Show password'}
                  >
                    {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              {err && (
                <div className="rounded-xl border border-danger/25 bg-danger/5 px-3 py-2 text-xs text-danger">
                  {err}
                </div>
              )}

              <Button
                type="submit"
                variant="primary"
                disabled={busy || !user.trim() || !pass}
                className="h-11 w-full text-sm font-semibold sm:h-10"
              >
                {busy ? (
                  <>
                    <Loader2 size={15} className="spin" /> Signing in &amp; syncing…
                  </>
                ) : (
                  'Sign in & Sync'
                )}
              </Button>
            </form>

            {(!isLms || !isAndroid) && (
              <div className="mt-3 border-t border-line pt-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleBrowserSignIn}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-line bg-panel text-xs font-medium text-muted transition hover:bg-panel-2 hover:text-fg"
                >
                  <Globe size={14} />
                  {isLms
                    ? 'Or sign in via browser window'
                    : isZambeel
                      ? 'Or sign in via Zambeel web portal'
                      : 'Or sign in via Piazza web login (SSO)'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
