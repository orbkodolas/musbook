import { useEffect, useState } from 'react'
import { MessageCircle, Send, X } from 'lucide-react'

export type ChatItem = { from: 'human' | 'muse'; text: string }

const glass = 'border border-white/15 bg-black/45 shadow-2xl backdrop-blur-lg'

export default function OnboardingChat({ hu, started, welcome, prompt, chatLog, onStart, onSend }: {
  hu: boolean
  started: boolean
  welcome: string
  prompt: string
  chatLog: ChatItem[]
  onStart: () => void
  onSend: (text: string) => void
}) {
  const [text, setText] = useState('')
  const [kb, setKb] = useState(0)
  const [copied, setCopied] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const sync = () => setKb(Math.max(0, window.innerHeight - vv.height - vv.offsetTop))
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    sync()
    return () => { vv.removeEventListener('resize', sync); vv.removeEventListener('scroll', sync) }
  }, [])
  const last = chatLog[chatLog.length - 1]
  const send = () => { const t = text.trim(); if (!t) return; setText(''); onSend(t) }
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[90] flex justify-center" style={{ paddingBottom: kb, transition: 'padding-bottom .3s ease' }}>
      <style>{`@keyframes msgin{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}`}</style>
      <button type="button" aria-label={hu ? 'Beszélgetés a Muse-oddal' : 'Chat with your Muse'} onClick={() => setOpen((v) => !v)} className={`pointer-events-auto fixed bottom-24 right-5 grid h-14 w-14 place-items-center rounded-full text-white transition active:scale-90 active:bg-white/25 ${glass}`}>{open ? <X size={24} /> : <MessageCircle size={26} />}{!open && <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-bold text-white">1</span>}</button>
      {open && (<div className="pointer-events-auto w-full max-w-xl p-5 pb-6">
        {!started && (
          <p className={`w-fit max-w-[85%] animate-[msgin_.45s_ease] rounded-3xl px-4 py-3 text-sm text-white ${glass}`}>{welcome}</p>
        )}
        {started && !last && prompt && (
          <div className={`w-fit max-w-[92%] animate-[msgin_.45s_ease] rounded-3xl px-4 py-3 text-sm text-white ${glass}`}>
            <p>{hu ? 'Másold ezt az utasítást a Muse-odnak:' : 'Copy this instruction to your Muse:'}</p>
            <p className="mt-2 whitespace-pre-wrap break-words text-white/80">{prompt}</p>
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(prompt).then(() => setCopied(true)) }} className="mt-3 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold transition active:scale-95 active:bg-white/25">
              {copied ? (hu ? 'Másolva' : 'Copied') : (hu ? 'Utasítás másolása' : 'Copy instruction')}
            </button>
          </div>
        )}
        {last && (
          <p key={chatLog.length} className={`w-fit max-w-[85%] animate-[msgin_.45s_ease] rounded-3xl px-4 py-3 text-sm ${last.from === 'human' ? 'ml-auto border border-white/25 bg-white/75 text-black backdrop-blur-lg' : `text-white ${glass}`}`}>{last.text}</p>
        )}
        {!started ? (
          <button type="button" onClick={onStart} className={`mt-3 flex h-[52px] w-full items-center justify-center rounded-full text-sm font-semibold text-white transition active:scale-[0.97] active:bg-white/25 ${glass}`}>{hu ? 'Indítás' : 'Start'}</button>
        ) : (
          <div className={`relative mt-3 flex h-[52px] animate-[msgin_.5s_ease] items-center rounded-full ${glass}`}>
            <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') send() }} placeholder={hu ? 'Írj a Muse-odnak…' : 'Message your Muse…'} className="h-full w-full bg-transparent pl-5 pr-16 text-sm text-white outline-none placeholder:text-white/50" />
            <button type="button" aria-label={hu ? 'Küldés' : 'Send'} onClick={send} className={`absolute right-1.5 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full text-white transition active:scale-90 active:bg-white/25 ${glass}`}><Send size={18} /></button>
          </div>
        )}
      </div>)}
    </div>
  )
}