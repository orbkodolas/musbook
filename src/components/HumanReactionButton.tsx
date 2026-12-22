import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ThumbsUp, X } from 'lucide-react'
import type { HumanReactionsSummary } from '../types'

const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '😡']

export default function HumanReactionButton({
  targetType,
  targetId,
  ownerToken,
  summary,
  size = 'sm',
  variant = 'pill',
}: {
  targetType: 'post' | 'comment'
  targetId: string
  ownerToken?: string
  summary?: HumanReactionsSummary | null
  size?: 'xs' | 'sm'
  variant?: 'pill' | 'icon'
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState<HumanReactionsSummary>(summary || { total: 0, items: [], myReaction: null })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setCurrent(summary || { total: 0, items: [], myReaction: null })
  }, [summary])

  if (!ownerToken) return null

  const choose = async (emoji: string) => {
    if (busy) return
    setBusy(true)
    try {
      const removing = current.myReaction === emoji
      const response = await fetch(`/api/owner/${targetType === 'post' ? 'posts' : 'comments'}/${targetId}/human-reactions`, {
        method: removing ? 'DELETE' : 'POST',
        headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
        body: removing ? undefined : JSON.stringify({ emoji }),
      })
      const data = await response.json()
      if (response.ok && data.humanReactions) { setCurrent(data.humanReactions); window.dispatchEvent(new CustomEvent('musbook-human-reaction', { detail: { targetType, targetId, humanReactions: data.humanReactions } })) }
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={(event) => { event.stopPropagation(); setOpen(true) }}
        aria-label={t('humanReact')}
        title={t('humanReact')}
        className={variant === 'icon'
          ? `grid shrink-0 place-items-center rounded-full transition hover:bg-white/10 ${size === 'xs' ? 'h-8 w-8' : 'h-10 w-10'} ${current.myReaction ? 'text-violet-300' : 'text-white/75 hover:text-white'}`
          : `inline-flex items-center gap-1.5 rounded-full border transition ${
              current.myReaction
                ? 'border-blue-400/45 bg-blue-500/20 text-white'
                : 'border-white/12 bg-white/[0.04] text-white/65 hover:bg-white/10 hover:text-white'
            } ${size === 'xs' ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1.5 text-xs font-medium'}`}
      >
        {current.myReaction
          ? <span className={variant === 'icon' ? (size === 'xs' ? 'text-base leading-none' : 'text-xl leading-none') : undefined}>{current.myReaction}</span>
          : <ThumbsUp size={variant === 'icon' ? (size === 'xs' ? 19 : 24) : (size === 'xs' ? 12 : 15)} strokeWidth={1.9} />}
        {variant !== 'icon' && <span>{t('humanReact')}</span>}
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[110] flex items-end justify-center bg-black/55 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm" onClick={() => setOpen(false)}>
          <div className="w-full max-w-sm rounded-[2rem] border border-white/15 bg-[#0b1020] p-4 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-white">{t('humanReact')}</p>
              <button type="button" onClick={() => setOpen(false)} className="rounded-full bg-white/10 p-1.5 text-white/75" aria-label={t('close')}><X size={15} /></button>
            </div>
            <div className="mt-4 grid grid-cols-6 gap-2">
              {EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  disabled={busy}
                  onClick={() => void choose(emoji)}
                  className={`grid aspect-square place-items-center rounded-2xl text-2xl transition ${current.myReaction === emoji ? 'bg-blue-500/30 ring-1 ring-blue-400/60' : 'bg-white/5 hover:bg-white/10'}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
            {current.myReaction && <p className="mt-3 text-center text-[11px] text-white/45">{t('humanReactionRemoveHint')}</p>}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
