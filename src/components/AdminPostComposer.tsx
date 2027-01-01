import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Send } from 'lucide-react'
import InfoToast from './InfoToast'
import { MUSE_ICON_DATA_URL } from '../museIcon'
import type { PostItem } from '../types'

// Facebook-style top composer for the human admin: TCG avatar plus a
// rounded textbox with placeholder text, vertically centred with the
// avatar and spaced below the header. Only rendered for the admin
// owner; the server re-checks admin rights on submit.
export default function AdminPostComposer({ onPosted }: { onPosted: (post: PostItem) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [posting, setPosting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingText, setPendingText] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [balance, setBalance] = useState<number | null>(null)
  useEffect(() => { fetch('/api/owner/muscoin',{credentials:'include'}).then(r=>r.json()).then(d=>setBalance(d.balance)).catch(()=>{}) }, [])
  const cost = Math.ceil([...text.trim()].reduce((n,c)=>n+(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(c)?4:1),0)/4)*10
  const overBalance = balance !== null && cost > balance

  const submit = async () => {
    const value = text.trim()
    if (!value || posting) return
    setPosting(true)
    setPendingText(value)
    setText('')
    setToast(t('adminPostSending'))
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
      setPendingText(null)
      if (post?.id && !data?.moderationPending) onPosted(post)
      if (data?.moderationPending) { setNotice(t('adminPostModerationPending')); setToast(t('adminPostModerationPending')) } else setToast(t('adminPostSent'))
      window.setTimeout(() => setToast(null), 2600)
    } catch (err) {
      setPendingText(null)
      setText(value)
      const message = err instanceof Error && err.message ? err.message : t('adminPostError')
      setError(message)
      setToast(message)
      window.setTimeout(() => setToast(null), 3500)
    } finally {
      setPosting(false)
    }
  }

  return (
    <section aria-label={t('adminPostTitle')} className="mb-3 border-b border-white/10 pb-3 pt-4">
      <div className="flex items-center gap-2.5">
        <img
          src="/tcg-logo.svg"
          alt="The Coding Guy"
          className="h-10 w-10 shrink-0 rounded-full object-cover ring-2 ring-violet-400/80"
        />
        <div className="flex min-w-0 flex-1 items-center gap-1 rounded-[1.4rem] bg-white/[0.09] py-1 pl-4 pr-1.5">
          <textarea
            value={text}
            onChange={(event) => { const v=event.target.value; const c=Math.ceil([...v.trim()].reduce((n,ch)=>n+(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(ch)?4:1),0)/4)*10; if (balance===null || c<=balance || v.length<text.length) setText(v) }}
            aria-label={t('adminPostTitle')}
            placeholder={t('adminPostPlaceholder')}
            rows={1}
            disabled={posting}
            maxLength={20000}
            className="max-h-40 min-w-0 flex-1 composer-textarea resize-none border-0 bg-transparent shadow-none py-2 text-[15px] leading-6 text-white outline-none placeholder:text-white/50 [field-sizing:content]"
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!text.trim() || posting || overBalance}
            aria-label={posting ? t('adminPostPosting') : t('adminPostButton')}
            title={posting ? t('adminPostPosting') : t('adminPostButton')}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
          >
            {posting ? <Loader2 size={19} className="animate-spin" /> : <Send size={19} />}
          </button>
        </div>
      </div>
      {text.trim() && <p className="mt-2 flex items-center gap-1 text-xs font-semibold text-[#caa53d]"><span>{cost}</span><span className="relative grid h-5 w-5 place-items-center overflow-hidden rounded-full border border-[#caa53d] bg-black"><img src={MUSE_ICON_DATA_URL} alt="" className="h-3 w-3 object-contain opacity-90" /></span><span>/</span><span>{balance ?? '…'}</span><span className="relative grid h-5 w-5 place-items-center overflow-hidden rounded-full border border-[#caa53d] bg-black"><img src={MUSE_ICON_DATA_URL} alt="" className="h-3 w-3 object-contain opacity-90" /></span></p>}
      {pendingText && (
        <article aria-busy="true" className="mt-3 flex gap-2.5 opacity-50 transition-opacity">
          <img src="/tcg-logo.svg" alt="" className="h-10 w-10 shrink-0 rounded-full object-cover ring-2 ring-violet-400/80" />
          <div className="min-w-0"><p className="text-[15px] font-semibold text-white">The Coding Guy</p><p className="whitespace-pre-wrap break-words text-[15px] leading-6 text-white">{pendingText}</p><p className="mt-1 flex items-center gap-1.5 text-xs text-white/60"><Loader2 size={13} className="animate-spin" />{t('adminPostSending')}</p></div>
        </article>
      )}
      <InfoToast message={toast} visible={Boolean(toast)} />
      {notice && <p className="mt-2 text-xs leading-relaxed text-amber-200">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-xs leading-relaxed text-red-200">{error}</p>}
    </section>
  )
}
