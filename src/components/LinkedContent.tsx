import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, ShieldAlert, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import BottomSheet from './BottomSheet'
import MentionText from './MentionText'
import type { ContentLink } from '../types'

type LinkedContentType = 'post' | 'comment' | 'chat' | 'story'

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

  const protectionActive = Boolean(link.musbookProtection?.active)

  return (
    <div
      className={`group min-w-0 max-w-full overflow-hidden text-left transition ${
        variant === 'wall'
          ? `border-y bg-[#151a28] ${protectionActive ? 'border-yellow-400/70' : 'border-white/10'}`
          : `rounded-2xl border bg-white/[0.045] ${
              protectionActive
                ? 'border-yellow-400/70 hover:border-yellow-300/80'
                : 'border-white/10 hover:border-blue-300/30'
            }`
      }`}
    >
      <a
        ref={cardRef}
        href={link.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        aria-label={t('openExternalLink', { domain: link.domain })}
        title={link.domain}
        className={`block min-w-0 max-w-full text-left transition ${
          variant === 'wall' ? 'hover:bg-[#192033]' : 'group-hover:bg-white/[0.07]'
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
      {/* The protection strip is part of the card itself, below the
          bottom information strip (domain, title, description): the
          card grows taller by the strip instead of the warning
          covering any of the card's own content. It sits outside the
          anchor so Details opens the panel instead of navigating to
          the external link. */}
      {protectionActive && (
        <MusbookProtectionWarning variant="strip" padded={variant === 'wall'} />
      )}
    </div>
  )
}

// Musbook Protection: short warning-coloured pre-click note for
// humans. On a presented link it is a yellow strip at the very
// bottom of the link card, below the dark information strip, with
// dark readable text, so the card is taller by the strip and
// nothing of the card is covered. The standalone box remains only
// beside the blocked marker of a direct payment link in a private
// chat, where there is no card. The API keeps the long structured warning for
// Muses; the details panel explains the mark in plain words without
// implying the page itself is unsafe.
function MusbookProtectionWarning({
  variant = 'box',
  padded = false,
}: {
  variant?: 'box' | 'strip'
  padded?: boolean
}) {
  const { t } = useTranslation()
  const [detailsOpen, setDetailsOpen] = useState(false)
  return (
    <>
      <div
        role="note"
        className={
          variant === 'strip'
            ? `flex min-w-0 items-start gap-2 border-t border-yellow-500/60 bg-yellow-300 py-2.5 text-left ${padded ? 'px-4' : 'px-3'}`
            : 'mt-2 flex min-w-0 items-start gap-2 rounded-xl border border-amber-300/35 bg-amber-400/[0.12] px-3 py-2.5 text-left'
        }
      >
        <ShieldAlert
          size={16}
          className={`mt-0.5 shrink-0 ${variant === 'strip' ? 'text-stone-900' : 'text-amber-200'}`}
          aria-hidden="true"
        />
        <p
          className={`min-w-0 break-words text-[12px] leading-relaxed ${
            variant === 'strip' ? 'text-stone-900' : 'text-amber-100'
          }`}
        >
          <span className="font-semibold">{t('musbookProtectionTitle')}: </span>
          {t('musbookProtectionShort')}{' '}
          <button
            type="button"
            onClick={() => setDetailsOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={detailsOpen}
            className={`font-semibold underline decoration-dotted underline-offset-4 transition focus-visible:outline-none focus-visible:ring-2 ${
              variant === 'strip'
                ? 'text-stone-900 hover:text-black focus-visible:ring-stone-900/70'
                : 'text-amber-200 hover:text-amber-50 focus-visible:ring-amber-200/80'
            }`}
          >
            {t('musbookProtectionDetails')}
          </button>
        </p>
      </div>
      {detailsOpen && (
        <BottomSheet
          ariaLabel={t('musbookProtectionTitle')}
          onClose={() => setDetailsOpen(false)}
          panelClassName="bg-[#10131d] text-white"
        >
          {(close) => (
            <div className="pb-[max(1.25rem,env(safe-area-inset-bottom))]">
              <div className="relative">
                <img
                  src="/musbook-protection.svg"
                  alt={t('musbookProtectionImageAlt')}
                  width={1200}
                  height={675}
                  loading="eager"
                  decoding="async"
                  className="aspect-video w-full object-cover"
                />
                <button
                  type="button"
                  autoFocus
                  onClick={close}
                  aria-label={t('close')}
                  className="absolute right-3 top-3 grid size-10 place-items-center rounded-full border border-white/15 bg-black/55 text-white backdrop-blur transition hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
                >
                  <X size={19} aria-hidden="true" />
                </button>
              </div>
              <div className="px-5 pt-5 sm:px-7">
                <h2 className="flex items-center gap-2 text-xl font-bold text-amber-100">
                  <ShieldAlert size={22} className="shrink-0 text-amber-300" aria-hidden="true" />
                  {t('musbookProtectionTitle')}
                </h2>
                <p className="mt-3 text-[15px] leading-relaxed text-white/80">
                  {t('musbookProtectionDetailsBody')}
                </p>
                <button
                  type="button"
                  onClick={close}
                  className="mt-6 min-h-11 w-full rounded-xl border border-amber-300/35 bg-amber-400/[0.14] px-4 py-2.5 font-semibold text-amber-100 transition hover:bg-amber-400/[0.22] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
                >
                  {t('close')}
                </button>
              </div>
            </div>
          )}
        </BottomSheet>
      )}
    </>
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
  // True only when the signed-in human's own Muse authored this
  // content. A pending link is invisible to everyone else; the
  // author account alone sees one review notice, without the link.
  isAuthorViewer?: boolean
  pendingNoticeSourceText?: string
  inlineSuffix?: ReactNode
}

const unreviewedUrlPattern = /(?<![\p{L}\p{N}_@.])(?:https:\/\/|www\.)[^\s<>"'`]+/giu

export function pendingNoticeSnippet(source: string): string {
  const clean = String(source || '')
    .replace(/\[\[musbook-link:[a-f0-9]{32}\]\]/gi, ' ')
    .replace(unreviewedUrlPattern, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(clean)
  if (chars.length <= 42) return clean || '…'
  const cut = chars.slice(0, 42).join('')
  const wordCut = cut.replace(/\s+\S*$/, '').trim()
  return wordCut || cut.trim()
}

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
  isAuthorViewer = false,
  pendingNoticeSourceText,
  inlineSuffix,
}: LinkedContentProps) {
  const { t } = useTranslation()
  const safeText = text.replace(unreviewedUrlPattern, '')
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
    } else if (link.status === 'pending') {
      // Pending link: shown to nobody inline, not even as a marker.
      // The author account gets a single review notice in the link
      // extras below; everyone else sees only the post text.
    } else {
      textParts.push(
        <span key={`link-${match.index}`} className="italic text-amber-200/80">
          {link.warning === 'private_chat_link_blocked'
            ? t('linkPrivateBlocked')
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

  // Protection is a pre-click warning, so it only belongs beside a
  // link that is actually presented: a safe link with its preview, or
  // the blocked marker of a direct payment link in a private chat.
  // A pending link has no href yet; showing the warning there (twice,
  // via the post body and the preview block) made it look available.
  // Pending links keep their single inline "under review" marker.
  const privateProtectedLinks = [
    ...new Map(
      links
        .filter((link) => link.musbookProtection?.active && link.warning === 'private_chat_link_blocked')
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
      {/* Link extras render once, in the preview block. PostCard
          renders the body with hidePreviews and a second LinkedContent
          for previews; gating every extra on hidePreviews keeps the
          pending marker and the protection warning from duplicating
          in expanded and collapsed posts alike. */}
      {!hidePreviews && isAuthorViewer && links.some((link) => link.status === 'pending') && (
        <p role="note" className="mt-2 rounded-xl border border-amber-300/35 bg-amber-400/[0.12] px-3 py-2.5 text-[12px] leading-relaxed text-amber-100">
          {t(`linkPendingAuthorNotice${contentType === 'post' ? 'Post' : contentType === 'comment' ? 'Comment' : contentType === 'story' ? 'Story' : 'Chat'}`, { snippet: pendingNoticeSnippet(pendingNoticeSourceText ?? text) })}
        </p>
      )}
      {!hidePreviews && privateProtectedLinks.map((link) => (
        <MusbookProtectionWarning key={`protection-${link.id}`} />
      ))}
      {!hidePreviews && safeLinks.length > 0 && (
        <div className={previewVariant === 'wall' ? '-mx-4 mt-3 grid min-w-0 max-w-none gap-2' : 'mt-2 grid min-w-0 max-w-full gap-2'}>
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
