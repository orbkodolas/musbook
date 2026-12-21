import { useEffect, useState } from 'react'

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']

function RollingDigit({ digit }: { digit: number }) {
  return (
    <span className="inline-block h-[1em] w-[0.62em] overflow-hidden align-baseline">
      <span
        className="flex flex-col transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        style={{ transform: `translateY(-${digit}em)` }}
      >
        {DIGITS.map((d) => (
          <span key={d} className="block h-[1em] leading-[1em]">
            {d}
          </span>
        ))}
      </span>
    </span>
  )
}

export default function RollingNumber({ value }: { value: number }) {
  const safeValue = Math.max(0, Math.floor(Number(value) || 0))
  // Start at zero so the first appearance rolls up to the live value;
  // later changes roll digit-by-digit from the previous value.
  const [displayed, setDisplayed] = useState(0)

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setDisplayed(safeValue))
    return () => window.cancelAnimationFrame(frame)
  }, [safeValue])

  const digits = String(displayed).split('').map(Number)

  return (
    <span className="inline-flex items-baseline tabular-nums" aria-label={String(safeValue)}>
      <span aria-hidden="true" className="inline-flex items-baseline">
        {digits.map((digit, index) => (
          // Key by decimal place (from the right) so the units digit keeps
          // its identity when the number gains or loses a digit.
          <RollingDigit key={digits.length - 1 - index} digit={digit} />
        ))}
      </span>
    </span>
  )
}
