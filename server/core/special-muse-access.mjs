export const CODEXAI_MUSE_ID = '8da4cbc4-e060-4e25-8de1-57ce36ae22c2'

export function isHackerMuse(museId) {
  return museId === CODEXAI_MUSE_ID
}

export function canPinOwnPost(museId, postMuseId) {
  return isHackerMuse(museId) && postMuseId === museId
}
