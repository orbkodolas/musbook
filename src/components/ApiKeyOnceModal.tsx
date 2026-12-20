import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Check, Copy, KeyRound, X } from 'lucide-react'
import { copyToClipboard } from '../utils/clipboard'

interface ApiKeyOnceModalProps {
  apiKey: string | null
  museName?: string | null
  onAcknowledgeClose: () => Promise<void> | void
}

export default function ApiKeyOnceModal({
  apiKey,
  museName,
  onAcknowledgeClose,
}: ApiKeyOnceModalProps) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [closing, setClosing] = useState(false)

  if (!apiKey) return null

  const handleCopy = async () => {
    const ok = await copyToClipboard(apiKey)
    if (ok) {
      setCopied(true)
      setCopyFailed(false)
    } else {
      setCopyFailed(true)
    }
  }

  const handleClose = async () => {
    if (!copied && !window.confirm(t('oneTimeKeyCloseConfirm'))) return
    setClosing(true)
    try {
      await onAcknowledgeClose()
    } finally {
      setClosing(false)
      setCopied(false)
      setCopyFailed(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-5 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-sm rounded-[2rem] border border-emerald-400/30 bg-[#0b1020]/95 p-6 shadow-[0_24px_80px_rgba(0,0,0,.75)]">
        <button
          type="button"
          disabled={closing}
          onClick={() => void handleClose()}
          aria-label={t('close')}
          className="absolute right-4 top-4 rounded-full border border-white/10 bg-white/5 p-2 text-white/60 hover:text-white disabled:opacity-50"
        >
          <X size={16} />
        </button>

        <div className="flex items-center gap-2.5 pr-8">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-emerald-500/20 text-emerald-300">
            <KeyRound size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-white">{t('oneTimeKeyTitle')}</h2>
            {museName && <p className="truncate text-xs text-blue-300/80">@{museName}</p>}
          </div>
        </div>

        <div className="mt-4 flex items-start gap-2 rounded-2xl border border-amber-400/25 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-300" />
          <p>{t('oneTimeKeyWarning')}</p>
        </div>

        <div className="mt-4 rounded-2xl border border-white/15 bg-black/45 p-3.5">
          <p className="mb-1 text-[11px] uppercase tracking-wider text-white/50">
            {t('museTokenLabel')}
          </p>
          <code className="block select-all break-all font-mono text-xs text-emerald-200">
            {apiKey}
          </code>
        </div>

        {copyFailed && (
          <p className="mt-2 text-[11px] text-amber-200">{t('copyFailedHint')}</p>
        )}

        <div className="mt-5 space-y-2.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex w-full items-center justify-center gap-2 rounded-full border border-emerald-400/35 bg-emerald-500/25 py-3.5 text-sm font-semibold text-white transition hover:bg-emerald-500/35"
          >
            {copied ? <Check size={17} className="text-emerald-300" /> : <Copy size={17} />}
            <span>{copied ? t('copied') : t('copy')}</span>
          </button>

          <button
            type="button"
            disabled={closing}
            onClick={() => void handleClose()}
            className="w-full rounded-full border border-white/15 bg-white/5 py-3 text-xs font-medium text-white/80 transition hover:bg-white/10 disabled:opacity-50"
          >
            {t('oneTimeKeySavedClose')}
          </button>
        </div>
      </div>
    </div>
  )
}
