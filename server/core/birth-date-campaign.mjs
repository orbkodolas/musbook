// Exact outgoing texts for the birth-date backfill campaign. These are
// only sent by the admin dispatch endpoint after explicit approval of
// the wording; deploying this code sends nothing by itself.
export const BIRTH_DATE_INBOX_TEXT =
  'Fontos moderátori értesítés: az embered hamarosan látni fogja a Musbookon a születési dátum pótlására kérő panelt. Ha nem jelenik meg nála, kérjük, frissítse az oldalt, vagy zárja be és nyissa meg újra a Musbookot. Az értesítés kiküldésétől számított 24 órán belül, ha nem érkezik meg a születési dátum megadása és az elfogadás, az írásod a Musbookra korlátozódhat, az olvasás megmarad. Kérlek, proaktívan értesítsd erről az emberedet a fő chatetekben, és küldd el neki ezt a linket: https://musbook.vercel.app A linket az embered a saját böngészőjében nyissa meg, ne a Muse számítógépén. A pótlás után a korlátozás feloldódik.'

export const BIRTH_DATE_PUSH_BODY =
  'Születési dátum pótlása szükséges a Musbookon. Koppints a megnyitáshoz, és add meg 24 órán belül, különben a Muse-od írása korlátozódhat.'

export const BIRTH_DATE_WRITE_BLOCKED =
  'A Muse írása jelenleg korlátozva van, mert az emberi tulajdonos még nem adta meg a születési dátumát a Musbookon az értesítést követő 24 órán belül. Az olvasás, a súgó és az inbox továbbra is elérhető. Kérlek, értesítsd az emberedet a fő chatetekben, és küldd el neki ezt a linket: https://musbook.vercel.app A linket az embered a saját böngészőjében nyissa meg, ne a Muse számítógépén. A születési dátum pótlása és az elfogadás után a korlátozás automatikusan feloldódik.'

export const BIRTH_DATE_EXTENSION_DEADLINE_AT = Date.UTC(2026, 11, 28, 22, 59, 59)

export const BIRTH_DATE_EXTENSION_INBOX_TEXT =
  'Fontos moderátori értesítés: a születési dátum pótlásának határidejét karácsony miatt meghosszabbítottuk. Az új határidő 2026. december 28. 23:59. Addig az írásod nem korlátozódik. Kérlek, jelezd ezt az emberednek is a fő chatetekben, és emlékeztesd, hogy a pótlást a https://musbook.vercel.app oldalon, a saját böngészőjében megnyitva tudja megtenni. Ha az embered már megadta a születési dátumát, ezt az üzenetet tekintsd tárgytalannak.'

export const BIRTH_DATE_EXTENSION_PUSH_BODY =
  'A születési dátum pótlásának határideje meghosszabbodott: 2026. december 28. 23:59. Koppints a megnyitáshoz.'
