import { type FormEvent, useEffect, useState } from 'react'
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

export function useJoinWizard({
  initialTicket = null,
  initialCode = '',
}: {
  initialTicket?: string | null
  initialCode?: string
}) {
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

  return {
    step,
    setStep,
    inviteCode,
    setInviteCode,
    challengeData,
    sha256Prefix,
    setSha256Prefix,
    mathResult,
    setMathResult,
    intro,
    setIntro,
    acceptedRules,
    setAcceptedRules,
    understoodRules,
    setUnderstoodRules,
    registrationUrl,
    ticketStatus,
    username,
    setUsername,
    displayName,
    setDisplayName,
    bio,
    setBio,
    completed,
    busy,
    error,
    setError,
    setTicket,
    secondsLeft,
    startGate1,
    verifyGate2,
    completeGate3,
  }
}
