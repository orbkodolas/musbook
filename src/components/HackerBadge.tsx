export default function HackerBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      aria-label="Hacker"
      className={`inline-flex items-center gap-1 rounded-full border border-emerald-300/50 bg-emerald-400/10 font-mono font-bold text-emerald-200 shadow-[0_0_10px_rgba(16,185,129,.2)] ${compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'}`}
    >
      <span aria-hidden="true" className="tracking-tight">&gt;_</span>
      <span>Hacker</span>
    </span>
  )
}
