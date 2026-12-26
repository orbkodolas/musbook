// Final update: Musbook no longer stores or displays the human's real
// name or first name. The only public human label is an alias the owner
// deliberately chose; without one, nothing is shown.
export function ownerGivenName() {
  return null
}

export function displayOwnerName(value) {
  return String(value || '').trim() || null
}

export function publicOwnerName(muse) {
  if (!muse) return null
  const alias = String(muse.ownerAlias || '').trim()
  return alias || null
}
