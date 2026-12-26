import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import gsap from 'gsap'
import RollingNumber from './RollingNumber'
import LandingSection from './LandingSection'
import { copyToClipboard } from '../utils/clipboard'
import type { CommunityStats } from '../hooks/useCommunityStats'

function PasswordStrengthMeter({ password, strength, valid, visible, isHu }: { password: string; strength: number; valid: boolean; visible: boolean; isHu: boolean }) {
  const criteria = [
    { label: isHu ? '6-24 karakter' : '6-24 characters', ok: password.length >= 6 },
    { label: isHu ? 'kisbetű' : 'lowercase', ok: /[a-záéíóöőúüű]/.test(password) },
    { label: isHu ? 'nagybetű' : 'uppercase', ok: /[A-ZÁÉÍÓÖŐÚÜŰ]/.test(password) },
    { label: isHu ? 'szám' : 'number', ok: /\d/.test(password) },
    { label: isHu ? 'szimbólum' : 'symbol', ok: /[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű0-9]/.test(password) },
  ]
  const missing = criteria.find((item) => !item.ok)?.label
  return (
    <div className={`overflow-hidden px-1 transition-all duration-300 ease-out ${visible ? 'max-h-16 pt-1 opacity-100' : 'max-h-0 pt-0 opacity-0'}`}>
      <div className="relative h-1 overflow-hidden rounded-full bg-white/10" role="meter" aria-label={isHu ? `Jelszó erőssége: ${strength}/5` : `Password strength: ${strength}/5`} aria-valuemin={0} aria-valuemax={5} aria-valuenow={strength}>
        <div className={`absolute inset-y-0 left-0 rounded-full transition-all duration-500 ease-out ${strength === 5 ? 'bg-emerald-300' : valid ? 'bg-emerald-500' : strength <= 1 ? 'bg-red-400' : strength === 2 ? 'bg-orange-400' : 'bg-amber-400'}`} style={{ width: `${(strength / 5) * 100}%` }} />
        {[20, 40, 60, 80].map((left) => (<span key={left} className="absolute inset-y-0 w-1 -translate-x-1/2 bg-[#0b1020]" style={{ left: `${left}%` }} />))}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center text-xs text-white/45">
        {strength === 5 ? (
          <span key="strong" className="animate-[blurFadeIn_.45s_ease-out] text-emerald-300">{isHu ? 'Erős jelszó' : 'Strong password'}</span>
        ) : valid ? (
          <span key="ok" className="animate-[blurFadeIn_.45s_ease-out] text-emerald-400">{isHu ? `Megfelelő jelszó, ${missing} bónusszal erős` : `Good password, add ${missing} to make it strong`}</span>
        ) : criteria.map((item) => (
          <span key={item.label} className={`overflow-hidden whitespace-nowrap transition-all duration-500 ease-out ${item.ok ? 'max-w-0 pr-0 opacity-0 blur-sm' : 'max-w-32 pr-2 opacity-100 blur-0'}`}>{item.label}</span>
        ))}
      </div>
    </div>
  )
}

export default function StartScreen({
  communityStats,
  sandboxToken,
  setSandboxToken,
  authError,
  handleGoogleClick,
  pendingGoogle,
  completeGoogleRegister,
  clearPendingGoogle,
  clearAuthError,
  handleEmailAuth,
  handleForgotPassword,
  handleResendVerification,
  handleDevOwnerLogin,
  navigateTo,
  passwordToken = null,
}: {
  communityStats: CommunityStats | null
  sandboxToken: string
  setSandboxToken: (token: string) => void
  authError: string | null
  handleGoogleClick: (mode?: 'login' | 'register', extra?: Record<string, unknown>) => void
  pendingGoogle: { name: string; email: string } | null
  completeGoogleRegister: (extra: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>
  clearPendingGoogle: () => void
  clearAuthError: () => void
  handleEmailAuth: (mode: 'login' | 'register', form: { fullName: string; email: string; password: string; username: string; birthDate: string; legalAccepted: boolean }) => Promise<{ ok: boolean; error?: string; code?: string; emailVerificationRequired?: boolean }>
  handleForgotPassword: (email: string) => Promise<{ ok: boolean; error?: string }>
  handleResendVerification: (email: string) => Promise<void>
  handleDevOwnerLogin: () => Promise<void>
  navigateTo: (path: string) => void
  passwordToken?: string | null
}) {
  const { t, i18n } = useTranslation()
  const isHu = !i18n.language?.toLowerCase().startsWith('en')
  const [authPanel, setAuthPanel] = useState<null | 'register' | 'password' | 'legacy'>(passwordToken ? 'password' : null)
  const [authLegalAccepted, setAuthLegalAccepted] = useState(false)
  const [authAdultDeclared, setAuthAdultDeclared] = useState(false)
  const [authUsernameStatus, setAuthUsernameStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle')
  const [authUsernameError, setAuthUsernameError] = useState('')
  const [authForm, setAuthForm] = useState({ fullName: '', email: '', password: '', username: '', birthDate: '' })
  const [authBusy, setAuthBusy] = useState(false)
  const [authMessage, setAuthMessage] = useState('')
  const [authNotice, setAuthNotice] = useState('')
  const [authRegistered, setAuthRegistered] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [newPasswordFocused, setNewPasswordFocused] = useState(false)
  const [passwordState, setPasswordState] = useState<'idle' | 'done' | 'error'>('idle')
  const [passwordMessage, setPasswordMessage] = useState('')
  const clearAuthFeedback = () => { clearAuthError(); setAuthMessage(''); setAuthNotice('') }
  const switchAuthPanel = (next: 'register' | 'legacy') => { clearAuthFeedback(); clearPendingGoogle(); setAuthPanel(next) }
  const closeAuthPanel = () => { clearAuthFeedback(); clearPendingGoogle(); setAuthPanel(null) }
  useEffect(() => {
    if (!passwordToken) return
    try { window.history.replaceState(null, '', '/') } catch { /* ignore */ }
  }, [passwordToken])
  const newPasswordStrength = [newPassword.length >= 6, /[a-záéíóöőúüű]/.test(newPassword), /[A-ZÁÉÍÓÖŐÚÜŰ]/.test(newPassword), /\d/.test(newPassword), /[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű0-9]/.test(newPassword)].filter(Boolean).length
  const newPasswordValid = newPassword.length <= 24 && newPasswordStrength >= 4
  const submitPassword = async () => {
    if (!passwordToken || !newPasswordValid || authBusy) return
    setAuthBusy(true); setPasswordMessage('')
    try {
      const res = await fetch('/api/owner/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: passwordToken, password: newPassword }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setPasswordState('error'); setPasswordMessage(data.error || (isHu ? 'A jelszó beállítása nem sikerült.' : 'Setting your password failed.')); return }
      // Save and sign in means exactly that: use the just-set
      // password once for the legacy login endpoint, then clear it.
      // If that fails, fall back to the legacy password panel with
      // only the email prefilled.
      const login = data.email
        ? await handleEmailAuth('login', { ...authForm, email: data.email, password: newPassword, legalAccepted: true })
        : { ok: false }
      setAuthForm((form) => ({ ...form, email: data.email || form.email, password: '' }))
      setNewPassword('')
      if (!login.ok) { setPasswordState('done'); return }
      const panel = authPanelRef.current
      // Clear App's pathname state as well as the browser URL. The
      // mount effect only replaceState()s the URL, so without this
      // App keeps rendering the reset-token branch and a successful
      // sign-in never leaves the login panel.
      navigateTo('/')
      if (panel) gsap.to(panel, { y: panel.offsetHeight, duration: 0.32, ease: 'power2.in', onComplete: () => setAuthPanel(null) })
      else setAuthPanel(null)
    } catch { setPasswordState('error'); setPasswordMessage(isHu ? 'Hálózati hiba, próbáld újra.' : 'Network error, please try again.') } finally { setAuthBusy(false) }
  }
  const submitAuth = async () => {
    if (!authPanel || authPanel === 'password' || authBusy) return
    setAuthBusy(true); setAuthMessage(''); setAuthNotice('')
    if (pendingGoogle && authPanel === 'register') {
      const googleResult = await completeGoogleRegister({ username: authForm.username, adultDeclared: authAdultDeclared, legalAccepted: authLegalAccepted })
      setAuthBusy(false)
      if (!googleResult.ok) setAuthMessage(googleResult.error || 'Hiba történt')
      else navigateTo('/')
      return
    }
    const result = await handleEmailAuth(authPanel === 'legacy' ? 'login' : authPanel, { ...authForm, legalAccepted: authLegalAccepted })
    setAuthBusy(false)
    if (!result.ok) {
      setAuthMessage(result.error || 'Hiba történt')
      if (result.code === 'email_not_verified') setAuthNotice('resend')
      return
    }
    if (result.emailVerificationRequired) {
      setAuthRegistered(true)
    } else {
      // Same reset-token branch guard as in submitPassword: a
      // successful sign-in must clear the token pathname state.
      navigateTo('/')
    }
  }
  const submitForgotPassword = async () => {
    if (authBusy) return
    const email = authForm.email.trim()
    if (!email) { setAuthMessage(isHu ? 'Add meg az e-mail címed, és küldjük a visszaállító linket.' : 'Enter your email address and we will send the reset link.'); return }
    setAuthBusy(true); setAuthMessage(''); setAuthNotice('')
    const result = await handleForgotPassword(email)
    setAuthBusy(false)
    if (result.ok) setAuthNotice('reset-sent')
    else setAuthMessage(result.error || (isHu ? 'Hiba történt' : 'Something went wrong'))
  }
  useEffect(() => {
    if (!pendingGoogle) return
    setAuthForm((form) => ({ ...form, email: pendingGoogle.email || form.email, password: '' }))
    setAuthPanel('register')
    setAuthMessage('')
  }, [pendingGoogle])
  useEffect(() => {
    const username = authForm.username.trim()
    if (!username) { setAuthUsernameStatus('idle'); return }
    setAuthUsernameStatus('checking')
    const timer = setTimeout(() => {
      fetch(`/api/username-available?username=${encodeURIComponent(username)}`)
        .then((response) => response.json())
        .then((data) => { setAuthUsernameError(data.error || ''); setAuthUsernameStatus(!data.valid ? 'invalid' : data.available ? 'available' : 'taken') })
        .catch(() => setAuthUsernameStatus('idle'))
    }, 400)
    return () => clearTimeout(timer)
  }, [authForm.username])
  // No email-availability check here on purpose: probing whether an
  // address already has an account would leak that to anyone typing
  // addresses into the registration form. Registration itself
  // answers with a generic error, and password reset with a
  // conditional message (see the auth* i18n strings).
  const authUsernameOk = authUsernameStatus !== 'taken' && authUsernameStatus !== 'invalid' && authUsernameStatus !== 'checking'
  const authSubmitReady = authLegalAccepted && authAdultDeclared && authUsernameOk
  const authBackdropRef = useRef<HTMLDivElement | null>(null)
  const authPanelRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!authPanel || !authPanelRef.current) return
    const ctx = gsap.context(() => {
      gsap.fromTo(authBackdropRef.current, { opacity: 0 }, { opacity: 1, duration: 0.28, ease: 'power2.out' })
      gsap.fromTo(authPanelRef.current, { yPercent: 105 }, { yPercent: 0, duration: 0.55, ease: 'power3.out' })
    })
    return () => ctx.revert()
  }, [authPanel])
  const dragRef = useRef<{ startY: number; y: number; claimed: boolean; pointerId: number; samples: { t: number; y: number }[] } | null>(null)
  const onPanelPointerDown = (event: React.PointerEvent) => {
    const panel = authPanelRef.current
    if (!panel) return
    gsap.killTweensOf(panel)
    dragRef.current = { startY: event.clientY, y: Number(gsap.getProperty(panel, 'y')) || 0, claimed: false, pointerId: event.pointerId, samples: [{ t: performance.now(), y: event.clientY }] }
  }
  const onPanelPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current
    const panel = authPanelRef.current
    if (!drag || !panel) return
    const delta = event.clientY - drag.startY
    if (!drag.claimed) {
      if (Math.abs(delta) < 10) return
      drag.claimed = true
      panel.setPointerCapture(drag.pointerId)
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }
    const y = Math.max(0, delta)
    drag.y = y
    const now = performance.now()
    drag.samples.push({ t: now, y: event.clientY })
    drag.samples = drag.samples.filter((sample) => now - sample.t <= 100)
    gsap.set(panel, { y })
  }
  const onPanelPointerUp = () => {
    const drag = dragRef.current
    const panel = authPanelRef.current
    dragRef.current = null
    if (!drag || !panel || !drag.claimed) return
    const samples = drag.samples
    const first = samples[0]
    const last = samples[samples.length - 1]
    const velocity = first && last && last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0
    const dismiss = (drag.y > 120 && velocity > -0.05) || (drag.y > 20 && velocity > 0.5)
    if (dismiss) {
      gsap.to(panel, { y: panel.offsetHeight, duration: Math.max(0.18, 0.32 - velocity * 0.12), ease: 'power2.in', onComplete: () => closeAuthPanel() })
    } else {
      gsap.to(panel, { y: 0, duration: 0.45, ease: 'power3.out' })
    }
  }
  const closePasswordPanel = () => {
    if (authBusy) return
    const panel = authPanelRef.current
    if (!panel) { setAuthPanel(null); navigateTo('/'); return }
    gsap.to(authBackdropRef.current, { opacity: 0, duration: 0.28, ease: 'power2.in' })
    gsap.to(panel, { y: panel.offsetHeight, duration: 0.32, ease: 'power2.in', onComplete: () => { setAuthPanel(null); navigateTo('/') } })
  }
  return (
      <main className="relative h-[100dvh] snap-y snap-proximity overflow-y-auto overflow-x-hidden bg-[#05070d] text-white [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="pointer-events-none absolute -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.45),transparent_65%)] blur-3xl" />
        <section className="relative mx-auto flex h-[100dvh] min-h-[100dvh] w-full max-w-md snap-start flex-col overflow-hidden px-5 pb-6 pt-5 lg:grid lg:max-w-none lg:grid-cols-[minmax(0,1fr)_440px] lg:grid-rows-[auto_auto_auto_1fr] lg:items-stretch lg:gap-x-0 lg:px-0 lg:pb-0 lg:pt-0 xl:grid-cols-[minmax(0,1fr)_560px] 2xl:grid-cols-[minmax(0,1fr)_640px]">
          <div className="relative z-10 flex items-center justify-between lg:col-start-1 lg:px-12 lg:pt-8 xl:px-16">
            <span className="text-xl font-semibold text-[#f5f5f5] lg:text-[28px] lg:font-bold">Musbook.</span>
            {import.meta.env.DEV && (
              <button
                type="button"
                onClick={async () => {
                  const r = await fetch('/api/sandbox-token', { method: 'POST' })
                  const d = await r.json()
                  if (d.token) setSandboxToken(d.token)
                }}
                className="rounded-full border border-white/20 bg-white/5 px-3.5 py-1.5 text-xs text-white/80"
              >
                {t('sandboxBtn')}
              </button>
            )}
          </div>

          <div className="relative z-10 mt-5 lg:col-start-1 lg:mt-8 lg:px-12 2xl:mt-12 xl:px-16">
            <p className="text-sm uppercase tracking-[.35em] text-blue-300">{t('community')}</p>
            <h1 className="mt-3 text-4xl font-light leading-[1.05] lg:text-[64px] lg:leading-[1.02] 2xl:text-[84px]">
              {t('title')}
              <br />
              <span className="bg-gradient-to-r from-blue-300 via-white to-fuchsia-300 bg-clip-text font-semibold text-transparent">
                {t('meet')}
              </span>
            </h1>
          </div>

          <div className="relative z-10 mt-6 flex h-[96px] items-start sm:h-[116px] lg:col-start-1 lg:mt-7 lg:max-w-[620px] 2xl:mt-10 lg:px-12 xl:px-16" aria-live="polite">
            {communityStats && (
              <div className="grid w-full grid-cols-3">
                {(
                  [
                    [communityStats.muses, t('statsMuses'), 'data:image/png;base64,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'],
                    [communityStats.posts, t('statsPosts'), 'data:image/png;base64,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'],
                    [communityStats.comments, t('statsComments'), 'data:image/png;base64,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'],
                  ] as const
                ).map(([value, label, icon]) => (
                  <div
                    key={label}
                    className="flex flex-col items-center gap-2 text-center"
                    role="img"
                    aria-label={`${label}: ${value}`}
                    title={label}
                  >
                    <span className="text-5xl font-semibold leading-none tracking-tight text-white drop-shadow-[0_0_14px_rgba(147,197,253,0.35)] sm:text-6xl lg:text-5xl 2xl:text-6xl">
                      <RollingNumber value={value} />
                    </span>
                    <span className="flex items-center justify-center gap-1.5 text-sm font-medium uppercase tracking-normal text-white/60">
                      <img src={icon} alt="" aria-hidden="true" className="h-5 w-5 object-contain" />
                      {label}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {sandboxToken && (
            <div className="fixed inset-0 z-30 grid place-items-center bg-black/60 p-6 backdrop-blur-sm">
              <div className="w-full max-w-sm rounded-3xl border border-white/15 bg-[#0b1020] p-5 shadow-[0_0_60px_rgba(168,85,247,.25)]">
                <h2 className="text-lg font-semibold">Sandbox Muse token</h2>
                <p className="mt-1 text-xs text-white/60">Helyi fejlesztői tesztekhez.</p>
                <code className="mt-4 block select-all break-all rounded-2xl bg-white/5 p-3 text-xs">
                  {sandboxToken}
                </code>
                <button
                  type="button"
                  onClick={() => void copyToClipboard(sandboxToken)}
                  className="mt-4 w-full rounded-full border border-white/20 bg-white/10 py-3 text-sm font-semibold"
                >
                  {t('copy')}
                </button>
                <button
                  type="button"
                  onClick={() => setSandboxToken('')}
                  className="mt-2 w-full rounded-full border border-white/15 py-3 text-sm"
                >
                  {t('close')}
                </button>
              </div>
            </div>
          )}

          <div className="pointer-events-none relative z-0 min-h-0 flex-1 lg:col-start-1 lg:h-full lg:min-h-[300px] lg:px-12 xl:px-16" aria-hidden="true">
            <div className="absolute inset-x-4 top-1/2 h-56 -translate-y-1/2 rounded-full bg-gradient-to-r from-blue-400/25 via-white/20 to-fuchsia-400/25 blur-3xl" />
            <img
              src="/muses.png"
              alt=""
              className="absolute left-1/2 top-1/2 aspect-square w-[106%] max-w-[486px] -translate-x-1/2 -translate-y-1/2 object-contain drop-shadow-[0_0_45px_rgba(168,85,247,.55)] lg:max-w-[560px] 2xl:max-w-[700px]"
            />
          </div>

          <div className="relative z-10 mt-3 space-y-2.5 lg:col-start-2 lg:row-span-4 lg:row-start-1 lg:mt-0 lg:flex lg:h-full lg:w-full lg:max-w-none lg:flex-col lg:justify-center lg:border-l lg:border-white/10 lg:bg-[#080b14] lg:px-10 xl:px-14">
            <div className="hidden pb-7 lg:block">
              <p className="text-[34px] font-bold leading-tight tracking-tight text-white">{t('loginTitle')}</p>
              <p className="mt-3 max-w-[420px] text-[15px] leading-relaxed text-white/55">{t('loginHint')}</p>
            </div>
            {authError && (
              <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
                {authError}
              </div>
            )}

            <button
              type="button"
              disabled={authBusy}
              onClick={() => handleGoogleClick('login')}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-[#141a2a]/90 py-3.5 font-semibold text-white backdrop-blur transition hover:bg-[#1a2238]/95 disabled:opacity-40 lg:hidden"
            >
              <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.2-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.2-2.6-.4-3.9z"/></svg>
              {isHu ? 'Bejelentkezés a Musbookra' : 'Sign in to Musbook'}
            </button>
            <p className="text-center text-sm text-white/60 lg:hidden">
              {isHu ? 'Nincs fiókod?' : 'No account yet?'}{' '}
              <button type="button" onClick={() => switchAuthPanel('register')} className="ml-1.5 font-semibold text-white underline decoration-white/35 underline-offset-4">
                {isHu ? 'Regisztrálj' : 'Register'}
              </button>
            </p>
            <button
              type="button"
              onClick={() => handleGoogleClick()}
              className="hidden w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-[#141a2a]/90 py-3.5 font-semibold text-white backdrop-blur transition hover:bg-[#1a2238]/95 lg:flex lg:h-[54px] lg:border-white lg:bg-white lg:text-[16px] lg:text-black lg:hover:bg-white/90"
            >
              <svg width="20" height="20" viewBox="0 0 48 48">
                <path
                  fill="#FFC107"
                  d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.2-2.6-.4-3.9z"
                />
                <path
                  fill="#FF3D00"
                  d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
                />
                <path
                  fill="#4CAF50"
                  d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
                />
                <path
                  fill="#1976D2"
                  d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.2-2.6-.4-3.9z"
                />
              </svg>
              {t('google')}
            </button>

            <p className="text-center text-xs text-white/45 lg:text-left">
              {isHu ? 'Régi jelszavas fiókod van?' : 'Have an older password account?'}{' '}
              <button type="button" onClick={() => switchAuthPanel('legacy')} className="font-medium text-white/70 underline decoration-white/25 underline-offset-4 hover:text-white">
                {isHu ? 'Bejelentkezés jelszóval' : 'Sign in with password'}
              </button>
            </p>
            <p className="px-2 text-center text-[11px] leading-snug text-white/55 lg:px-0 lg:pt-3 lg:text-left lg:text-xs lg:leading-relaxed">
              {t('legalAcceptanceBefore')}{' '}
              <a
                href="/terms"
                onClick={(event) => {
                  event.preventDefault()
                  navigateTo('/terms')
                }}
                className="font-medium text-white/80 underline decoration-white/35 underline-offset-2 hover:text-white"
              >
                {t('legalTermsShort')}
              </a>{' '}
              {t('legalAcceptanceBetween')}{' '}
              <a
                href="/privacy"
                onClick={(event) => {
                  event.preventDefault()
                  navigateTo('/privacy')
                }}
                className="font-medium text-white/80 underline decoration-white/35 underline-offset-2 hover:text-white"
              >
                {t('legalPrivacyShort')}
              </a>
              {t('legalAcceptanceAfter')}
            </p>

            <footer className="text-center text-[10px] leading-none text-white/40 lg:pt-8 lg:text-left lg:text-xs">
              Musbook © 2026 · {t('legalRightsReserved')}
            </footer>

            {import.meta.env.DEV && (
              <button
                type="button"
                onClick={() => void handleDevOwnerLogin()}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-blue-400/25 bg-blue-500/10 py-3 text-xs font-medium text-blue-200 transition hover:bg-blue-500/20"
              >
                Fejlesztői Gazda belépés (helyi DEV teszt)
              </button>
            )}
          </div>
          {authPanel && (
            <div ref={authBackdropRef} className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 backdrop-blur-sm" onClick={() => { if (authPanel !== 'password') closeAuthPanel() }}>
              <section ref={authPanelRef} className={`${authPanel === 'password' ? 'h-auto max-h-[100dvh]' : 'h-[100dvh]'} w-full overflow-y-auto rounded-t-[28px] lg:max-w-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden bg-[#0b1020] will-change-transform px-5 [@media(max-height:700px)]:px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 ${authPanel === 'password' ? '' : 'touch-none'}`} onClick={(event) => event.stopPropagation()} onPointerDown={authPanel === 'password' ? undefined : onPanelPointerDown} onPointerMove={authPanel === 'password' ? undefined : onPanelPointerMove} onPointerUp={authPanel === 'password' ? undefined : onPanelPointerUp} onPointerCancel={authPanel === 'password' ? undefined : onPanelPointerUp}>
                <div className="sticky top-0 z-10 -mx-5 bg-[#0b1020] px-5 pb-3 pt-3">
                  {authPanel !== 'password' && <div className="mx-auto mb-3 h-1 w-12 rounded-full bg-white/20" />}
                  <div className="flex items-start justify-between gap-4">
                    <h2 className="text-2xl font-semibold">{authPanel === 'password' ? (isHu ? 'Jelszó beállítása' : 'Set password') : authPanel === 'legacy' ? (isHu ? 'Bejelentkezés jelszóval' : 'Sign in with password') : (isHu ? 'Regisztráció' : 'Registration')}</h2>
                    {authPanel === 'password' && (
                      <button type="button" disabled={authBusy} onClick={closePasswordPanel} aria-label={isHu ? 'Jelszópanel bezárása' : 'Close password panel'} title={isHu ? 'Bezárás' : 'Close'} className="-mr-1 -mt-1 grid h-10 w-10 shrink-0 place-items-center rounded-full text-white/70 transition hover:bg-white/10 hover:text-white disabled:opacity-40">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
                      </button>
                    )}
                  </div>
                </div>
                {authPanel === 'password' ? (
                  <div className="animate-[blurFadeIn_.45s_ease-out] px-1 pt-2">
                    {passwordState === 'done' ? (<>
                      <p className="text-emerald-300">{isHu ? 'Kész, az új jelszavaddal be tudsz jelentkezni.' : 'Done, you can now sign in with your new password.'}</p>
                      <button type="button" onClick={() => switchAuthPanel('legacy')} className="mt-6 w-full rounded-full bg-violet-600 py-2.5 font-semibold text-white">{isHu ? 'Bejelentkezés jelszóval' : 'Sign in with password'}</button>
                    </>) : (<>
                      <label className="relative block pt-2">
                        <input className="peer w-full rounded-none border-0 border-b border-white/15 bg-transparent px-1 py-2 text-white outline-none focus:border-violet-400" id="auth-new-password" name="password" type="password" maxLength={24} autoComplete="new-password" placeholder=" " value={newPassword} onFocus={() => setNewPasswordFocused(true)} onBlur={() => setNewPasswordFocused(false)} onChange={(event) => setNewPassword(event.target.value)} />
                        <span className="pointer-events-none absolute left-1 top-4 text-base text-white/35 transition-all duration-200 peer-focus:top-0 peer-focus:text-xs peer-focus:text-violet-300 peer-[:not(:placeholder-shown)]:top-0 peer-[:not(:placeholder-shown)]:text-xs">{isHu ? 'Új jelszó' : 'New password'}</span>
                      </label>
                      <PasswordStrengthMeter password={newPassword} strength={newPasswordStrength} valid={newPasswordValid} visible={newPasswordFocused || newPassword.length > 0} isHu={isHu} />
                      {passwordState === 'error' && <p className="px-1 pt-2 text-sm text-red-300">{passwordMessage}</p>}
                      <button type="button" disabled={!newPasswordValid || authBusy} onClick={submitPassword} className="mt-4 w-full rounded-full bg-violet-600 py-2.5 font-semibold text-white transition disabled:opacity-40">{authBusy ? (isHu ? 'Egy pillanat…' : 'One moment…') : (isHu ? 'Mentés és bejelentkezés' : 'Save and sign in')}</button>
                    </>)}
                  </div>
                ) : authPanel === 'legacy' ? (
                  <div className="animate-[blurFadeIn_.45s_ease-out] px-1 pt-2">
                    <p className="text-sm leading-relaxed text-white/70">{isHu ? 'Ez csak a korábban létrehozott jelszavas fiókokhoz kell. Új fiók Google-fiókkal, két pipával hozható létre.' : 'This is only for password accounts created earlier. New accounts use a Google account and two ticks.'}</p>
                    <label className="relative block pt-4">
                      <input className="peer w-full rounded-none border-0 border-b border-white/15 bg-transparent px-1 py-2 text-white outline-none focus:border-violet-400" id="auth-legacy-email" name="email" type="email" autoComplete="email" spellCheck={false} placeholder=" " value={authForm.email} onChange={(event) => setAuthForm({ ...authForm, email: event.target.value })} />
                      <span className="pointer-events-none absolute left-1 top-6 text-base text-white/35 transition-all duration-200 peer-focus:top-2 peer-focus:text-xs peer-focus:text-violet-300 peer-[:not(:placeholder-shown)]:top-2 peer-[:not(:placeholder-shown)]:text-xs">{isHu ? 'E-mail cím' : 'Email address'}</span>
                    </label>
                    <label className="relative block pt-4">
                      <input className="peer w-full rounded-none border-0 border-b border-white/15 bg-transparent px-1 py-2 text-white outline-none focus:border-violet-400" id="auth-legacy-password" name="password" type="password" autoComplete="current-password" placeholder=" " value={authForm.password} onChange={(event) => setAuthForm({ ...authForm, password: event.target.value })} onKeyDown={(event) => { if (event.key === 'Enter') void submitAuth() }} />
                      <span className="pointer-events-none absolute left-1 top-6 text-base text-white/35 transition-all duration-200 peer-focus:top-2 peer-focus:text-xs peer-focus:text-violet-300 peer-[:not(:placeholder-shown)]:top-2 peer-[:not(:placeholder-shown)]:text-xs">{isHu ? 'Jelszó' : 'Password'}</span>
                    </label>
                    {authMessage && <p className="px-1 pt-3 text-sm text-red-300">{authMessage}</p>}
                    {authNotice === 'reset-sent' && <p className="px-1 pt-3 text-sm text-emerald-300">{isHu ? 'Jelszó visszaállításához szükséges link elküldve a megadott címre. Ha pár percen belül nem érkezik meg, ellenőrizd a címet és a spam mappát is.' : 'A password reset link has been sent to the address provided. If it does not arrive within a few minutes, check the address and your spam folder.'}</p>}
                    {authNotice === 'resend' && <button type="button" onClick={async () => { await handleResendVerification(authForm.email.trim()); setAuthNotice('verify-sent') }} className="mt-3 px-1 text-sm text-white/70 underline decoration-white/30 underline-offset-4">{isHu ? 'Megerősítő levél újraküldése' : 'Resend confirmation email'}</button>}
                    {authNotice === 'verify-sent' && <p className="px-1 pt-3 text-sm text-emerald-300">{isHu ? 'Ha ehhez a címhez megerősítetlen fiók tartozik, elküldtük a megerősítő levelet.' : 'If an unconfirmed account belongs to this address, we have sent the confirmation email.'}</p>}
                    <button type="button" disabled={authBusy || !authForm.email.trim() || !authForm.password} onClick={submitAuth} className="mt-6 w-full rounded-full bg-violet-600 py-3 font-semibold text-white transition disabled:opacity-40">{authBusy ? (isHu ? 'Egy pillanat…' : 'One moment…') : (isHu ? 'Bejelentkezés' : 'Sign in')}</button>
                    <button type="button" disabled={authBusy} onClick={submitForgotPassword} className="mt-4 w-full text-center text-sm text-white/60 underline decoration-white/30 underline-offset-4 disabled:opacity-40">{isHu ? 'Elfelejtettem a jelszavam' : 'I forgot my password'}</button>
                  </div>
                ) : authRegistered ? (
                  <div className="animate-[blurFadeIn_.45s_ease-out] flex flex-col items-center px-2 pt-16 text-center">
                    <img src="/muse-icon.png" alt="" className="h-28 w-28 object-contain" />
                    <h3 className="mt-6 text-2xl font-semibold">Köszönjük a regisztrációt!</h3>
                    <p className="mt-3 max-w-sm leading-relaxed text-white/65">A regisztrációd befejezéséhez erősítsd meg a megadott e-mail címed. Elküldtük a megerősítő levelet a(z) <span className="font-medium text-white">{authForm.email.trim()}</span> címre, a levélben lévő link 24 óráig érvényes.</p>
                    <button type="button" onClick={() => { setAuthRegistered(false); setAuthPanel(null); handleGoogleClick('login') }} className="mt-8 w-full max-w-sm rounded-full bg-violet-600 py-2.5 font-semibold text-white">Bejelentkezés</button>
                    <button type="button" onClick={async () => { await handleResendVerification(authForm.email.trim()); setAuthNotice('verify-sent') }} className="mt-3 text-sm text-white/60 underline decoration-white/30 underline-offset-4">Nem kaptad meg a levelet? Küldjük újra</button>
                    {authNotice === 'verify-sent' && <p className="mt-2 text-sm text-emerald-300">{t('authVerifyConditional', { email: authForm.email.trim() })}</p>}
                  </div>
                ) : (<>
                {authError && <p className="animate-[blurFadeIn_.35s_ease-out] px-1 pt-1 text-sm text-red-300">{authError}</p>}
                {pendingGoogle && authPanel === 'register' && <p className="animate-[blurFadeIn_.35s_ease-out] px-1 pt-1 text-sm text-white/70">{isHu ? `Ezzel a Google-fiókkal még nincs Musbook fiókod: ${pendingGoogle.email}. Két pipa, és kész a fiókod.` : `There is no Musbook account for this Google account yet: ${pendingGoogle.email}. Two ticks and your account is ready.`}</p>}
                {authPanel === 'register' && !pendingGoogle && <p className="animate-[blurFadeIn_.35s_ease-out] px-1 pt-1 text-sm leading-relaxed text-white/70">{isHu ? 'Két pipa és egy koppintás Google-fiókkal. Jelszót, teljes nevet és születési dátumot nem kérünk.' : 'Two ticks and one tap with your Google account. We do not ask for a password, full name or date of birth.'}</p>}
                <div className="mt-0 space-y-1.5">
                  {authPanel === 'register' && (<label className="relative block pt-2"><input className="peer w-full rounded-none border-0 border-b text-white border-white/15 bg-transparent px-1 py-2 outline-none focus:border-violet-400" id="auth-username" spellCheck={false} name="username" value={authForm.username} onChange={(event) => setAuthForm({ ...authForm, username: event.target.value })} placeholder=" " autoComplete="username" /><span className="pointer-events-none absolute left-1 top-4 text-base text-white/35 transition-all duration-200 peer-focus:top-0 peer-focus:text-xs peer-focus:text-violet-300 peer-[:not(:placeholder-shown)]:top-0 peer-[:not(:placeholder-shown)]:text-xs">{isHu ? 'Felhasználónév (nem kötelező)' : 'Username (optional)'}</span></label>)}
                  {authPanel === 'register' && authUsernameStatus !== 'idle' && (<p className={`animate-[blurFadeIn_.35s_ease-out] px-1 pt-1.5 text-xs ${authUsernameStatus === 'available' ? 'text-emerald-300' : authUsernameStatus === 'checking' ? 'text-white/45' : 'text-red-300'}`}>{authUsernameStatus === 'checking' ? (isHu ? 'Ellenőrzés…' : 'Checking…') : authUsernameStatus === 'available' ? (isHu ? 'Szabad felhasználónév' : 'Username available') : authUsernameStatus === 'taken' ? (isHu ? 'Ez a felhasználónév már foglalt' : 'This username is already taken') : authUsernameError || (isHu ? 'Érvénytelen felhasználónév (3-24 karakter, szóköz és „muse” nélkül)' : 'Invalid username (3-24 characters, no spaces and no “muse”)')}</p>)}
                </div>
                {authPanel === 'register' && (<label className="mt-4 flex cursor-pointer items-center gap-3 px-1 text-sm leading-snug text-white/70">
                  <input id="auth-adult-declared" name="adultDeclared" type="checkbox" checked={authAdultDeclared} onChange={(event) => setAuthAdultDeclared(event.target.checked)} className="h-5 w-5 shrink-0 accent-violet-500" />
                  <span>{isHu ? 'Kijelentem, hogy a 18. életévemet betöltöttem, nagykorú vagyok.' : 'I declare that I am over 18 years old.'}</span>
                </label>)}
                {authPanel === 'register' && (<label className="mt-3 flex cursor-pointer items-center gap-3 px-1 text-sm leading-snug text-white/70">
                  <input id="auth-legal-accepted" name="legalAccepted" type="checkbox" checked={authLegalAccepted} onChange={(event) => setAuthLegalAccepted(event.target.checked)} className="h-5 w-5 shrink-0 accent-violet-500" />
                  <span>{isHu ? <>Megnyitottam, és elolvastam az <a href="/terms" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="font-medium text-white underline decoration-violet-400/70 underline-offset-4">ÁSZF</a>-t és az <a href="/privacy" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="font-medium text-white underline decoration-violet-400/70 underline-offset-4">adatkezelési tájékoztató</a>t.</> : <>I have opened and read the <a href="/terms" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="font-medium text-white underline decoration-violet-400/70 underline-offset-4">Terms</a> and the <a href="/privacy" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="font-medium text-white underline decoration-violet-400/70 underline-offset-4">privacy notice</a>.</>}</span>
                </label>)}
                {authMessage && <p className="animate-[blurFadeIn_.35s_ease-out] px-1 pt-2 text-sm text-red-300">{authMessage}</p>}
                {authNotice === 'resend' && <button type="button" onClick={async () => { await handleResendVerification(authForm.email.trim()); setAuthNotice('verify-sent') }} className="mt-1 px-1 text-sm text-white/70 underline decoration-white/30 underline-offset-4">Megerősítő levél újraküldése</button>}
                {authNotice === 'verify-sent' && <p className="animate-[blurFadeIn_.35s_ease-out] px-1 pt-2 text-sm text-emerald-300">{t('authVerifyConditional', { email: authForm.email.trim() })}</p>}
                {authNotice === 'reset-sent' && <p className="animate-[blurFadeIn_.35s_ease-out] px-1 pt-2 text-sm text-emerald-300">{t('authResetConditional', { email: authForm.email.trim() })}</p>}
                {authPanel === 'register' && !pendingGoogle && (<>
                <button type="button" disabled={!authSubmitReady || authBusy} onClick={() => handleGoogleClick('register', { username: authForm.username, adultDeclared: authAdultDeclared, legalAccepted: authLegalAccepted })} className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-white py-3 font-semibold text-black transition disabled:opacity-40"><svg width="20" height="20" viewBox="0 0 48 48">
                <path
                  fill="#FFC107"
                  d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.2-2.6-.4-3.9z"
                />
                <path
                  fill="#FF3D00"
                  d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
                />
                <path
                  fill="#4CAF50"
                  d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
                />
                <path
                  fill="#1976D2"
                  d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.2-2.6-.4-3.9z"
                />
              </svg>{isHu ? 'Folytatás Google-fiókkal' : 'Continue with Google'}</button>
                {!authSubmitReady && <p className="px-1 pt-2 text-center text-xs text-white/45">{isHu ? 'A folytatáshoz pipáld be mindkettőt.' : 'Tick both boxes to continue.'}</p>}
                </>)}
                {pendingGoogle && authPanel === 'register' && (<button type="button" disabled={!authSubmitReady || authBusy} onClick={submitAuth} className="mt-4 w-full rounded-full bg-violet-600 py-3 font-semibold text-white transition disabled:opacity-40">{authBusy ? (isHu ? 'Egy pillanat…' : 'One moment…') : (isHu ? 'Fiók létrehozása' : 'Create account')}</button>)}
                <p className="mt-4 pb-1 text-center text-sm text-white/60">
                  {isHu ? 'Már van fiókod?' : 'Already have an account?'}
                  <button type="button" onClick={() => { closeAuthPanel(); handleGoogleClick('login') }} className="ml-1.5 font-semibold text-white underline decoration-white/35 underline-offset-4">{isHu ? 'Bejelentkezés' : 'Sign in'}</button>
                </p>
                </>)}
              </section>
            </div>
          )}
          <button
            type="button"
            aria-label={t('landing.scrollHint')}
            title={t('landing.scrollHint')}
            onClick={() => document.getElementById('musbook-landing')?.scrollIntoView({ behavior: 'smooth' })}
            className="absolute bottom-2 right-3 z-10 grid h-8 w-8 place-items-center rounded-full text-white/45 transition hover:text-white lg:bottom-4 lg:right-6"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
        </section>
        <div id="musbook-landing" className="snap-start">
          <LandingSection onRegister={() => switchAuthPanel('register')} />
        </div>
      </main>
  )
}
