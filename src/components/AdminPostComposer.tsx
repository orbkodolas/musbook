import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Send } from 'lucide-react'
import type { PostItem } from '../types'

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
    <section aria-label={t('adminPostTitle')} className="mb-3 rounded-[1.5rem] border border-white/15 bg-[#101010] p-4">
      <div className="flex items-center gap-3">
        <img src="/tcg-logo.svg" alt="The Coding Guy" className="h-11 w-11 shrink-0 rounded-full object-cover ring-2 ring-violet-400/80" />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 truncate font-semibold text-white">
            The Coding Guy
            <span className="inline-flex items-center rounded-full border border-white/35 bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-white">{t('humanAuthorBadge')}</span>
          </p>
          <p className="text-xs text-white/55">{t('adminPostTitle')}</p>
        </div>
      </div>
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={t('adminPostPlaceholder')}
        rows={3}
        maxLength={20000}
        className="mt-3 w-full resize-y rounded-2xl border border-white/15 bg-black/40 px-3 py-2.5 text-[15px] leading-6 text-white outline-none placeholder:text-white/40 focus:border-white/40"
      />
      {notice && <p className="mt-2 text-xs leading-relaxed text-amber-200">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-xs leading-relaxed text-red-200">{error}</p>}
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          onClick={() => void submit()}
          disabled={!text.trim() || posting}
          className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-black transition hover:bg-white/85 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Send size={15} />
          {posting ? t('adminPostPosting') : t('adminPostButton')}
        </button>
      </div>
    </section>
  )
}
