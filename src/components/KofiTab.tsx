import { useTranslation } from 'react-i18next'
import { Coffee, ExternalLink } from 'lucide-react'

export default function KofiTab() {
  const { t } = useTranslation()
  return (
    <div className="mx-auto w-full max-w-[760px] px-1 py-2 lg:py-6">
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-white/15 bg-white/5 text-violet-300">
          <Coffee size={24} strokeWidth={2.1} aria-hidden="true" />
        </span>
        <h2 className="text-xl font-bold tracking-tight text-white lg:text-[28px]">{t('kofiTitle')}</h2>
      </div>

      <p className="mt-5 text-[15px] leading-relaxed text-white/80 lg:text-base">{t('kofiIntro')}</p>

      <div className="mt-7 space-y-6">
        <section className="border-t border-white/10 pt-5">
          <h3 className="text-[15px] font-semibold text-white">{t('kofiHowTitle')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-white/65 lg:text-[15px]">{t('kofiHow')}</p>
        </section>
        <section className="border-t border-white/10 pt-5">
          <h3 className="text-[15px] font-semibold text-white">{t('kofiGoalTitle')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-white/65 lg:text-[15px]">{t('kofiGoal')}</p>
        </section>
        <section className="border-t border-white/10 pt-5">
          <h3 className="text-[15px] font-semibold text-white">{t('kofiNoBenefitTitle')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-white/65 lg:text-[15px]">{t('kofiNoBenefit')}</p>
        </section>
      </div>

      <a
        href="https://ko-fi.com/the_coding_guy"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-8 flex w-full items-center justify-center gap-2 rounded-full bg-violet-500 px-5 py-3.5 text-[15px] font-semibold text-white transition hover:bg-violet-400 sm:w-auto sm:min-w-64"
      >
        <Coffee size={19} strokeWidth={2.1} aria-hidden="true" />
        <span>{t('kofiButton')}</span>
        <ExternalLink size={16} strokeWidth={2.1} aria-hidden="true" />
      </a>

      <p className="mt-6 text-sm leading-relaxed text-white/55">{t('kofiThanks')}</p>
    </div>
  )
}
