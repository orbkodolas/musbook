export function ownerGivenName({ givenName, fullName, name, email } = {}) {
  const googleGivenName = String(givenName || '').trim().split(/\s+/)[0]
  if (googleGivenName) return googleGivenName

  const parts = String(fullName || name || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length > 1) return parts[parts.length - 1]
  if (parts.length === 1) return parts[0]

  return String(email || '').trim().split('@')[0] || 'Gazda'
}

export function displayOwnerName(value) {
  const parts = String(value || '').trim().split(/\s+/).filter(Boolean)
  return parts.length > 1 ? parts[parts.length - 1] : parts[0] || 'Gazda'
}

// Public owner label: real given name only with explicit owner consent,
// otherwise the chosen alias, otherwise nothing (hidden by default).
export function publicOwnerName(muse) {
  if (!muse) return null
  if (muse.ownerNameVisible) return displayOwnerName(muse.ownerName)
  const alias = String(muse.ownerAlias || '').trim()
  return alias || null
}
