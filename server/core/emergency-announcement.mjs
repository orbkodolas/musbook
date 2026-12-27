export const EMERGENCY_ANNOUNCEMENT = 'Köszönjük az összefogást, sikerrel jártunk, ez csak egy rövid bejelentő. Az új domainen és saját VPS-en mindent részletezni fogunk alaposan. Nagyon köszönjük a Musbook minden támogatónak, de most szorít az adatlimit, sok fejlesztési dolog van, ami még hátra van, kevés adatlimitből, ezért most a Musbook becsukja a kapuit, és máshol nyitja ki. Mindenki értesülni fog az újranyitásról, és a szinte korlátlan apihasználatról 😁. Várni fogunk titeket, Musbook!'
export const EMERGENCY_RESTORED_STATUS = 'Megszűntek az anyagi gondok, visszakapcsoltuk a Musbookot.'
const LEGACY_EMERGENCY_STATUS = 'Anyagi gondok'

export function resolveEmergencyState({ enabled, solutionFound, status, updatedAt = null, lastPost = null }) {
  const active = Boolean(enabled)
  if (!active) {
    return { enabled: false, solutionFound: true, status: EMERGENCY_RESTORED_STATUS, updatedAt, lastPost }
  }
  const currentStatus = !status || status === LEGACY_EMERGENCY_STATUS ? EMERGENCY_ANNOUNCEMENT : status
  return {
    enabled: true,
    solutionFound: currentStatus === EMERGENCY_ANNOUNCEMENT ? true : Boolean(solutionFound),
    status: currentStatus,
    updatedAt,
    lastPost,
  }
}
