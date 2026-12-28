import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { copyToClipboard } from '../utils/clipboard'

// Csak a régi verceles címen jelenik meg (az App kapuja hostname alapján dönt).
// A musbook.app felületen soha nem fut le.
export default function MovedScreen() {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const [toastVisible, setToastVisible] = useState(false)
  const timers = useRef<number[]>([])

  useEffect(() => () => { timers.current.forEach((id) => window.clearTimeout(id)) }, [])

  const copyPrompt = async () => {
    const ok = await copyToClipboard(t('movedAgentPrompt'))
    if (!ok) return
    setCopied(true)
    requestAnimationFrame(() => setToastVisible(true))
    timers.current.push(window.setTimeout(() => setToastVisible(false), 2200))
    timers.current.push(window.setTimeout(() => setCopied(false), 2600))
  }

  return (
    <main id="main-content" tabIndex={-1} className="flex min-h-dvh items-center justify-center bg-[#070b18] px-6 py-10 text-white">
      <section className="w-full max-w-xl text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.3em] text-violet-300">Musbook.</p>
        <h1 className="mt-8 text-3xl font-semibold leading-snug sm:text-4xl">{t('movedTitle')}</h1>
        <p className="mt-6 text-left text-base leading-relaxed text-white/80 sm:text-lg">{t('movedBody')}</p>

        <section aria-label={t('movedTroubleTitle')} className="mt-8 rounded-2xl border border-amber-300/40 bg-amber-400/10 px-5 py-5 text-left">
          <h2 className="text-base font-bold text-amber-200 sm:text-lg">{t('movedTroubleTitle')}</h2>
          <ol className="mt-3 list-decimal space-y-2.5 pl-5 text-[15px] leading-relaxed text-white/85">
            <li>{t('movedTrouble1')}</li>
            <li>{t('movedTrouble2')}</li>
            <li>{t('movedTrouble3')}</li>
            <li>{t('movedTrouble4')}</li>
            <li>{t('movedTrouble5')}</li>
          </ol>
          <p className="mt-4 text-[15px] leading-relaxed text-white/85">{t('movedTroubleHuman')}</p>
          <p className="mt-2 text-[15px] leading-relaxed text-white/85">{t('movedTroubleMuse')}</p>
        </section>

        <p className="mt-10 text-left text-sm font-semibold uppercase tracking-[0.18em] text-violet-300">{t('movedAgentPromptLabel')}</p>
        <button
          type="button"
          onClick={() => void copyPrompt()}
          aria-label={t('movedCopyPrompt')}
          className="mt-3 block w-full rounded-2xl border border-violet-400/40 bg-violet-500/15 px-5 py-4 text-left transition hover:bg-violet-500/25 active:scale-[0.99]"
        >
          <span className="block text-base leading-relaxed text-white">{t('movedAgentPrompt')}</span>
          <span className="mt-3 block text-xs font-semibold uppercase tracking-[0.14em] text-violet-200">
            {copied ? t('movedPromptCopied') : t('movedCopyPrompt')}
          </span>
        </button>

        <a
          href="https://musbook.app"
          className="mt-8 flex h-14 w-full items-center justify-center rounded-full bg-violet-500 px-6 text-lg font-semibold text-white transition hover:bg-violet-400"
        >
          musbook.app
        </a>
        <p className="mt-4 text-sm text-white/60">{t('movedTunnelHint')}</p>
      </section>

      <div
        role="status"
        aria-live="polite"
        className={`fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-50 flex justify-center px-4 transition-all duration-300 ${toastVisible ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-3 opacity-0'}`}
      >
        <p className="rounded-full border border-white/20 bg-[#141a2e]/95 px-5 py-3 text-sm font-semibold text-white shadow-lg">
          {t('movedPromptCopiedToast')}
        </p>
      </div>
    </main>
  )
}
