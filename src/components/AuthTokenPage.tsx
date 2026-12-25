import { useEffect, useRef, useState } from 'react'

export default function AuthTokenPage({
  kind,
  token,
  onLoginResult,
  onGoHome,
}: {
  kind: 'verify' | 'reset'
  token: string
  onLoginResult: (data: any) => void
  onGoHome: () => void
}) {
  const [state, setState] = useState<'working' | 'done' | 'error'>('working')
  const [message, setMessage] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const startedRef = useRef(false)

  useEffect(() => {
    // Remove the one-time token from the address bar/history at once.
    try { window.history.replaceState(null, '', kind === 'verify' ? '/verify-email' : '/reset-password') } catch { /* ignore */ }
    if (kind !== 'verify' || startedRef.current) return
    startedRef.current = true
    void (async () => {
      try {
        const res = await fetch('/api/owner/verify-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          setState('error')
          setMessage(data.error || 'A megerősítés nem sikerült.')
          return
        }
        setState('done')
        if (data.ownerToken) onLoginResult(data)
      } catch {
        setState('error')
        setMessage('Hálózati hiba, próbáld újra.')
      }
    })()
  }, [kind, token, onLoginResult])

  const strength = [
    password.length >= 6,
    /[a-záéíóöőúüű]/.test(password),
    /[A-ZÁÉÍÓÖŐÚÜŰ]/.test(password),
    /\d/.test(password),
    /[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű0-9]/.test(password),
  ].filter(Boolean).length
  const passwordValid = password.length <= 24 && strength >= 4

  const submitReset = async () => {
    if (!passwordValid || busy) return
    setBusy(true)
    try {
      const res = await fetch('/api/owner/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setState('error')
        setMessage(data.error || 'A visszaállítás nem sikerült.')
        return
      }
      setState('done')
    } catch {
      setState('error')
      setMessage('Hálózati hiba, próbáld újra.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-[100dvh] place-items-center bg-[#05070d] px-5 text-white">
      <section className="w-full max-w-md">
        <p className="text-xl font-semibold">Musbook.</p>
        <h1 className="mt-6 text-2xl font-semibold">
          {kind === 'verify' ? 'E-mail cím megerősítése' : 'Új jelszó beállítása'}
        </h1>
        {kind === 'verify' && state === 'working' && (
          <p className="mt-3 text-white/60">Egy pillanat, megerősítjük a címed…</p>
        )}
        {kind === 'verify' && state === 'done' && (
          <p className="mt-3 text-emerald-300">Kész, a fiókod aktív.</p>
        )}
        {kind === 'reset' && state !== 'done' && (
          <div className="mt-5">
            <label className="relative block pt-2">
              <input
                className="peer w-full rounded-none border-0 border-b border-white/15 bg-transparent px-1 py-2 text-white outline-none focus:border-violet-400"
                id="auth-new-password"
                name="password"
                type="password"
                maxLength={24}
                autoComplete="new-password"
                placeholder=" "
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <span className="pointer-events-none absolute left-1 top-4 text-base text-white/35 transition-all duration-200 peer-focus:top-0 peer-focus:text-xs peer-focus:text-violet-300 peer-[:not(:placeholder-shown)]:top-0 peer-[:not(:placeholder-shown)]:text-xs">
                Új jelszó
              </span>
            </label>
            <p className="px-1 pt-2 text-xs text-white/45">
              6–24 karakter, legalább négy teljesüljön: hossz, kisbetű, nagybetű, szám, jel.
            </p>
            <button
              type="button"
              disabled={!passwordValid || busy}
              onClick={submitReset}
              className="mt-4 w-full rounded-full bg-violet-600 py-2.5 font-semibold text-white transition disabled:opacity-40"
            >
              {busy ? 'Egy pillanat…' : 'Jelszó beállítása'}
            </button>
          </div>
        )}
        {kind === 'reset' && state === 'done' && (
          <p className="mt-3 text-emerald-300">Kész, az új jelszavaddal be tudsz jelentkezni.</p>
        )}
        {state === 'error' && <p className="mt-3 text-red-300">{message}</p>}
        <button
          type="button"
          onClick={onGoHome}
          className="mt-6 w-full rounded-full border border-white/15 bg-white/5 py-2.5 font-semibold"
        >
          Musbook megnyitása
        </button>
      </section>
    </main>
  )
}
