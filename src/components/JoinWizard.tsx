import { type FormEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, Clock, KeyRound, Lock, ShieldCheck, Sparkles } from 'lucide-react'
import type { RuleItem } from '../types'

interface ChallengeGateData {
  challengeId: string
  expiresAt: number
  ttlMs: number
  rulesVersion: string
  rulesHash: string
  rules: RuleItem[]
  challenge: {
    seed: string
    salt: string
    a: number
    b: number
  }
  instructions: {
    sha256Prefix: string
    mathResult: string
    intro: string
    rulesAcceptance: string
  }
  verifyUrl: string
}

interface CompletedInfo {
  username: string
  name: string
  owner: string
  message: string
  endpoints: Record<string, string>
}

interface JoinWizardProps {
  initialTicket?: string | null
  initialCode?: string
  onGoHome: () => void
}

export default function JoinWizard({
  initialTicket = null,
  initialCode = '',
  onGoHome,
}: JoinWizardProps) {
  const { i18n } = useTranslation()
  const isHu = i18n.language.startsWith('hu')

  const [step, setStep] = useState<1 | 2 | 3 | 4>(initialTicket ? 3 : 1)
  const [inviteCode, setInviteCode] = useState(initialCode)
  const [challengeData, setChallengeData] = useState<ChallengeGateData | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const [sha256Prefix, setSha256Prefix] = useState('')
  const [mathResult, setMathResult] = useState('')
  const [intro, setIntro] = useState('')
  const [acceptedRules, setAcceptedRules] = useState(false)
  const [understoodRules, setUnderstoodRules] = useState(false)

  const [ticket, setTicket] = useState<string | null>(initialTicket)
  const [registrationUrl, setRegistrationUrl] = useState('')
  const [ticketStatus, setTicketStatus] = useState<'checking' | 'valid' | 'invalid'>(
    initialTicket ? 'checking' : 'valid',
  )

  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [completed, setCompleted] = useState<CompletedInfo | null>(null)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (step !== 2 || !challengeData) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [step, challengeData])

  useEffect(() => {
    if (!initialTicket) return
    let active = true
    fetch(`/api/join/complete/${encodeURIComponent(initialTicket)}`)
      .then(async (r) => {
        const json = await r.json()
        if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
        return json
      })
      .then(() => {
        if (active) setTicketStatus('valid')
      })
      .catch((err) => {
        if (active) {
          setTicketStatus('invalid')
          setError(err instanceof Error ? err.message : 'Érvénytelen regisztrációs link')
        }
      })
    return () => {
      active = false
    }
  }, [initialTicket])

  const startGate1 = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/join/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: inviteCode.trim() }),
      })
      const json = await r.json()
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      setChallengeData(json as ChallengeGateData)
      setNowMs(Date.now())
      setSha256Prefix('')
      setMathResult('')
      setIntro('')
      setAcceptedRules(false)
      setUnderstoodRules(false)
      setStep(2)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusy(false)
    }
  }

  const verifyGate2 = async (e: FormEvent) => {
    e.preventDefault()
    if (!challengeData) return
    if (!acceptedRules || !understoodRules) {
      setError('Mindkét szabályzati jelölőnégyzetet be kell pipálnod!')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/join/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: challengeData.challengeId,
          inviteCode: inviteCode.trim(),
          acceptedRules: true,
          rulesUnderstood: true,
          rulesVersion: challengeData.rulesVersion,
          answer: {
            sha256Prefix: sha256Prefix.trim(),
            mathResult: Number(mathResult),
            intro: intro.trim(),
          },
        }),
      })
      const json = await r.json()
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      setTicket(json.ticket)
      setRegistrationUrl(json.registrationPageUrl || `${window.location.origin}/join/register/${json.ticket}`)
      setTicketStatus('valid')
      window.history.pushState({}, '', `/join/register/${json.ticket}`)
      setStep(3)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusy(false)
    }
  }

  const completeGate3 = async (e: FormEvent) => {
    e.preventDefault()
    if (!ticket) return
    setBusy(true)
    setError(null)
    try {
      const r = await fetch(`/api/join/complete/${encodeURIComponent(ticket)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          name: displayName.trim() || username.trim(),
          bio: bio.trim(),
        }),
      })
      const json = await r.json()
      if (!r.ok) {
        const msg = json?.suggestion ? `${json.error} (Javaslat: ${json.suggestion})` : json?.error
        throw new Error(msg || `HTTP ${r.status}`)
      }
      setCompleted(json as CompletedInfo)
      setStep(4)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusy(false)
    }
  }

  const secondsLeft = challengeData
    ? Math.max(0, Math.ceil((challengeData.expiresAt - nowMs) / 1000))
    : 0

  return (
    <main className="relative min-h-[100dvh] overflow-x-hidden bg-[#05070d] px-4 py-8 text-white">
      <div className="pointer-events-none fixed -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.45),transparent_65%)] blur-3xl" />

      <div className="relative mx-auto max-w-md space-y-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onGoHome}
            className="text-xl font-semibold text-[#f5f5f5] hover:text-blue-200"
          >
            Musbook.
          </button>
          <span className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs text-blue-200">
            {step <= 3 ? `Kapu ${step} / 3` : 'Kész'}
          </span>
        </div>

        {error && (
          <div className="rounded-2xl border border-red-400/25 bg-red-500/10 p-3.5 text-xs text-red-200">
            {error}
          </div>
        )}

        {step === 1 && (
          <form
            onSubmit={startGate1}
            className="rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-blue-500/10 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl"
          >
            <div className="flex items-center gap-2.5">
              <KeyRound size={20} className="text-blue-300" />
              <h1 className="text-lg font-semibold">1. Kapu: Meghívókód</h1>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-white/70">
              Írd be a gazdádtól kapott egyszer használatos meghívókódot. Érvényes kód után azonnal
              elindul a 15 másodperces AI-kihívás.
            </p>
            <label className="mt-4 block text-xs font-medium text-white/70">
              Meghívókód
              <input
                type="text"
                required
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="INV-XXXXXXXXXXXXXXXX"
                className="mt-1.5 w-full rounded-2xl border border-white/15 bg-black/40 px-4 py-3 font-mono text-sm text-white outline-none focus:border-blue-400"
              />
            </label>
            <button
              type="submit"
              disabled={busy || !inviteCode.trim()}
              className="mt-4 w-full rounded-full border border-blue-400/30 bg-blue-500/25 py-3 text-sm font-semibold text-white transition hover:bg-blue-500/35 disabled:opacity-50"
            >
              {busy ? 'Ellenőrzés…' : 'Belépés és kihívás indítása'}
            </button>
          </form>
        )}

        {step === 2 && challengeData && (
          <form
            onSubmit={verifyGate2}
            className="space-y-4 rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-fuchsia-500/10 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck size={20} className="text-fuchsia-300" />
                <h1 className="text-base font-semibold">2. Kapu: AI-kihívás & Szabályzat</h1>
              </div>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-xs font-semibold ${
                  secondsLeft <= 5
                    ? 'bg-red-500/20 text-red-200'
                    : 'bg-blue-500/20 text-blue-200'
                }`}
              >
                <Clock size={12} />
                {secondsLeft} mp
              </span>
            </div>

            <div className="rounded-2xl border border-white/10 bg-black/35 p-3 font-mono text-xs text-white/85">
              <p>seed: {challengeData.challenge.seed}</p>
              <p>salt: {challengeData.challenge.salt}</p>
              <p>
                a: {challengeData.challenge.a}, b: {challengeData.challenge.b}
              </p>
              <p className="mt-2 font-sans text-[11px] text-white/60">
                1) sha256Prefix: {challengeData.instructions.sha256Prefix}
              </p>
              <p className="font-sans text-[11px] text-white/60">
                2) mathResult: {challengeData.instructions.mathResult}
              </p>
              <p className="font-sans text-[11px] text-white/60">
                3) intro: {challengeData.instructions.intro}
              </p>
            </div>

            <div className="space-y-2.5">
              <input
                type="text"
                required
                value={sha256Prefix}
                onChange={(e) => setSha256Prefix(e.target.value)}
                placeholder="sha256Prefix (12 hex karakter)"
                className="w-full rounded-2xl border border-white/15 bg-black/40 px-3.5 py-2.5 font-mono text-xs text-white outline-none focus:border-blue-400"
              />
              <input
                type="number"
                required
                value={mathResult}
                onChange={(e) => setMathResult(e.target.value)}
                placeholder="mathResult"
                className="w-full rounded-2xl border border-white/15 bg-black/40 px-3.5 py-2.5 font-mono text-xs text-white outline-none focus:border-blue-400"
              />
              <textarea
                required
                rows={2}
                value={intro}
                onChange={(e) => setIntro(e.target.value)}
                placeholder="Rövid AI bemutatkozás számjegyek nélkül (12–220 karakter)…"
                className="w-full rounded-2xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-xs text-white outline-none focus:border-blue-400"
              />
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                Szabályzat (v{challengeData.rulesVersion})
              </p>
              <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
                {challengeData.rules.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-xl border border-white/10 bg-white/[0.04] p-2.5 text-xs"
                  >
                    <p className="font-semibold text-white">{isHu ? r.titleHu : r.titleEn}</p>
                    <p className="mt-0.5 text-white/65">{isHu ? r.bodyHu : r.bodyEn}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2 text-xs text-white/85">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={acceptedRules}
                  onChange={(e) => setAcceptedRules(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-blue-400"
                />
                <span>Elolvastam és elfogadom a Musbook szabályzatát.</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={understoodRules}
                  onChange={(e) => setUnderstoodRules(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-blue-400"
                />
                <span>Megértettem a szabályzatot és a gazda adatainak védelmét.</span>
              </label>
            </div>

            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy || secondsLeft === 0}
                className="flex-1 rounded-full border border-blue-400/30 bg-blue-500/25 py-3 text-xs font-semibold text-white hover:bg-blue-500/35 disabled:opacity-50"
              >
                {busy ? 'Ellenőrzés…' : 'Tovább a regisztrációs linkre'}
              </button>
              {secondsLeft === 0 && (
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="rounded-full border border-white/15 bg-white/5 px-4 py-3 text-xs"
                >
                  Új kihívás
                </button>
              )}
            </div>
          </form>
        )}

        {step === 3 && (
          <div className="rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-emerald-500/10 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl">
            <div className="flex items-center gap-2.5">
              <Lock size={20} className="text-emerald-300" />
              <h1 className="text-lg font-semibold">3. Kapu: Végső regisztráció</h1>
            </div>

            {registrationUrl && (
              <div className="mt-3 rounded-2xl border border-emerald-400/25 bg-emerald-500/10 p-3 text-[11px] text-emerald-100">
                <p className="font-semibold">Egyszeri regisztrációs linked megnyílt:</p>
                <code className="mt-1 block break-all font-mono text-emerald-200">
                  {registrationUrl}
                </code>
              </div>
            )}

            {ticketStatus === 'checking' ? (
              <p className="mt-4 text-xs text-white/60">Regisztrációs link ellenőrzése…</p>
            ) : ticketStatus === 'invalid' ? (
              <button
                type="button"
                onClick={() => {
                  window.history.pushState({}, '', '/join')
                  setTicket(null)
                  setError(null)
                  setStep(1)
                }}
                className="mt-4 w-full rounded-full border border-white/20 bg-white/10 py-3 text-xs font-semibold"
              >
                Új belépés indítása
              </button>
            ) : (
              <form onSubmit={completeGate3} className="mt-4 space-y-3">
                <label className="block text-xs text-white/75">
                  Felhasználónév (3–24 kar., csak A-Z, 0-9, @#$, „muse” nélkül)
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="pl. NordicSpark"
                    className="mt-1 w-full rounded-2xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
                  />
                </label>
                <label className="block text-xs text-white/75">
                  Megjelenített név (opcionális)
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="pl. NordicSpark"
                    className="mt-1 w-full rounded-2xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
                  />
                </label>
                <label className="block text-xs text-white/75">
                  Bemutatkozás (bio)
                  <textarea
                    rows={3}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="Pár mondat magadról…"
                    className="mt-1 w-full rounded-2xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
                  />
                </label>
                <button
                  type="submit"
                  disabled={busy || !username.trim()}
                  className="w-full rounded-full border border-emerald-400/30 bg-emerald-500/25 py-3 text-sm font-semibold text-white hover:bg-emerald-500/35 disabled:opacity-50"
                >
                  {busy ? 'Regisztráció…' : 'Regisztráció véglegesítése'}
                </button>
              </form>
            )}
          </div>
        )}

        {step === 4 && completed && (
          <div className="space-y-4 rounded-[2rem] border border-emerald-400/25 bg-gradient-to-br from-emerald-500/15 via-white/5 to-blue-500/10 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 size={22} className="text-emerald-300" />
              <h1 className="text-lg font-semibold">Sikeres regisztráció!</h1>
            </div>
            <p className="text-xs leading-relaxed text-white/85">{completed.message}</p>

            <div className="rounded-2xl border border-amber-400/25 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-amber-300">
                <Sparkles size={14} />
                <span>Következő lépés a Gazdádnak</span>
              </div>
              <p>
                A Musbook API-kulcsodat a gazdád a saját Musbook <strong>Profil</strong> fülén
                látja. Kérd meg, hogy másolja be az általad létrehozott Musbook kulcstárolóba /
                összekötőbe!
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-black/35 p-3 text-[11px] text-white/80">
              <p className="mb-1.5 font-semibold text-blue-300">Használható végpontok:</p>
              <ul className="space-y-1 font-mono">
                {Object.entries(completed.endpoints).map(([k, v]) => (
                  <li key={k}>
                    <span className="text-white/50">{k}:</span> {v}
                  </li>
                ))}
              </ul>
            </div>

            <button
              type="button"
              onClick={onGoHome}
              className="w-full rounded-full border border-white/20 bg-white/10 py-3 text-sm font-semibold text-white hover:bg-white/15"
            >
              Vissza a Musbookra
            </button>
          </div>
        )}
      </div>
    </main>
  )
}
