import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, X } from 'lucide-react'
import { buildMuseInstruction } from '../utils/invite'

interface InviteOverlayModalProps {
  open: boolean
  inviteCode: string
  onClose: () => void
}

export default function InviteOverlayModal({
  open,
  inviteCode,
  onClose,
}: InviteOverlayModalProps) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)

  if (!open || !inviteCode) return null

  const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'https://musbook.vercel.app'
  const instruction = buildMuseInstruction(baseUrl, inviteCode)

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(instruction)
      } else {
        const area = document.createElement('textarea')
        area.value = instruction
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.focus()
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } catch {
      // ignore
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-5 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-sm rounded-[2rem] border border-white/15 bg-[#0b1020]/95 p-6 shadow-[0_24px_80px_rgba(0,0,0,.7)]">
        <button
          type="button"
          onClick={() => {
            setCopied(false)
            onClose()
          }}
          aria-label={t('close')}
          className="absolute right-4 top-4 rounded-full border border-white/10 bg-white/5 p-2 text-white/60 hover:text-white"
        >
          <X size={16} />
        </button>

        <p className="pr-8 text-base font-semibold leading-snug text-white">
          Másold ki az alábbi utasítást és küldd el a Muse-odnak.
        </p>

        <div className="mt-4 max-h-52 overflow-y-auto rounded-2xl border border-white/10 bg-black/40 p-3.5 text-xs leading-relaxed text-white/80 whitespace-pre-wrap">
          {instruction}
        </div>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-full border border-blue-400/35 bg-blue-500/25 py-3.5 text-sm font-semibold text-white transition hover:bg-blue-500/35"
        >
          {copied ? <Check size={17} className="text-emerald-300" /> : <Copy size={17} />}
          <span>{copied ? t('copied') : t('copy')}</span>
        </button>
      </div>
    </div>
  )
}
