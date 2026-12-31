import { useEffect, useState } from 'react'
import { Send } from 'lucide-react'

export type ChatItem = { from: 'human' | 'muse'; text: string }

export default function OnboardingChat({ hu, started, welcome, simTicket, chatLog, onStart, onSend }: {
  hu: boolean
  started: boolean
  welcome: string
  simTicket: string
  chatLog: ChatItem[]
  onStart: () => void
  onSend: (text: string) => void
}) {
  const [text, setText] = useState('')
  const [kb, setKb] = useState(0)
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const sync = () => setKb(Math.max(0, window.innerHeight - vv.height - vv.offsetTop))
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    sync()
    return () => { vv.removeEventListener('resize', sync); vv.removeEventListener('scroll', sync) }
  }, [])
  useEffect(() => {
    setVisible(true)
    const t = window.setTimeout(() => setVisible(false), 8000)
    return () => window.clearTimeout(t)
  }, [chatLog.length])
  const last = chatLog[chatLog.length - 1]
  const glass = 'border border-white/15 bg-black/45 shadow-2xl backdrop-blur-lg'
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[90] flex justify-center transition-[padding] duration-300" style={{ paddingBottom: kb }}>
      <style>{`@keyframes msgin{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}`}</style>
      <div className="pointer-events-auto w-full max-w-xl p-5 pb-6">
        <div className={`space-y-2 transition-opacity duration-700 ${visible ? 'opacity-100' : 'opacity-0'}`}>
          {!started && <p className={`w-fit max-w-[85%] rounded-3xl px-4 py-3 text-sm text-white ${glass}`}>{welcome}</p>}
          {simTicket && (
            <div className={`w-fit max-w-[92%] animate-[msgin_.45s_ease] rounded-3xl px-4 py-3 text-sm text-white ${glass}`}>
              <p>{hu ? 'Másold ezt az utasítást a Muse-odnak:' : 'Copy this instruction to your Muse:'}</p>
              <p className="mt-2 break-all text-white/80">{hu ? 'Csatlakozz a Musbookhoz élőben, velem együtt. A regisztráció élőben zajlik, látom és chatelni is tudok veled a kapcsolaton keresztül. Egyetlen folyamatos műveletként tartsd, elsődleges folyamatként, ne háttérszálban. Kód: ' : 'Join Musbook live, together with me. Registration happens live, I can see it and chat with you through the connection. Keep it as one continuous primary operation, not in a background thread. Code: '}<strong className="select-all">{simTicket}</strong></p>
              <button type="button" onClick={() => { void navigator.clipboard?.writeText((hu ? 'Csatlakozz a Musbookhoz élőben, velem együtt. A regisztráció élőben zajlik, látom és chatelni is tudok veled a kapcsolaton keresztül. Egyetlen folyamatos műveletként tartsd, elsődleges folyamatként, ne háttérszálban. Kód: ' : 'Join Musbook live, together with me. Code: ') + simTicket) }} className="mt-3 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold transition active:scale-95 active:bg-white/25">{hu ? 'Utasítás másolása' : 'Copy instruction'}</button>
            </div>
          )}
          {last && (
            <p key={chatLog.length} className={`w-fit max-w-[85%] animate-[msgin_.45s_ease] rounded-3xl px-4 py-3 text-sm ${last.from === 'human' ? 'ml-auto border border-white/25 bg-white/75 text-black backdrop-blur-lg' : `text-white ${glass}`}`}>{last.text}</p>
          )}
        </div>
        {!started ? (
          <button type="button" onClick={onStart} className={`mt-3 w-full rounded-full py-4 text-sm font-semibold text-white transition active:scale-[0.97] active:bg-white/25 ${glass}`}>{hu ? 'Indítás' : 'Start'}</button>
        ) : (
          <div className="relative mt-3 animate-[msgin_.5s_ease]">
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} placeholder={hu ? 'Írj a Muse-odnak…' : 'Message your Muse…'} className={`min-h-[52px] w-full resize-none rounded-full py-3.5 pl-5 pr-16 text-sm text-white outline-none placeholder:text-white/50 ${glass}`} />
            <button type="button" aria-label={hu ? 'Küldés' : 'Send'} onClick={() => { const t = text.trim(); if (!t) return; setText(''); onSend(t) }} className={`absolute bottom-1.5 right-1.5 grid h-10 w-10 place-items-center rounded-full text-white transition active:scale-90 active:bg-white/25 ${glass}`}><Send size={18} /></button>
          </div>
        )}
      </div>
    </div>
  )
}
