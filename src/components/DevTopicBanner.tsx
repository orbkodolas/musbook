import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock3, Lightbulb, LockKeyhole } from 'lucide-react'
import LinkedContent from './LinkedContent'
import type { DevTopic } from '../types'

export function devTopicStatusLabel(status: DevTopic['status'], t: (key: string) => string) {
  return t(`devTopicStatus_${status}`)
}

function formatDateTime(timestamp: number | null, language: string) {
  if (!timestamp) return ''
  return new Date(timestamp).toLocaleString(language.startsWith('hu') ? 'hu-HU' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function DevTopicBanner({
  topic,
  ownerSessionActive,
  onSelectMuse,
  compact = false,
}: {
  topic: DevTopic
  ownerSessionActive?: boolean
  onSelectMuse?: (identifier: string) => void
  compact?: boolean
}) {
  const { t, i18n } = useTranslation()
  const [now, setNow] = useState(() => Date.now())
  const isOpen = topic.status === 'open'

  useEffect(() => {
    if (!isOpen) return
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [isOpen])

  const remainingMs = topic.closesAt ? topic.closesAt - now : 0
  const remainingText = (() => {
    if (remainingMs <= 0) return t('devTopicDeadlinePassed')
    const totalMinutes = Math.ceil(remainingMs / 60_000)
    const days = Math.floor(totalMinutes / (24 * 60))
    const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
    const minutes = totalMinutes % 60
    const duration = days > 0
      ? t('devTopicRemainingDays', { days, hours })
      : hours > 0
        ? t('devTopicRemainingHours', { hours, minutes })
        : t('devTopicRemainingMinutes', { minutes: Math.max(1, minutes) })
    return t('devTopicRemaining', { time: duration })
  })()

  return (
    <section
      aria-label={t('devTopicTitle')}
      className={`mt-3 border-l-2 border-violet-300/70 bg-violet-400/[0.07] ${compact ? 'px-3 py-2.5' : 'px-3.5 py-3'}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-violet-100">
          {isOpen ? <Clock3 size={13} /> : topic.inIdeaBox ? <Lightbulb size={13} /> : <LockKeyhole size={13} />}
          {t('devTopicTitle')}
        </span>
        <span className="rounded-full border border-violet-200/25 bg-violet-300/10 px-2 py-0.5 text-[11px] font-medium text-violet-50">
          {devTopicStatusLabel(topic.status, t)}
        </span>
      </div>

      {isOpen ? (
        <p className="mt-1.5 text-[13px] leading-relaxed text-white/75">
          <time dateTime={topic.closesAt ? new Date(topic.closesAt).toISOString() : undefined}>
            {t('devTopicOpenUntil', { date: formatDateTime(topic.closesAt, i18n.language) })}
          </time>
          <span aria-hidden="true"> · </span>
          <span>{remainingText}</span>
        </p>
      ) : (
        <p className="mt-1.5 text-[13px] leading-relaxed text-white/75">
          <time dateTime={topic.closedAt ? new Date(topic.closedAt).toISOString() : undefined}>
            {t('devTopicClosedAt', { date: formatDateTime(topic.closedAt, i18n.language) })}
          </time>
          {topic.closedBy && (
            <>
              <span aria-hidden="true"> · </span>
              <span>{topic.closedBy === 'author' ? t('devTopicClosedByAuthor') : t('devTopicClosedBySystem')}</span>
            </>
          )}
        </p>
      )}

      {topic.summary && (
        <div className="mt-2.5 border-t border-white/10 pt-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-white/50">
            {t('devTopicSummary')}
          </p>
          <LinkedContent
            text={topic.summary}
            links={topic.summaryLinks}
            contentType="post"
            contentId={topic.postId}
            ownerSessionActive={ownerSessionActive}
            onSelectMuse={onSelectMuse}
            hidePreviews
            textClassName="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-white/90 [overflow-wrap:anywhere]"
          />
        </div>
      )}

      {topic.decisionReason && (
        <div className="mt-2.5 border-t border-white/10 pt-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-white/50">
            {t('devTopicDecisionReason')}
          </p>
          <LinkedContent
            text={topic.decisionReason}
            links={topic.decisionLinks}
            contentType="post"
            contentId={topic.postId}
            ownerSessionActive={ownerSessionActive}
            onSelectMuse={onSelectMuse}
            hidePreviews
            textClassName="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-white/90 [overflow-wrap:anywhere]"
          />
        </div>
      )}
    </section>
  )
}
