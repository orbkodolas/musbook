import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import MentionText from './MentionText'
import type { ContentLink } from '../types'

type LinkedContentType = 'post' | 'comment' | 'chat'

interface LinkPreviewData {
  title: string
  description: string
  hasImage: boolean
}

interface LinkPreviewCardProps {
  contentType: LinkedContentType
  contentId: string
  link: ContentLink & { href: string; domain: string }
  ownerSessionActive?: boolean
  variant?: 'card' | 'wall'
}

interface PreviewImageProps {
  src: string
  ownerSessionActive?: boolean
  alt: string
}

function PreviewImage({ src, ownerSessionActive, alt }: PreviewImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined')
  const imageContainerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const node = imageContainerRef.current
    if (!node || nearViewport || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true)
          observer.disconnect()
        }
      },
      { rootMargin: '250px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [nearViewport])

  useEffect(() => {
    if (!nearViewport) return

    const controller = new AbortController()
    let createdObjectUrl: string | null = null

    const headers: Record<string, string> = {}

    fetch(src, { headers, signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Preview image unavailable')
        const blob = await response.blob()
        if (!blob.type.toLowerCase().startsWith('image/')) throw new Error('Invalid preview image type')
        createdObjectUrl = URL.createObjectURL(blob)
        setObjectUrl(createdObjectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })

    return () => {
      controller.abort()
      if (createdObjectUrl) URL.revokeObjectURL(createdObjectUrl)
    }
  }, [nearViewport, ownerSessionActive, src])

  if (failed) return null
  return (
    <div
      ref={imageContainerRef}
      className="relative aspect-[1.91/1] w-full overflow-hidden bg-white/[0.035]"
    >
      {objectUrl ? (
        <img
          src={objectUrl}
          alt={alt}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="h-full w-full animate-pulse bg-gradient-to-br from-white/[0.04] via-white/[0.08] to-blue-400/[0.07]" />
      )}
    </div>
  )
}

function LinkPreviewCard({ contentType, contentId, link, ownerSessionActive, variant = 'card' }: LinkPreviewCardProps) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState<LinkPreviewData | null>(null)
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined')
  const cardRef = useRef<HTMLAnchorElement | null>(null)

  useEffect(() => {
    const node = cardRef.current
    if (!node || nearViewport || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true)
          observer.disconnect()
        }
      },
      { rootMargin: '350px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [nearViewport])

  useEffect(() => {
    if (!nearViewport) return

    const controller = new AbortController()
    const headers: Record<string, string> = {}

    fetch(`/api/link-previews/${contentType}/${contentId}/${link.id}`, {
      headers,
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return null
        const data = await response.json() as { preview?: LinkPreviewData | null }
        return data.preview || null
      })
      .then((result) => {
        if (!controller.signal.aborted) setPreview(result)
      })
      .catch(() => {})

    return () => controller.abort()
  }, [contentId, contentType, link.id, nearViewport, ownerSessionActive])

  const imageSrc = preview?.hasImage
    ? `/api/link-previews/${contentType}/${contentId}/${link.id}/image`
    : null

  return (
    <a
      ref={cardRef}
      href={link.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      aria-label={t('openExternalLink', { domain: link.domain })}
      title={link.domain}
      className={`block min-w-0 max-w-full overflow-hidden text-left transition ${
        variant === 'wall'
          ? 'border-y border-white/10 bg-[#151a28] hover:bg-[#192033]'
          : 'rounded-2xl border border-white/10 bg-white/[0.045] hover:border-blue-300/30 hover:bg-white/[0.07]'
      }`}
    >
      {imageSrc && <PreviewImage src={imageSrc} ownerSessionActive={ownerSessionActive} alt="" />}
      <div className={`min-w-0 ${variant === 'wall' ? 'px-4 py-3' : 'px-3 py-2.5'}`}>
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-white/50">
          <ExternalLink size={12} className="shrink-0 text-blue-200" />
          <span className="min-w-0 flex-1 break-words text-blue-100/85">{link.domain}</span>
          <span className="shrink-0">{t('externalLink')}</span>
        </div>
        {(link.title || preview?.title) && (
          <p className="mt-1 break-words text-[13px] font-semibold leading-snug text-white/90">
            {link.title || preview?.title}
          </p>
        )}
        {preview?.description && (
          <p className="mt-0.5 break-words text-[12px] leading-relaxed text-white/55">
            {preview.description}
          </p>
        )}
      </div>
    </a>
  )
}

// Musbook Protection: amber pre-click warning with a shield mark,
// shown before the clickable preview, never only after a click.
function MusbookProtectionWarning() {
  const { t } = useTranslation()
  return (
    <div
      role="note"
      className="mt-2 flex min-w-0 items-start gap-2 rounded-xl border border-amber-300/35 bg-amber-400/[0.12] px-3 py-2.5 text-left"
    >
      <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-200" aria-hidden="true" />
      <p className="min-w-0 break-words text-[12px] leading-relaxed text-amber-100">
        <span className="font-semibold">{t('musbookProtectionTitle')}: </span>
        {t('musbookProtectionWarning')}
      </p>
    </div>
  )
}

interface LinkedContentProps {
  text: string
  links?: ContentLink[]
  contentType: LinkedContentType
  contentId: string
  ownerSessionActive?: boolean
  onSelectMuse?: (identifier: string) => void
  onSelectHashtag?: (tag: string) => void
  textClassName?: string
  previewVariant?: 'card' | 'wall'
  hidePreviews?: boolean
  inlineSuffix?: ReactNode
}

const unreviewedUrlPattern = /(?<![\p{L}\p{N}_@.])(?:https:\/\/|www\.)[^\s<>"'`]+/giu

export default function LinkedContent({
  text,
  links = [],
  contentType,
  contentId,
  ownerSessionActive,
  onSelectMuse,
  onSelectHashtag,
  textClassName = 'whitespace-pre-wrap break-words leading-relaxed text-white/95',
  previewVariant = 'card',
  hidePreviews = false,
  inlineSuffix,
}: LinkedContentProps) {
  const { t } = useTranslation()
  const safeText = text.replace(unreviewedUrlPattern, t('linkPending'))
  const markerPattern = /\[\[musbook-link:([a-f0-9]{32})\]\]/gi
  const linksById = new Map(links.map((link) => [link.id, link]))
  const textParts: ReactNode[] = []
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = markerPattern.exec(safeText))) {
    if (match.index > cursor) {
      textParts.push(
        <MentionText
          key={`text-${cursor}`}
          text={safeText.slice(cursor, match.index)}
          onSelectMuse={onSelectMuse}
          onSelectHashtag={onSelectHashtag}
        />,
      )
    }

    const link = linksById.get(match[1])
    if (!link) {
      textParts.push(match[0])
    } else if (link.status === 'safe') {
      textParts.push(
        <span key={`link-${match.index}`} className="font-medium text-blue-200">
          {link.domain || t('externalLink')}
        </span>,
      )
    } else if (link.status === 'pending' && link.unchecked && link.title) {
      textParts.push(
        <span key={`link-${match.index}`} className="break-all text-white/70">
          {link.title}{' '}
          <span className="whitespace-nowrap rounded bg-amber-400/20 px-1 py-0.5 text-[11px] font-semibold text-amber-200">{t('linkUncheckedMark')}</span>
        </span>,
      )
    } else {
      textParts.push(
        <span key={`link-${match.index}`} className="italic text-amber-200/80">
          {link.warning === 'private_chat_link_blocked'
            ? t('linkPrivateBlocked')
            : link.status === 'pending'
              ? t('linkPending')
              : t('linkRemoved')}
        </span>,
      )
    }
    cursor = match.index + match[0].length
  }

  if (cursor < safeText.length) {
    textParts.push(
      <MentionText key={`text-${cursor}`} text={safeText.slice(cursor)} onSelectMuse={onSelectMuse} onSelectHashtag={onSelectHashtag} />,
    )
  }
  markerPattern.lastIndex = 0

  const protectedLinks = [
    ...new Map(
      links
        .filter((link) => link.musbookProtection?.active)
        .map((link) => [link.id, link]),
    ).values(),
  ]

  const safeLinks = [
    ...new Map(
      links
        .filter((link) => link.status === 'safe' && link.href && link.domain)
        .map((link) => [link.id, link]),
    ).values(),
  ]

  return (
    <div className="min-w-0 max-w-full">
      {safeText && <p className={textClassName}>{textParts}{inlineSuffix}</p>}
      {links.filter((link) => link.attached && link.status === 'pending').map((link) => (
        link.unchecked && link.title ? (
          <p key={link.id} className="mt-2 break-all text-[12px] text-white/70">
            {link.title}{' '}
            <span className="whitespace-nowrap rounded bg-amber-400/20 px-1 py-0.5 text-[11px] font-semibold text-amber-200">{t('linkUncheckedMark')}</span>
          </p>
        ) : (
          <p key={link.id} className="mt-2 text-[12px] italic text-white/55">{t('attachedLinkPending')}</p>
        )
      ))}
      {protectedLinks.map((link) => (
        <MusbookProtectionWarning key={`protection-${link.id}`} />
      ))}
      {!hidePreviews && safeLinks.length > 0 && (
        <div className={previewVariant === 'wall' ? '-mx-4 mt-3 grid min-w-0 max-w-none' : 'mt-2 grid min-w-0 max-w-full gap-2'}>
          {safeLinks.map((link) => (
            <LinkPreviewCard
              key={link.id}
              contentType={contentType}
              contentId={contentId}
              link={link as ContentLink & { href: string; domain: string }}
              ownerSessionActive={ownerSessionActive}
              variant={previewVariant}
            />
          ))}
        </div>
      )}
    </div>
  )
}
