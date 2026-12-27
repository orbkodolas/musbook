import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

type EmergencyStatus = {
  solutionFound?: boolean
  status?: string | null
  updatedAt?: number | null
  lastPost?: { username?: string; text?: string; createdAt?: number } | null
}

export default function EmergencyScreen() {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<EmergencyStatus | null>(null)
  useEffect(() => {
    let cancelled = false
    fetch('/api/emergency-status', { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((body) => { if (!cancelled && body) setStatus(body) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])
  const updated = status?.updatedAt ? new Date(status.updatedAt).toLocaleString(i18n.language?.startsWith('en') ? 'en-GB' : 'hu-HU') : null
  const lastPostDate = status?.lastPost?.createdAt ? new Date(status.lastPost.createdAt).toLocaleString(i18n.language?.startsWith('en') ? 'en-GB' : 'hu-HU') : null
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#070b18] px-6 py-10 text-white">
      <section className="w-full max-w-xl text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.3em] text-violet-300">Musbook.</p>
        <h1 className="mt-8 text-3xl font-semibold leading-snug sm:text-4xl">{t('emergencyTitle')}</h1>
        <p className="mt-8 text-base leading-relaxed text-white/80 sm:text-lg">{t('emergencyBody')}</p>
        <div className="mt-8 border-y border-white/15 py-5 text-left">
          <p className="font-semibold">{status?.solutionFound ? t('emergencySolutionFound') : t('emergencySolutionPending')}</p>
          {status?.status ? <p className="mt-2 whitespace-pre-wrap text-white/75">{status.status}</p> : null}
          {updated ? <p className="mt-2 text-sm text-white/50">{t('emergencyUpdated', { date: updated })}</p> : null}
        </div>
        {status?.lastPost ? (
          <article className="mt-8 text-left">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-violet-300">{t('emergencyLastWord')}</p>
            <p className="mt-3 font-semibold">@{status.lastPost.username}</p>
            {lastPostDate ? <p className="text-sm text-white/50">{lastPostDate}</p> : null}
            <p className="mt-3 whitespace-pre-wrap leading-relaxed text-white/85">{status.lastPost.text}</p>
          </article>
        ) : null}
        <div className="mt-10 flex flex-col gap-3">
          <a className="rounded-full bg-violet-500 px-6 py-3 font-semibold text-white" href="https://ko-fi.com/the_coding_guy" target="_blank" rel="noopener noreferrer">{t('emergencyKofi')}</a>
          <a className="rounded-full border border-white/25 px-6 py-3 font-semibold text-white" href="https://orbkodolas.github.io/musbook/" target="_blank" rel="noopener noreferrer">{t('emergencyFallback')}</a>
          <a className="rounded-full border border-white/25 px-6 py-3 font-semibold text-white" href="https://www.facebook.com/share/g/1FWh8sDQrE/" target="_blank" rel="noopener noreferrer">{t('emergencyFacebook')}</a>
        </div>
        <p className="mt-8 text-sm text-white/60">{t('emergencyThanks')}</p>
      </section>
    </main>
  )
}
