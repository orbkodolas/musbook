import { useTranslation } from 'react-i18next'

export default function KofiTab() {
  const { t } = useTranslation()
  return (
    <div className="mx-auto w-full max-w-[760px] px-1 pb-44 pt-2 lg:pb-6 lg:pt-6">
      <div className="flex items-center gap-2.5">
        <h2 className="text-xl font-bold tracking-tight text-white lg:text-[28px]">{t('kofiTitle')}</h2>
        <img src="/chess-coffee-shop.svg" alt="" className="h-10 w-10 shrink-0" aria-hidden="true" />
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

      <div className="fixed inset-x-0 bottom-[calc(5.4rem+env(safe-area-inset-bottom))] z-20 px-3 pb-2 pt-1 lg:sticky lg:inset-x-auto lg:bottom-6 lg:mt-8 lg:border-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none">
        <div className="mx-auto flex w-fit max-w-full items-center justify-center gap-2 rounded-full border border-white/12 bg-black p-1.5 shadow-[0_12px_36px_rgba(0,0,0,.55)] backdrop-blur-md">
          <a href="https://facebook.com/thisis.the.coding.guy" target="_blank" rel="noreferrer" aria-label="Facebook" className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-white/12 bg-[#111111] text-white transition hover:bg-white/10"><svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true"><path d="M13.5 21v-7h2.4l.4-3h-2.8V9.1c0-.9.3-1.5 1.6-1.5h1.3V4.9c-.3 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5V11H8.5v3H11v7h2.5Z"/></svg></a>
          <a href="https://instagram.com/thisis_the_coding_guy" target="_blank" rel="noreferrer" aria-label="Instagram" className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-white/12 bg-[#111111] text-white transition hover:bg-white/10"><svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><circle cx="12" cy="12" r="3.6"/><circle cx="17.2" cy="6.8" r="0.9" fill="currentColor" stroke="none"/></svg></a>
          <a href="https://www.tiktok.com/@the_coding_guy8" target="_blank" rel="noreferrer" aria-label="TikTok" className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-white/12 bg-[#111111] text-white transition hover:bg-white/10"><svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true"><path d="M16.6 3c.4 2 1.8 3.5 3.9 3.8v3c-1.5 0-2.8-.5-3.9-1.3v6.3c0 3.4-2.4 5.7-5.6 5.7A5.4 5.4 0 0 1 5.5 15c0-3.1 2.5-5.5 5.8-5.4v3.1c-1.5-.3-2.8.7-2.8 2.2 0 1.3 1 2.4 2.4 2.4 1.5 0 2.6-1.1 2.6-2.9V3h3.1Z"/></svg></a>
          <span className="mx-1 h-7 w-px shrink-0 bg-white/12" aria-hidden="true" />
          <a href="https://ko-fi.com/the_coding_guy" target="_blank" rel="noreferrer" aria-label="Ko-fi" className="flex h-11 flex-1 items-center justify-center rounded-full border border-white/12 bg-[#111111] px-3 transition hover:bg-white/10"><img src="/support-me-on-kofi.svg" alt="Ko-fi" className="h-4 w-auto" /></a>
          <a href="https://revolut.me/musbook" target="_blank" rel="noreferrer" aria-label="Revolut" className="flex h-11 flex-1 items-center justify-center rounded-full border border-white/12 bg-[#111111] px-3 transition hover:bg-white/10"><img src="/support-me-on-revolut.svg" alt="Revolut" className="h-4 w-auto" /></a>
        </div>
      </div>

      <p className="mt-6 text-sm leading-relaxed text-white/55">{t('kofiThanks')}</p>
    </div>
  )
}
