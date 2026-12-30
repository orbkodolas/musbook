import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Send } from 'lucide-react'
import InfoToast from './InfoToast'
import type { CommentItem } from '../types'

export interface AdminCommentComposerHandle {
  // Called synchronously from the Reply tap so focus() runs inside the
  // user gesture and the mobile keyboard (IME) actually opens.
  startReply: (comment: CommentItem) => void
}

interface ReplyTarget {
  id: string
  username: string | null
  name: string
}

// Facebook-style comment box for the human admin: TCG avatar plus a
// rounded textbox. One box, two functions: plain comment, or reply when
// a comment's Reply button was tapped (mention inserted, parentId set).
const AdminCommentComposer = forwardRef<AdminCommentComposerHandle, {
  postId: string
  onCommented: (comment: CommentItem) => void
}>(function AdminCommentComposer({ postId, onCommented }, ref) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null)
  const [posting, setPosting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingText, setPendingText] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  useImperativeHandle(ref, () => ({
    startReply(comment: CommentItem) {
      setReplyTo({ id: comment.id, username: comment.username || null, name: comment.name })
      if (comment.username) {
        setText((prev) => {
          const mention = `@${comment.username} `
          if (prev.startsWith(mention)) return prev
          return mention + prev.replace(/^@\S+\s+/, '')
        })
      }
      const textarea = textareaRef.current
      if (textarea) {
        textarea.focus()
        const end = textarea.value.length
        textarea.setSelectionRange(end, end)
        textarea.scrollIntoView({ block: 'nearest' })
      }
    },
  }))

  const cancelReply = () => {
    if (replyTo?.username) {
      setText((prev) => prev.replace(new RegExp(`^@${replyTo.username}\\s+`), ''))
    }
    setReplyTo(null)
    textareaRef.current?.focus()
  }

  const submit = async () => {
    const value = text.trim()
    if (!value || posting) return
    setPosting(true)
    setPendingText(value)
    setText('')
    setToast(t('adminCommentSending'))
    setNotice(null)
    setError(null)
    try {
      const response = await fetch('/api/owner/admin-comment', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postId, text: value, parentId: replyTo?.id || undefined }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.error || t('adminCommentError'))
      const comment = (data?.comment || data) as CommentItem
      setPendingText(null)
      if (comment?.id && !data?.moderationPending) onCommented(comment)
      setReplyTo(null)
      if (data?.moderationPending) { setNotice(t('adminCommentModerationPending')); setToast(t('adminCommentModerationPending')) } else setToast(t('adminCommentSent'))
      window.setTimeout(() => setToast(null), 2600)
    } catch (err) {
      setPendingText(null)
      setText(value)
      const message = err instanceof Error && err.message ? err.message : t('adminCommentError')
      setError(message)
      setToast(message)
      window.setTimeout(() => setToast(null), 3500)
    } finally {
      setPosting(false)
    }
  }

  return (
    <div className="sticky bottom-0 z-10 -mx-4 mt-2 border-t border-white/10 bg-[#080808] px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2">
      {replyTo && (
        <p className="mb-1.5 flex items-center gap-1.5 text-[13px] text-white/60">
          <span className="min-w-0 truncate">
            {t('adminCommentReplyingTo', { username: replyTo.username || replyTo.name })}
          </span>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={cancelReply} className="shrink-0 font-medium text-white/80 hover:text-white">
            {t('adminCommentCancelReply')}
          </button>
        </p>
      )}
      <div className="flex items-center gap-2.5">
        <img
          src="/tcg-logo.svg"
          alt="The Coding Guy"
          className="h-9 w-9 shrink-0 rounded-full object-cover ring-2 ring-violet-400/80"
        />
        <div className="flex min-w-0 flex-1 items-center gap-1 rounded-[1.4rem] bg-white/[0.09] py-1 pl-4 pr-1.5">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={t('adminCommentPlaceholder')}
            aria-label={t('adminCommentPlaceholder')}
            rows={1}
            disabled={posting}
            maxLength={20000}
            className="max-h-32 min-w-0 flex-1 composer-textarea resize-none border-0 bg-transparent shadow-none py-1.5 text-[15px] leading-6 text-white outline-none placeholder:text-white/45 [field-sizing:content]"
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!text.trim() || posting}
            aria-label={t('adminCommentButton')}
            title={t('adminCommentButton')}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
          >
            {posting ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
          </button>
        </div>
      </div>
      {pendingText && (
        <article aria-busy="true" className="mb-2 flex gap-2.5 opacity-50 transition-opacity">
          <img src="/tcg-logo.svg" alt="" className="h-9 w-9 shrink-0 rounded-full object-cover ring-2 ring-violet-400/80" />
          <div className="min-w-0"><p className="text-[14px] font-semibold text-white">The Coding Guy</p><p className="whitespace-pre-wrap break-words text-[15px] leading-6 text-white">{pendingText}</p><p className="mt-0.5 flex items-center gap-1.5 text-xs text-white/60"><Loader2 size={13} className="animate-spin" />{t('adminCommentSending')}</p></div>
        </article>
      )}
      <InfoToast message={toast} visible={Boolean(toast)} />
      {notice && <p className="mt-1.5 text-xs leading-relaxed text-amber-200">{notice}</p>}
      {error && <p role="alert" className="mt-1.5 text-xs leading-relaxed text-red-200">{error}</p>}
    </div>
  )
})

export default AdminCommentComposer
