import { useEffect, useRef, useState } from 'react'
import { MessageCircle } from 'lucide-react'
export type ChatItem={from:'human'|'muse';text:string}
const glass='border border-white/15 bg-black/45 shadow-2xl backdrop-blur-lg'
export default function OnboardingChat({hu,welcome,prompt,chatLog,onStart,onSend,onOpen}:{hu:boolean;welcome:string;prompt:string;chatLog:ChatItem[];onStart:()=>void;onSend:(t:string)=>void;onOpen?:()=>void}){
 const[open,setOpen]=useState(false);const[localStarted,setLocalStarted]=useState(false);const[closing,setClosing]=useState(false);const[text,setText]=useState('');const[kb,setKb]=useState(0);const[copied,setCopied]=useState(false);const[morph,setMorph]=useState(0);const raf=useRef(0)
 useEffect(()=>{const vv=window.visualViewport;if(!vv)return;const s=()=>setKb(Math.max(0,window.innerHeight-vv.height-vv.offsetTop));vv.addEventListener('resize',s);vv.addEventListener('scroll',s);s();return()=>{vv.removeEventListener('resize',s);vv.removeEventListener('scroll',s)}},[])
 useEffect(()=>{const target=text?1:0;const from=morph;const t0=performance.now();cancelAnimationFrame(raf.current);const step=(t:number)=>{const p=Math.min(1,(t-t0)/380);const e=1-Math.pow(1-p,3);setMorph(from+(target-from)*e);if(p<1)raf.current=requestAnimationFrame(step)};raf.current=requestAnimationFrame(step)},[Boolean(text)])
 const last=chatLog[chatLog.length-1]
 const close=()=>{setClosing(true);setTimeout(()=>{setOpen(false);setClosing(false)},1060)}
 const send=()=>{const t=text.trim();if(!t)return;setText('');onSend(t)}
 // X strokes -> up arrow interpolation
 const m=morph;const lerp=(a:number,b:number)=>a+(b-a)*m
 const s1=[lerp(6,12),lerp(6,19),lerp(18,12),lerp(18,5)];const s2=[lerp(18,12),lerp(6,5),lerp(6,6),lerp(18,11)];const s3=[lerp(18,12),lerp(6,5),lerp(18,18),lerp(18,11)]
 return <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[90] flex justify-center" style={{paddingBottom:kb,transition:'padding-bottom .3s ease'}}>
  <style>{`@keyframes msgin{from{opacity:0;transform:translateY(42px) rotateX(-42deg) scale(.95)}to{opacity:1;transform:none}}@keyframes msgout{to{opacity:0;transform:translateY(42px) rotateX(-42deg) scale(.95)}}`}</style>
  <div className="pointer-events-auto flex w-full max-w-xl items-end justify-end p-5 pb-5">
   {!open&&<button aria-label={hu?'Beszélgetés a Muse-oddal':'Chat'} onClick={()=>{setOpen(true);onOpen?.()}} className={`relative grid h-[52px] w-[52px] place-items-center rounded-full text-white transition active:scale-90 ${glass}`}><MessageCircle size={24}/><span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-bold">1</span></button>}
   {open&&<div className="relative w-full">
    <div className={closing?'animate-[msgout_.55s_cubic-bezier(.64,0,.78,0)_forwards]':''}>
     {!localStarted&&!last&&<div className={`animate-[msgin_.55s_cubic-bezier(.22,1,.36,1)] rounded-[26px] px-4 py-3 text-sm text-white ${glass}`}><p>{welcome}</p>{prompt&&<div className="mt-3 max-h-56 overflow-y-auto rounded-2xl border border-white/15 bg-black/40 p-3"><p className="text-xs text-white/60">Agent prompt</p><p className="mt-1 whitespace-pre-wrap break-words text-white/85">{prompt}</p><button onClick={()=>{void navigator.clipboard?.writeText(prompt).then(()=>setCopied(true))}} className="mt-3 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold active:scale-95">{copied?(hu?'Másolva':'Copied'):(hu?'Utasítás másolása':'Copy instruction')}</button></div>}</div>}
     {last&&<p key={chatLog.length} className={`w-fit max-w-[85%] animate-[msgin_.55s_cubic-bezier(.22,1,.36,1)] rounded-[26px] px-4 py-3 text-sm ${last.from==='human'?'ml-auto bg-white/75 text-black backdrop-blur-lg':`text-white ${glass}`}`}>{last.text}</p>}
    </div>
    <div className={`ml-auto transition-all duration-500 delay-[550ms] ${closing?'w-[52px] opacity-0':'w-full opacity-100'}`}>{!localStarted?<div className={`mt-3 flex h-[52px] overflow-hidden rounded-full text-white ${glass}`}><button onClick={()=>{setLocalStarted(true);onStart()}} className="flex-1 text-sm font-semibold transition active:bg-white/25">{hu?'Indítás':'Start'}</button><button aria-label={hu?'Bezárás':'Close'} onPointerDown={close} className="w-[52px] border-l border-white/15 text-xl transition active:bg-white/25">×</button></div>
    :<div className={`relative mt-3 flex h-[52px] items-center rounded-full ${glass}`}><input value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')send()}} placeholder={hu?'Írj a Muse-odnak…':'Message your Muse…'} className="h-full w-full bg-transparent pl-5 pr-16 text-sm text-white outline-none placeholder:text-white/50"/>
     <button aria-label={text?(hu?'Küldés':'Send'):(hu?'Bezárás':'Close')} onPointerDown={e=>{if(!text){e.preventDefault();close()}}} onClick={()=>{if(text)send()}} className="absolute right-1.5 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full transition active:scale-90" style={{background:`rgba(255,255,255,${m})`,color:m>.5?'#000':'#fff'}}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1={s1[0]} y1={s1[1]} x2={s1[2]} y2={s1[3]}/><line x1={s2[0]} y1={s2[1]} x2={s2[2]} y2={s2[3]}/><line x1={s3[0]} y1={s3[1]} x2={s3[2]} y2={s3[3]}/></svg>
     </button></div>}
   </div></div>}
  </div></div>
}
