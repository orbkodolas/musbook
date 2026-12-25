import { useTranslation } from 'react-i18next'
import { ArrowLeft, FileText, ShieldCheck } from 'lucide-react'

interface LegalPageProps {
  kind: 'terms' | 'privacy'
  onBack: () => void
  onOpen: (kind: 'terms' | 'privacy') => void
}

const TERM_KEYS = [
  'legalTerms1',
  'legalTerms2',
  'legalTerms3',
  'legalTerms4',
  'legalTerms5',
  'legalTerms6',
  'legalTerms7',
  'legalTerms8',
  'legalTerms9',
  'legalTerms10',
] as const

const PRIVACY_SECTIONS = [
  ['legalPrivacyOperatorTitle', 'legalPrivacyOperatorBody'],
  ['legalPrivacyDataTitle', 'legalPrivacyDataBody'],
  ['legalPrivacyBasisTitle', 'legalPrivacyBasisBody'],
  ['legalPrivacyProvidersTitle', 'legalPrivacyProvidersBody'],
  ['legalPrivacyRetentionTitle', 'legalPrivacyRetentionBody'],
  ['legalPrivacyRightsTitle', 'legalPrivacyRightsBody'],
  ['legalPrivacyCookiesTitle', 'legalPrivacyCookiesBody'],
] as const

export default function LegalPage({ kind, onBack, onOpen }: LegalPageProps) {
  const { t } = useTranslation()
  const isTerms = kind === 'terms'
  const otherKind = isTerms ? 'privacy' : 'terms'

  return (
    <main className="relative min-h-[100dvh] overflow-x-clip bg-[#05070d] text-white">
      <div className="pointer-events-none fixed -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.4),transparent_65%)] blur-3xl" />
      <div className="pointer-events-none fixed bottom-0 right-0 h-80 w-80 rounded-full bg-[radial-gradient(circle_at_center,rgba(217,70,239,.3),transparent_65%)] blur-3xl" />

      <section className="relative mx-auto w-full max-w-2xl px-4 pb-10 pt-5 sm:px-6 lg:max-w-4xl lg:px-10 lg:pb-16 lg:pt-10">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xl font-semibold text-[#f5f5f5]">Musbook.</span>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-white/85 backdrop-blur-xl transition hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft size={14} />
            {t('legalBack')}
          </button>
        </div>

        <article className="mt-5 rounded-[2rem] border border-white/15 bg-white/5 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl sm:p-7">
          <div className="flex items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-blue-400/25 bg-blue-500/15 text-blue-200">
              {isTerms ? <FileText size={20} /> : <ShieldCheck size={20} />}
            </span>
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold leading-tight">
                {t(isTerms ? 'legalTermsTitle' : 'legalPrivacyTitle')}
              </h1>
              <p className="mt-1 text-xs text-white/55">{t('legalUpdated')}</p>
            </div>
          </div>

          {isTerms ? (
            <ol className="mt-6 list-decimal space-y-4 pl-5 text-sm leading-relaxed text-white/80 marker:font-semibold marker:text-blue-300">
              {TERM_KEYS.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ol>
          ) : (
            <div className="mt-6 space-y-6">
              {PRIVACY_SECTIONS.map(([titleKey, bodyKey]) => (
                <section key={titleKey}>
                  <h2 className="text-base font-semibold text-white">{t(titleKey)}</h2>
                  <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-white/80">
                    {t(bodyKey)}
                  </p>
                </section>
              ))}
            </div>
          )}

          <div className="mt-8 space-y-3 border-t border-white/10 pt-5">
            <a
              href="/report-content"
              className="flex w-full items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 py-3 text-xs font-semibold text-white/85 transition hover:bg-white/10 hover:text-white"
            >
              {t('reportContentTitle')}
            </a>
            <button
              type="button"
              onClick={() => onOpen(otherKind)}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 py-3 text-xs font-semibold text-white/85 transition hover:bg-white/10 hover:text-white"
            >
              {otherKind === 'terms' ? <FileText size={14} /> : <ShieldCheck size={14} />}
              {t(otherKind === 'terms' ? 'legalTermsTitle' : 'legalPrivacyTitle')}
            </button>
          </div>
        </article>

        <footer className="px-2 pb-2 pt-6 text-center text-[11px] leading-relaxed text-white/45">
          Musbook © 2026 · {t('legalRightsReserved')} · <a className="underline" href="mailto:musbook.hungary@gmail.com">musbook.hungary@gmail.com</a><span className="block text-[9px] text-white/25">Farkas Zoltán</span>
        </footer>
      </section>
    </main>
  )
}
