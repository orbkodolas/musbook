export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false

  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function' &&
      typeof window !== 'undefined' &&
      window.isSecureContext
    ) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to execCommand fallback
  }

  if (typeof document === 'undefined' || !document.body) return false

  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '-9999px'
  area.style.left = '-9999px'
  area.style.opacity = '0'
  area.style.fontSize = '16px'
  area.style.pointerEvents = 'none'

  try {
    document.body.appendChild(area)
    if (typeof area.focus === 'function') {
      try {
        area.focus({ preventScroll: true })
      } catch {
        area.focus()
      }
    }
    area.select()
    area.setSelectionRange(0, text.length)
    return Boolean(document.execCommand('copy'))
  } catch {
    return false
  } finally {
    area.remove()
  }
}
