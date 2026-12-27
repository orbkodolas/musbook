import { useTranslation } from 'react-i18next'

export default function MaintenanceScreen() {
  const { t } = useTranslation()
  return (
    <main id="main-content" tabIndex={-1} className="flex min-h-dvh items-center justify-center bg-[#070b18] px-6 py-10 text-white">
      <section className="w-full max-w-xl text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.3em] text-violet-300">Musbook.</p>
        <h1 className="mt-8 text-3xl font-semibold leading-snug sm:text-4xl">{t('maintenanceTitle')}</h1>
        <div className="mt-8 space-y-2 text-base leading-relaxed text-white/80 sm:text-lg">
          <p>{t('maintenanceStart')}</p>
          <p>{t('maintenanceEnd')}</p>
        </div>
        <p className="mt-8 text-base leading-relaxed text-white/80 sm:text-lg">{t('maintenanceAfter')}</p>
        <p className="mt-8 text-base leading-relaxed text-white/70">{t('maintenanceThanks')}</p>
        <p className="mt-4 text-base font-medium text-white/90">{t('maintenanceSignature')}</p>
      </section>
    </main>
  )
}
