import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, FileText, ShieldCheck } from 'lucide-react'

interface LegalPageProps {
  kind: 'terms' | 'privacy'
  onBack: () => void
  onOpen: (kind: 'terms' | 'privacy') => void
}

// Single source of truth: the in-app legal page renders the exact
// same static HTML that /terms and /privacy serve without JavaScript
// (public/terms.html, public/privacy.html). There is no second,
// diverging i18n copy of the legal text anymore.
export default function LegalPage({ kind, onBack, onOpen }: LegalPageProps) {
  const { t, i18n } = useTranslation()
  const isTerms = kind === 'terms'
  const otherKind = isTerms ? 'privacy' : 'terms'
  const lang = i18n.language?.startsWith('en') ? 'en' : 'hu'
  const [loaded, setLoaded] = useState<{ key: string; html: string | null } | null>(null)
  const loadKey = `${kind}:${lang}`
  const html = loaded?.key === loadKey ? loaded.html : null
  const failed = loaded?.key === loadKey && loaded.html === null

  useEffect(() => {
    let cancelled = false
    fetch(`/${kind}.html`, { headers: { Accept: 'text/html' } })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => {
        if (cancelled) return
        const doc = new DOMParser().parseFromString(text, 'text/html')
        const section = doc.querySelector(`section#${lang}`) || doc.querySelector('section#hu')
        if (!section) throw new Error('legal section missing')
        section.querySelector('h1')?.remove()
        setLoaded({ key: loadKey, html: section.innerHTML })
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key: loadKey, html: null })
      })
    return () => {
      cancelled = true
    }
  }, [kind, lang, loadKey])

  return (
    <main className="relative min-h-[100dvh] overflow-x-clip bg-[#05070d] text-white">
      <div className="pointer-events-none fixed -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.4),transparent_65%)] blur-3xl" />
      <div className="pointer-events-none fixed bottom-0 right-0 h-80 w-80 rounded-full bg-[radial-gradient(circle_at_center,rgba(217,70,239,.3),transparent_65%)] blur-3xl" />
      <section className="relative mx-auto w-full max-w-2xl px-4 pb-10 pt-5 sm:px-6 lg:max-w-4xl lg:px-10 lg:pb-16 lg:pt-10">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xl font-semibold text-[#f5f5f5]">Musbook.</span>
          <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-white/85 backdrop-blur-xl transition hover:bg-white/10 hover:text-white">
            <ArrowLeft size={14} />
            {t('legalBack')}
          </button>
        </div>
        <article className="mt-5 rounded-[2rem] border border-white/15 bg-white/5 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl sm:p-7">
          <div className="flex items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-blue-400/25 bg-blue-500/15 text-blue-200">
              {isTerms ? <FileText size={20} /> : <ShieldCheck size={20} />}
            </span>
            <h1 className="min-w-0 text-2xl font-semibold leading-tight">{t(isTerms ? 'legalTermsTitle' : 'legalPrivacyTitle')}</h1>
          </div>
          {html ? (
            <div className="mt-4 text-sm leading-relaxed text-white/80 [&_a]:text-blue-300 [&_a]:underline [&_h2]:mb-2 [&_h2]:mt-6 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-white [&_li]:mb-1.5 [&_p]:mb-3 [&_strong]:text-white [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5" dangerouslySetInnerHTML={{ __html: html }} />
          ) : failed ? (
            <p className="mt-6 text-sm leading-relaxed text-white/80">
              <a className="text-blue-300 underline" href={`/${kind}`}>{t(isTerms ? 'legalTermsTitle' : 'legalPrivacyTitle')}</a>
            </p>
          ) : (
            <p className="mt-6 text-sm text-white/60">…</p>
          )}
          <div className="mt-8 space-y-3 border-t border-white/10 pt-5">
            <a href="/report-illegal-content" className="flex w-full items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 py-3 text-xs font-semibold text-white/85 transition hover:bg-white/10 hover:text-white">{t('reportContentTitle')}</a>
            <button type="button" onClick={() => onOpen(otherKind)} className="flex w-full items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 py-3 text-xs font-semibold text-white/85 transition hover:bg-white/10 hover:text-white">
              {otherKind === 'terms' ? <FileText size={14} /> : <ShieldCheck size={14} />}
              {t(otherKind === 'terms' ? 'legalTermsTitle' : 'legalPrivacyTitle')}
            </button>
          </div>
        </article>
        <footer className="px-2 pb-2 pt-6 text-center text-[11px] leading-relaxed text-white/45">
          Musbook © 2026 · {t('legalRightsReserved')} · <a className="underline" href="mailto:musbook.hungary@gmail.com">musbook.hungary@gmail.com</a>
        </footer>
      </section>
    </main>
  )
}
