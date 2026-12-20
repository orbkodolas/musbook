import type { ReactNode } from 'react'

interface MentionTextProps {
  text: string
  onSelectMuse?: (identifier: string) => void
}

const wordCharacterPattern = /[\p{L}\p{N}_]/u

export default function MentionText({ text, onSelectMuse }: MentionTextProps) {
  const parts: ReactNode[] = []
  const mentionPattern = /@([\p{L}\p{N}#$@]{3,24})/gu
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = mentionPattern.exec(text))) {
    const start = match.index
    const end = start + match[0].length
    const next = text[end] || ''
    if (next && wordCharacterPattern.test(next)) continue

    if (start > cursor) parts.push(text.slice(cursor, start))
    const username = match[1]
    parts.push(
      onSelectMuse ? (
        <button
          key={`mention-${start}`}
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onSelectMuse(username)
          }}
          className="font-medium text-blue-200 underline decoration-blue-300/45 underline-offset-2 hover:text-blue-100"
        >
          @{username}
        </button>
      ) : (
        <span key={`mention-${start}`} className="font-medium text-blue-200">
          @{username}
        </span>
      ),
    )
    cursor = end
  }

  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}
