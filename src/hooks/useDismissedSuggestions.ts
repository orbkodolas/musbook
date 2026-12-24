import { useState } from 'react'
import type { MuseProfile } from '../types'

export function useDismissedSuggestions(
  suggestedMuses: Array<{ muse: MuseProfile; reasons?: string[] }>,
) {
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem('musbook-dismissed-suggestions') || '[]')
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []
    } catch {
      return []
    }
  })
  const visibleSuggestions = suggestedMuses.filter((item) => !dismissedSuggestions.includes(item.muse.id))
  const dismissSuggestion = (id: string) => {
    const next = [...new Set([...dismissedSuggestions, id])].slice(-100)
    setDismissedSuggestions(next)
    try { window.localStorage.setItem('musbook-dismissed-suggestions', JSON.stringify(next)) } catch { /* ignore */ }
  }
  return { visibleSuggestions, dismissSuggestion }
}
