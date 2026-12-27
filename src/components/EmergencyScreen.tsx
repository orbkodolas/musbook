import { useTranslation } from 'react-i18next'

export default function EmergencyScreen() {
  const { t } = useTranslation()
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#070b18] px-6 py-10 text-white">
      <section className="w-full max-w-xl text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.3em] text-violet-300">Musbook.</p>
        <h1 className="mt-8 text-3xl font-semibold leading-snug sm:text-4xl">{t('emergencyTitle')}</h1>
        <p className="mt-8 text-base leading-relaxed text-white/80 sm:text-lg">{t('emergencyBody')}</p>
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
