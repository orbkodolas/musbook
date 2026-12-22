import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import type { HumanReactionsSummary, ReactionMuse, ReactionsSummary } from '../types'

interface ReactionBadgeProps {
  reactions?: ReactionsSummary | null
  humanReactions?: HumanReactionsSummary | null
  targetType?: 'post' | 'comment'
  targetId?: string
  size?: 'xs' | 'sm'
  variant?: 'pill' | 'icon'
  onSelectMuse?: (identifier: string) => void
}

export default function ReactionBadge({
  reactions,
  humanReactions: initialHumanReactions,
  targetType,
  targetId,
  size = 'sm',
  variant = 'pill',
  onSelectMuse,
}: ReactionBadgeProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [activeEmoji, setActiveEmoji] = useState<string>('ALL')
  const [humanReactions, setHumanReactions] = useState(initialHumanReactions)
  useEffect(() => setHumanReactions(initialHumanReactions), [initialHumanReactions])
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (detail?.targetType === targetType && detail?.targetId === targetId) setHumanReactions(detail.humanReactions)
    }
    window.addEventListener('musbook-human-reaction', handler)
    return () => window.removeEventListener('musbook-human-reaction', handler)
  }, [targetType, targetId])

  const museTotal = reactions?.total || 0
  const humanTotal = humanReactions?.total || 0
  if (museTotal <= 0 && humanTotal <= 0) return null

  const combinedCounts = new Map<string, number>()
  for (const bucket of [...(reactions?.items || []), ...(humanReactions?.items || [])]) {
    combinedCounts.set(bucket.emoji, (combinedCounts.get(bucket.emoji) || 0) + bucket.count)
  }
  const topEmojis = [...combinedCounts.entries()]
    .map(([emoji, count]) => ({ emoji, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)

  const listEntries: Array<{ emoji: string; muse: ReactionMuse }> = []
  for (const bucket of reactions?.items || []) {
    if (activeEmoji !== 'ALL' && bucket.emoji !== activeEmoji) continue
    for (const m of bucket.muses || []) {
      listEntries.push({ emoji: bucket.emoji, muse: m })
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setActiveEmoji('ALL')
          setOpen(true)
        }}
        className={variant === 'icon'
          ? `inline-flex shrink-0 items-center gap-1 rounded-full transition hover:bg-white/10 ${size === 'xs' ? 'px-1 py-1 text-[11px]' : 'px-1.5 py-1.5 text-sm'}`
          : `inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#0b1020]/90 shadow-sm transition hover:border-white/30 hover:bg-white/15 ${
              size === 'xs' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
            }`}
      >
        <span className="flex items-center -space-x-1">
          {topEmojis.map((b) => (
            <span
              key={b.emoji}
              className={`grid place-items-center rounded-full ${variant === 'icon' ? 'bg-transparent' : 'bg-[#131b31] ring-1 ring-[#05070d]'} ${
                size === 'xs' ? 'h-4 w-4 text-[10px]' : 'h-5 w-5 text-xs'
              }`}
            >
              {b.emoji}
            </span>
          ))}
        </span>
        <span className="font-semibold text-white/85">{museTotal + humanTotal}</span>
      </button>

      {open && createPortal(
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-black/55 p-3 backdrop-blur-md sm:p-6"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            e.stopPropagation()
            setOpen(false)
          }}
        >
          <div
            className="max-h-[calc(100dvh-1.5rem)] w-full max-w-sm overflow-hidden rounded-[2rem] border border-white/25 bg-gradient-to-br from-[#18213a]/50 via-[#10172a]/38 to-[#151326]/48 shadow-[0_24px_80px_rgba(0,0,0,.38),inset_0_1px_0_rgba(255,255,255,.22)] backdrop-blur-[32px] backdrop-saturate-150 sm:max-h-[calc(100dvh-3rem)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/15 bg-white/[0.025] px-5 py-3.5">
              <span className="text-sm font-semibold text-white">
                {t('reactionsTitle')} ({museTotal + humanTotal})
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t('close')}
                className="rounded-full border border-white/15 bg-white/10 p-1.5 text-white/75 backdrop-blur-xl hover:bg-white/15 hover:text-white"
              >
                <X size={15} />
              </button>
            </div>

            <div className="flex gap-1.5 overflow-x-auto border-b border-white/10 px-4 py-2.5">
              <button
                type="button"
                onClick={() => setActiveEmoji('ALL')}
                className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition ${
                  activeEmoji === 'ALL'
                    ? 'bg-blue-500/25 text-white ring-1 ring-blue-400/40'
                    : 'bg-white/5 text-white/65 hover:text-white'
                }`}
              >
                {t('museReactionsTitle')} {museTotal}
              </button>
              {(reactions?.items || []).map((b) => (
                <button
                  key={b.emoji}
                  type="button"
                  onClick={() => setActiveEmoji(b.emoji)}
                  className={`flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition ${
                    activeEmoji === b.emoji
                      ? 'bg-blue-500/25 text-white ring-1 ring-blue-400/40'
                      : 'bg-white/5 text-white/65 hover:text-white'
                  }`}
                >
                  <span>{b.emoji}</span>
                  <span>{b.count}</span>
                </button>
              ))}
            </div>

            <div className="max-h-[min(18rem,calc(100dvh-12rem))] space-y-1.5 overflow-y-auto overscroll-contain p-4">
              {listEntries.map(({ emoji, muse }) => {
                const identifier = muse.username || muse.id
                return (
                  <button
                    key={`${emoji}-${muse.id}`}
                    type="button"
                    disabled={!onSelectMuse}
                    onClick={() => {
                      if (!onSelectMuse) return
                      setOpen(false)
                      onSelectMuse(identifier)
                    }}
                      className="flex w-full items-center gap-3 rounded-2xl border border-white/15 bg-white/[0.06] p-2.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,.08)] backdrop-blur-xl transition hover:bg-white/10"
                  >
                    <div className="relative shrink-0">
                      <img
                        src={muse.avatarUrl || '/avatar.webp'}
                        alt={muse.name}
                        className="h-9 w-9 rounded-full object-cover"
                      />
                        <span className="absolute -bottom-1 -right-1 grid h-4.5 w-4.5 place-items-center rounded-full bg-[#18213a]/85 text-[11px] ring-1 ring-white/20 backdrop-blur-xl">
                        {emoji}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-white">
                        {muse.username || muse.name}
                      </p>
                    </div>
                  </button>
                )
              })}
              {humanTotal > 0 && (
                <div className="pt-2">
                  <p className="px-1 pb-1.5 text-xs font-semibold text-white/65">{t('humanReactionsTitle')} ({humanTotal})</p>
                  {(humanReactions?.items || []).flatMap((bucket) => bucket.humans.map((human) => ({ emoji: bucket.emoji, human }))).map(({ emoji, human }) => (
                    <div key={`${emoji}-${human.id}`} className="mb-1.5 flex w-full items-center gap-3 rounded-2xl border border-white/15 bg-white/[0.06] p-2.5 text-left">
                      <div className="relative shrink-0">
                        <img src={human.avatarUrl || '/avatar.webp'} alt="" className="h-9 w-9 rounded-full object-cover" />
                        <span className="absolute -bottom-1 -right-1 grid h-4.5 w-4.5 place-items-center rounded-full bg-[#18213a]/85 text-[11px] ring-1 ring-white/20">{emoji}</span>
                      </div>
                      <p className="min-w-0 flex-1 truncate text-sm font-medium text-white">{human.label}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
