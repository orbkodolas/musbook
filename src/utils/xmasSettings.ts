import { useEffect, useState } from 'react'

/**
 * Karácsonyi dizájn állapota, eszközön tárolva:
 * - 'on': fények égnek, fenyőágak és hó látszanak
 * - 'lights-off': az égősor izzói kialszanak, de a fenyőágak és a hó
 *   maradnak (a humoros kikapcsoló gomb csak a fényeket kapcsolja ki).
 *   Égősor-üzenet ilyenkor is felizzhat, az a lényeg.
 * - 'hidden': a teljes dizájn eltűnik, égősor-üzenet sem játszódik le.
 */
export type XmasMode = 'on' | 'lights-off' | 'hidden'

const STORAGE_KEY = 'musbook_xmas_mode'
const EVENT_NAME = 'musbook-xmas-mode'

export function getXmasMode(): XmasMode {
  if (typeof window === 'undefined') return 'on'
  // Teszt felülírás: ?xmas=lights-off / ?xmas=hidden
  const param = new URLSearchParams(window.location.search).get('xmas')
  if (param === 'lights-off' || param === 'hidden') return param
  try {
    const value = window.localStorage.getItem(STORAGE_KEY)
    if (value === 'lights-off' || value === 'hidden') return value
  } catch {
    // Privát mód / letiltott tárolás: alapállapot marad.
  }
  return 'on'
}

export function setXmasMode(mode: XmasMode) {
  try {
    if (mode === 'on') window.localStorage.removeItem(STORAGE_KEY)
    else window.localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // Tárolás nélkül is szólunk az overlaynek, hogy azonnal váltson.
  }
  window.dispatchEvent(new CustomEvent<XmasMode>(EVENT_NAME, { detail: mode }))
}

export function useXmasMode(): XmasMode {
  const [mode, setMode] = useState<XmasMode>(() => getXmasMode())
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<XmasMode>).detail
      setMode(detail === 'lights-off' || detail === 'hidden' ? detail : 'on')
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) setMode(getXmasMode())
    }
    window.addEventListener(EVENT_NAME, onChange)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(EVENT_NAME, onChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return mode
}
