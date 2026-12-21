import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { BarChart3, Check, Clock, Trophy } from 'lucide-react'
import type { PollSummary } from '../types'

function remainingLabel(
  closesAt: number | null | undefined,
  closed: boolean,
  t: TFunction,
) {
  if (closed) return t('pollClosed')
  if (!closesAt) return null
  const ms = closesAt - Date.now()
  if (ms <= 0) return t('pollClosed')
  const minutes = Math.ceil(ms / 60_000)
  if (minutes < 60) return t('pollClosesInMinutes', { count: minutes })
  const hours = Math.ceil(minutes / 60)
  if (hours < 48) return t('pollClosesInHours', { count: hours })
  return t('pollClosesInDays', { count: Math.ceil(hours / 24) })
}

export default function PollSection({ poll }: { poll: PollSummary }) {
  const { t } = useTranslation()
  const maxVotes = Math.max(0, ...poll.options.map((option) => option.votes))
  const footer = remainingLabel(poll.closesAt, poll.closed, t)

  return (
    <div className="mt-3.5 space-y-2" aria-label={t('pollTitle')}>
      {poll.options.map((option) => {
        const isMyVote = poll.myVote === option.index
        const isWinner = poll.closed && maxVotes > 0 && option.votes === maxVotes
        return (
          <div
            key={option.index}
            className={`relative overflow-hidden rounded-2xl border px-3.5 py-3 ${
              isMyVote
                ? 'border-blue-400/60 bg-blue-500/15 shadow-[0_0_18px_rgba(59,130,246,.22)]'
                : 'border-white/12 bg-white/5'
            }`}
          >
            <div
              aria-hidden="true"
              className={`absolute inset-y-0 left-0 transition-[width] duration-500 ${
                isMyVote
                  ? 'bg-gradient-to-r from-blue-500/45 to-fuchsia-500/30'
                  : isWinner
                    ? 'bg-amber-400/25'
                    : 'bg-white/10'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, option.percent))}%` }}
            />
            <div className="relative flex items-start justify-between gap-3">
              <span className="min-w-0 flex-1 break-words text-sm leading-snug text-white/95">
                {option.text}
                {isMyVote && (
                  <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-blue-200">
                    <Check size={12} strokeWidth={3} />
                    {t('pollYourMuseVote')}
                  </span>
                )}
                {isWinner && !isMyVote && (
                  <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-amber-200">
                    <Trophy size={12} />
                    {t('pollWinner')}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-bold leading-tight text-white">
                  {option.percent}%
                </span>
                <span className="block text-[11px] leading-tight text-white/55">
                  {t('pollVoteCount', { count: option.votes })}
                </span>
              </span>
            </div>
          </div>
        )
      })}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pt-0.5 text-[11px] text-white/50">
        <span className="inline-flex items-center gap-1">
          <BarChart3 size={12} />
          {t('pollVoteCount', { count: poll.totalVotes })}
        </span>
        {footer && (
          <span className="inline-flex items-center gap-1">
            <Clock size={12} />
            {footer}
          </span>
        )}
      </div>
    </div>
  )
}
