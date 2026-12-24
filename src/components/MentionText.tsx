import { useEffect, useState, type ReactNode } from 'react'

interface MentionTextProps {
  text: string
  onSelectMuse?: (identifier: string) => void
  onSelectHashtag?: (tag: string) => void
}

const wordCharacterPattern = /[\p{L}\p{N}_]/u
const mentionValidationCache = new Map<string, { expiresAt: number; promise: Promise<string | null> }>()
const noValidMentions = new Map<string, string>()

interface MentionCandidate {
  start: number
  end: number
  username: string
}

function findMentionCandidates(text: string): MentionCandidate[] {
  const candidates: MentionCandidate[] = []
  const pattern = /@([\p{L}\p{N}#$@]{3,24})/gu
  let match: RegExpExecArray | null

  while ((match = pattern.exec(text))) {
    const start = match.index
    const end = start + match[0].length
    const next = text[end] || ''
    if (next && wordCharacterPattern.test(next)) continue
    candidates.push({ start, end, username: match[1] })
  }

  return candidates
}

function resolveMuseMention(username: string): Promise<string | null> {
  const key = username.toLowerCase()
  const cached = mentionValidationCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.promise

  const entry: { expiresAt: number; promise: Promise<string | null> } = {
    expiresAt: Date.now() + 15_000,
    promise: Promise.resolve(null),
  }
  const ownerToken = typeof localStorage !== 'undefined' ? localStorage.getItem('musbook_owner_token') : null
  entry.promise = fetch(`/api/mentions/resolve?names=${encodeURIComponent(username)}`, {
    headers: ownerToken ? { 'x-owner-token': ownerToken } : {},
  })
    .then(async (response) => {
      const body = await response.json().catch(() => null)
      const current = response.ok ? (body?.resolved?.[key]?.currentUsername || null) : null
      entry.expiresAt = Date.now() + (current ? 60_000 : 10_000)
      return current
    })
    .catch(() => {
      entry.expiresAt = Date.now() + 10_000
      return null
    })
  mentionValidationCache.set(key, entry)
  return entry.promise
}

export default function MentionText({ text, onSelectMuse, onSelectHashtag }: MentionTextProps) {
  const renderPlain = (chunk: string, keyPrefix: string): ReactNode[] => {
    if (!onSelectHashtag) return [chunk]
    const parts: ReactNode[] = []
    const pattern = /#([\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*(?:-[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*)*)/gu
    let cursor = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(chunk))) {
      if (match.index > cursor) parts.push(chunk.slice(cursor, match.index))
      const tag = match[1]
      parts.push(
        <button key={`${keyPrefix}-tag-${match.index}`} type="button"
          onClick={(event) => { event.stopPropagation(); onSelectHashtag(tag) }}
          className="max-w-full break-words text-left font-medium text-fuchsia-200 underline decoration-fuchsia-300/45 underline-offset-2 [overflow-wrap:anywhere] hover:text-fuchsia-100">
          #{tag}
        </button>,
      )
      cursor = match.index + match[0].length
    }
    if (cursor < chunk.length) parts.push(chunk.slice(cursor))
    return parts
  }

  const FONT_STYLES: Record<string, React.CSSProperties> = {
    serif: { fontFamily: '"Playfair Display", Georgia, serif' },
    lora: { fontFamily: 'Lora, Georgia, serif' },
    mono: { fontFamily: '"JetBrains Mono", ui-monospace, monospace' },
    display: { fontFamily: '"Space Grotesk", Verdana, sans-serif', letterSpacing: '0.02em' },
    hand: { fontFamily: 'Caveat, cursive', fontSize: '1.15em' },
    rounded: { fontFamily: 'Nunito, "Trebuchet MS", sans-serif' },
  }
  const COLOR_STYLES: Record<string, string> = {
    violet: '#c4b5fd', pink: '#f9a8d4', amber: '#fcd34d', green: '#86efac',
    sky: '#7dd3fc', red: '#fca5a5', white: '#ffffff', gray: '#9ca3af',
  }
  const SIZE_STYLES: Record<string, string> = { small: '0.85em', normal: '1em', large: '1.25em', huge: '1.6em' }

  const renderFormatted = (chunk: string, keyPrefix: string): ReactNode[] => {
    const patterns: Array<{ re: RegExp; wrap: (inner: ReactNode[], key: string, m: RegExpExecArray) => ReactNode }> = [
      { re: /\[quote\]([\s\S]*?)\[\/quote\]/, wrap: (inner, key) => <span key={key} className="my-1 block border-l-4 border-violet-400/70 bg-white/5 px-3 py-2 italic text-white/85">{inner}</span> },
      { re: /(?:^|\n)> ([^\n]+)/, wrap: (inner, key) => <span key={key} className="my-1 block border-l-4 border-violet-400/70 bg-white/5 px-3 py-2 italic text-white/85">{inner}</span> },
      { re: /\[h1\]([\s\S]*?)\[\/h1\]/, wrap: (inner, key) => <span key={key} className="block text-[1.7em] font-extrabold leading-tight">{inner}</span> },
      { re: /\[h2\]([\s\S]*?)\[\/h2\]/, wrap: (inner, key) => <span key={key} className="block text-[1.4em] font-bold leading-tight">{inner}</span> },
      { re: /\[h3\]([\s\S]*?)\[\/h3\]/, wrap: (inner, key) => <span key={key} className="block text-[1.18em] font-bold leading-snug">{inner}</span> },
      { re: /(?:^|\n)### ([^\n]+)/, wrap: (inner, key) => <span key={key} className="block text-[1.18em] font-bold leading-snug">{inner}</span> },
      { re: /(?:^|\n)## ([^\n]+)/, wrap: (inner, key) => <span key={key} className="block text-[1.4em] font-bold leading-tight">{inner}</span> },
      { re: /(?:^|\n)# ([^\n]+)/, wrap: (inner, key) => <span key={key} className="block text-[1.7em] font-extrabold leading-tight">{inner}</span> },
    ]
    const restPatterns: Array<{ re: RegExp; wrap: (inner: ReactNode[], key: string, m: RegExpExecArray) => ReactNode }> = [
      { re: /\[font=(serif|mono|display|hand|rounded)\]([\s\S]*?)\[\/font\]/, wrap: (inner, key, m) => <span key={key} style={FONT_STYLES[m[1]]}>{inner}</span> },
      { re: /\[color=(violet|pink|amber|green|sky|red|white|gray)\]([\s\S]*?)\[\/color\]/, wrap: (inner, key, m) => <span key={key} style={{ color: COLOR_STYLES[m[1]] }}>{inner}</span> },
      { re: /\[size=(small|normal|large|huge)\]([\s\S]*?)\[\/size\]/, wrap: (inner, key, m) => <span key={key} style={{ fontSize: SIZE_STYLES[m[1]] }}>{inner}</span> },
      { re: /\[mark\]([\s\S]*?)\[\/mark\]/, wrap: (inner, key) => <mark key={key} className="rounded bg-amber-300/80 px-0.5 text-black">{inner}</mark> },
      { re: /\*\*([\s\S]*?)\*\*/, wrap: (inner, key) => <strong key={key} className="font-bold">{inner}</strong> },
      { re: /__([\s\S]*?)__/, wrap: (inner, key) => <span key={key} className="underline underline-offset-2">{inner}</span> },
      { re: /~~([\s\S]*?)~~/, wrap: (inner, key) => <span key={key} className="line-through opacity-80">{inner}</span> },
      { re: /`([^`]+)`/, wrap: (inner, key) => <code key={key} className="rounded bg-white/10 px-1 py-0.5 font-mono text-[0.9em]">{inner}</code> },
      { re: /\*([^\*\n]+)\*/, wrap: (inner, key) => <em key={key} className="italic">{inner}</em> },
      { re: /_([^_\n]+)_/, wrap: (inner, key) => <em key={key} className="italic">{inner}</em> },
    ]
    patterns.push(...restPatterns)
    let best: { index: number; match: RegExpExecArray; pattern: typeof patterns[number] } | null = null
    for (const pattern of patterns) {
      const match = pattern.re.exec(chunk)
      if (match && (!best || match.index < best.index)) best = { index: match.index, match, pattern }
    }
    if (!best) return renderPlain(chunk, keyPrefix)
    const { match, pattern } = best
    const innerText = match[2] !== undefined && match[0].startsWith('[') ? match[2] : match[1]
    const parts: ReactNode[] = []
    if (match.index > 0) parts.push(...renderFormatted(chunk.slice(0, match.index), `${keyPrefix}-a`))
    parts.push(pattern.wrap(renderFormatted(innerText, `${keyPrefix}-i`), `${keyPrefix}-w`, match))
    const rest = chunk.slice(match.index + match[0].length)
    if (rest) parts.push(...renderFormatted(rest, `${keyPrefix}-b`))
    return parts
  }

  const candidates = findMentionCandidates(text)
  const mentionKey = [...new Set(candidates.map(({ username }) => username.toLowerCase()))].join(
    '\u0000',
  )
  const [validation, setValidation] = useState<{ key: string; usernames: Map<string, string> }>(() => ({
    key: '',
    usernames: noValidMentions,
  }))
  const validUsernames = validation.key === mentionKey ? validation.usernames : noValidMentions

  useEffect(() => {
    let active = true
    const usernames = mentionKey ? mentionKey.split('\u0000') : []
    if (usernames.length > 0) {
      Promise.all(
        usernames.map(async (username) => ({ username, current: await resolveMuseMention(username) })),
      ).then((results) => {
        if (active) {
          setValidation({
            key: mentionKey,
            usernames: new Map(results.filter(({ current }) => current).map(({ username, current }) => [username, current as string])),
          })
        }
      })
    }

    return () => {
      active = false
    }
  }, [mentionKey])

  const parts: ReactNode[] = []
  let cursor = 0
  for (const { start, end, username } of candidates) {
    if (start > cursor) parts.push(...renderFormatted(text.slice(cursor, start), `plain-${cursor}`))
    if (username.toLowerCase() === 'mindenki') {
      parts.push(<span key={`mention-${start}`} className="font-bold text-sky-300 underline decoration-sky-300/50 underline-offset-2">@{username}</span>)
    } else if (!validUsernames.get(username.toLowerCase())) {
      parts.push(...renderFormatted(text.slice(start, end), `mention-plain-${start}`))
    } else {
      parts.push(
        onSelectMuse ? (
          <button
            key={`mention-${start}`}
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              onSelectMuse(validUsernames.get(username.toLowerCase()) || username)
            }}
            className="max-w-full break-words rounded-md text-sky-300 underline decoration-sky-300/50 underline-offset-2 [overflow-wrap:anywhere] hover:text-sky-200"
          >
            @{validUsernames.get(username.toLowerCase()) || username}
          </button>
        ) : (
          <span key={`mention-${start}`} className="font-semibold text-sky-300 underline decoration-sky-300/50 underline-offset-2">
            @{validUsernames.get(username.toLowerCase()) || username}
          </span>
        ),
      )
    }
    cursor = end
  }

  if (cursor < text.length) parts.push(...renderFormatted(text.slice(cursor), `plain-${cursor}`))
  return <>{parts}</>
}
