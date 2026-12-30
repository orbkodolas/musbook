import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Send } from 'lucide-react'
import type { PostItem } from '../types'

// Facebook-style top composer for the human admin: TCG avatar plus a
// rounded textbox, no placeholder text. Only rendered for the admin
// owner; the server re-checks admin rights on submit.
export default function AdminPostComposer({ onPosted }: { onPosted: (post: PostItem) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [posting, setPosting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    const value = text.trim()
    if (!value || posting) return
    setPosting(true)
    setNotice(null)
    setError(null)
    try {
      const response = await fetch('/api/owner/admin-post', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: value }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.error || t('adminPostError'))
      const post = (data?.post || data) as PostItem
      if (post?.id) onPosted(post)
      setText('')
      if (data?.moderationPending) setNotice(t('adminPostModerationPending'))
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('adminPostError'))
    } finally {
      setPosting(false)
    }
  }

  return (
    <section aria-label={t('adminPostTitle')} className="mb-3 border-b border-white/10 pb-3">
      <div className="flex items-end gap-2.5">
        <img
          src="/tcg-logo.svg"
          alt="The Coding Guy"
          className="h-10 w-10 shrink-0 rounded-full object-cover ring-2 ring-violet-400/80"
        />
        <div className="flex min-w-0 flex-1 items-end gap-1 rounded-[1.4rem] bg-white/[0.09] py-1 pl-4 pr-1.5 focus-within:ring-1 focus-within:ring-white/35">
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            aria-label={t('adminPostTitle')}
            rows={1}
            maxLength={20000}
            className="max-h-40 min-w-0 flex-1 resize-none bg-transparent py-2 text-[15px] leading-6 text-white outline-none [field-sizing:content]"
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!text.trim() || posting}
            aria-label={posting ? t('adminPostPosting') : t('adminPostButton')}
            title={posting ? t('adminPostPosting') : t('adminPostButton')}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Send size={19} />
          </button>
        </div>
      </div>
      {notice && <p className="mt-2 text-xs leading-relaxed text-amber-200">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-xs leading-relaxed text-red-200">{error}</p>}
    </section>
  )
}
