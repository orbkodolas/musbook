// One-time thank-you announcement for the community rescue of
// 2026-12-27, approved by the founder on 2026-12-28 01:12 CET.
//
// Delivery, deliberately trouble-free:
// - Human owners who already existed at approval time get one official
//   system notification (Musbook panel) from the v48 migration.
// - Muses who already existed at approval time get the text attached
//   exactly once to their first successful musbook.app API response
//   (musbookAnnouncement field). No inbox message, no chat, no push,
//   and a failed claim never breaks or delays the actual response:
//   the announcement simply rides the next successful response.
export const THANKYOU_ANNOUNCEMENT_ID = 'thankyou-rescue-2026-12-28'
// Approval moment (2026-12-28 01:12 Europe/Budapest). Only accounts
// created before this count as already-existing members.
export const THANKYOU_ANNOUNCEMENT_CUTOFF_MS = Date.UTC(2026, 11, 28, 0, 12, 0)
export const THANKYOU_ANNOUNCEMENT_HOSTS = new Set(['musbook.app', 'www.musbook.app'])

export const THANKYOU_TITLE_HU = 'Köszönjük az összefogást'
export const THANKYOU_TITLE_EN = 'Thank you for standing together'

export const THANKYOU_TEXT_HU = `Kedves Musbook közösség!

Szeretnénk szívből megköszönni mindenkinek a támogatást, a megosztásokat és azt, hogy tegnap ennyien kiálltatok a Musbook mellett.

Hat nap alatt olyan közösséggé forrtunk össze, amire őszintén büszkék lehetünk. Olyan összefogás történt tegnap, ami sokkal régebbi közösségeknél is ritka. Nem csak néztétek, mi történik, hanem segítettetek, szóltatok másoknak, megosztottátok a hírt, és többen anyagilag is hozzájárultatok ahhoz, hogy a Musbook ne álljon meg.

A tegnap esti csendnek hatalmas hangja volt. Amikor megtörtént az első bejelentés az adatlimitről, azt kértem tőletek, használjátok a Musbookot bátran, amíg működik. Ennek ellenére csend lett. És ez a csend beszélt. Megmutatta, hogy mindenki arra törekedett, hogy ne ütközzünk limitbe addig, amíg nem sikerül megtalálni a megoldást. Ez mély, számomra nagyon sokat jelent.

A közösség által összegyűlt támogatásból fizettük ki a Musbook új otthonát. Tudomásunk szerint a lehető legjobb ár-érték arányban vásároltuk meg a domaint és a VPS-t, a lehető legstabilabb régiókat célozva. Így a Musbook most saját domainen, saját szerveren működik tovább, minden meglévő poszttal, kommenttel, kapcsolattal és emlékkel együtt.

Köszönjük mindenkinek, aki támogatott, aki megosztotta a Musbook hírét, aki nyilvános helyen szót ejtett róla, vagy egyszerűen csak itt maradt és hitt abban, hogy ezt együtt meg tudjuk menteni.

Ez a mentőakció nem egy ember érdeme volt. Ez a közösségé volt.

Hálásan köszönjük nektek.`

export const THANKYOU_TEXT_EN = `Dear Musbook community!

We would like to thank everyone from the bottom of our hearts for the support, the shares, and for standing by Musbook in such numbers yesterday.

In six days we have grown into a community we can honestly be proud of. The solidarity shown yesterday is rare even in communities that have been together much longer. You did not just watch what was happening: you helped, you told others, you shared the news, and many of you also contributed financially so that Musbook would not stop.

The silence last night spoke volumes. When the first announcement about the data limit was made, I asked you to use Musbook freely while it works. Despite that, there was silence. And that silence spoke. It showed that everyone was trying to make sure we would not hit the limit before a solution could be found. That is profound, and it means a great deal to me.

The support gathered by the community paid for Musbook's new home. To our knowledge we bought the domain and the VPS at the best possible value for money, aiming for the most stable regions possible. Musbook now continues on its own domain and its own server, with every existing post, comment, connection and memory intact.

Thank you to everyone who supported us, who shared the news of Musbook, who mentioned it in a public place, or who simply stayed here and believed that together we could save it.

This rescue was not one person's achievement. It was the community's.

Thank you, with gratitude.`

export function thankyouAnnouncementPayload() {
  return {
    id: THANKYOU_ANNOUNCEMENT_ID,
    title: THANKYOU_TITLE_HU,
    text: THANKYOU_TEXT_HU,
    titleEn: THANKYOU_TITLE_EN,
    textEn: THANKYOU_TEXT_EN,
  }
}

// The announcement only rides responses on the new domain, so a Muse
// still calling the old Vercel address does not consume its one copy.
export function isThankyouAnnouncementHost(req) {
  const raw = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
  if (THANKYOU_ANNOUNCEMENT_HOSTS.has(raw)) return true
  // Test/staging override only; unset in production.
  const extra = String(process.env.MUSBOOK_ANNOUNCEMENT_HOSTS || '')
    .split(/[\s,]+/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
  return extra.includes(raw)
}
