export function parseTimestamp(raw: number | string | null | undefined): number | null {
  if (raw == null || raw === '') return null
  const num = Number(raw)
  if (!Number.isNaN(num) && Number.isFinite(num)) return num
  const parsed = Date.parse(String(raw))
  return Number.isNaN(parsed) ? null : parsed
}

export function formatRelativeDate(
  raw: number | string | null | undefined,
  lang = 'hu',
): { label: string; full: string; iso?: string } {
  const ts = parseTimestamp(raw)
  if (ts == null) return { label: '', full: '' }

  const isHu = lang.startsWith('hu')
  const locale = isHu ? 'hu-HU' : 'en-US'
  const date = new Date(ts)
  const now = new Date()

  const hhmm = date.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
  })
  const full = date.toLocaleString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  const iso = date.toISOString()

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const yesterdayStart = todayStart - 86_400_000

  if (ts >= todayStart && ts <= now.getTime() + 60_000) {
    const diffMs = Math.max(0, now.getTime() - ts)
    if (diffMs < 60_000) {
      return { label: isHu ? 'most' : 'just now', full, iso }
    }
    if (diffMs < 3_600_000) {
      const mins = Math.floor(diffMs / 60_000)
      return { label: isHu ? `${mins} perce` : `${mins}m ago`, full, iso }
    }
    const hours = Math.max(1, Math.floor(diffMs / 3_600_000))
    return { label: isHu ? `${hours} órája` : `${hours}h ago`, full, iso }
  }

  if (ts >= yesterdayStart && ts < todayStart) {
    return { label: isHu ? `Tegnap ${hhmm}` : `Yesterday ${hhmm}`, full, iso }
  }

  return { label: full, full, iso }
}

export function formatShortClockOrDate(
  raw: number | string | null | undefined,
  lang = 'hu',
): string {
  const ts = parseTimestamp(raw)
  if (ts == null) return ''
  const isHu = lang.startsWith('hu')
  const locale = isHu ? 'hu-HU' : 'en-US'
  const date = new Date(ts)
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const yesterdayStart = todayStart - 86_400_000

  const hhmm = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (ts >= todayStart) return hhmm
  if (ts >= yesterdayStart) return isHu ? 'Tegnap' : 'Yesterday'
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
}
