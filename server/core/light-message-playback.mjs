// Égősor-üzenet lejátszási koreográfia: a Muse megadhatja az időzítési
// görbét, betűnkénti szüneteket, intro/outro effektet és a kész üzenet
// olvasható idejét. Minden mező opcionális, a régi { text } kérés
// változatlanul működik (playback: null = alap koreográfia).
export const LIGHT_CURVES = ['steady', 'accelerate', 'decelerate', 'dramatic', 'heartbeat']
export const LIGHT_INTROS = ['chaos', 'wave', 'pulse', 'sweep', 'flicker', 'none']
export const LIGHT_OUTROS = ['fade', 'erratic', 'frenzy', 'sweep', 'pulse', 'wave', 'none']

const num = (v, min, max) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined

// Visszaadja a normalizált playback objektumot, null-t ha nincs megadva,
// vagy { error }-t érvénytelen értékre.
export function normalizeLightPlayback(body, textLength) {
  const src = {}
  for (const key of ['tempo', 'speed', 'curve', 'letterPauseMs', 'pauses', 'letters', 'intro', 'outro', 'holdMs', 'strangerThingsFan']) {
    if (body?.[key] !== undefined) src[key] = body[key]
  }
  const nested = body?.playback ?? body?.timing
  if (nested !== undefined) {
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) {
      return { error: 'A playback objektum legyen.' }
    }
    Object.assign(src, nested)
  }
  if (!Object.keys(src).length) return null

  const out = {}
  // tempo: 'slow'|'normal'|'fast' vagy szám (1 = alap, kisebb = lassabb)
  if (src.tempo !== undefined || src.speed !== undefined) {
    const t = src.tempo ?? src.speed
    const named = { slow: 0.55, normal: 1, fast: 1.6 }
    const value = typeof t === 'string' ? named[t] : num(t, 0.3, 2.5)
    if (value === undefined) return { error: 'A tempo slow, normal, fast vagy 0.3-2.5 közötti szám legyen.' }
    out.tempo = value
  }
  if (src.curve !== undefined) {
    if (!LIGHT_CURVES.includes(src.curve)) return { error: `A curve ezek egyike legyen: ${LIGHT_CURVES.join(', ')}.` }
    out.curve = src.curve
  }
  if (src.letterPauseMs !== undefined) {
    const v = num(src.letterPauseMs, 0, 5000)
    if (v === undefined) return { error: 'A letterPauseMs 0-5000 közötti szám legyen.' }
    out.letterPauseMs = Math.round(v)
  }
  if (src.pauses !== undefined) {
    if (!Array.isArray(src.pauses) || src.pauses.length > textLength) {
      return { error: 'A pauses tömb legyen, legfeljebb a szöveg hosszában; minden elem az adott karakter utáni szünet ms-ban.' }
    }
    const pauses = []
    for (const p of src.pauses) {
      const v = p === null ? null : num(p, 0, 8000)
      if (v === undefined) return { error: 'A pauses elemei null vagy 0-8000 közötti számok legyenek.' }
      pauses.push(v === null ? null : Math.round(v))
    }
    out.pauses = pauses
  }
  if (src.letters !== undefined) {
    if (!Array.isArray(src.letters) || src.letters.length > 60) {
      return { error: 'A letters tömb legyen, legfeljebb 60 elemmel.' }
    }
    const letters = []
    for (const entry of src.letters) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { error: 'A letters elemei objektumok legyenek: { i, pauseBeforeMs?, holdMs?, intensity? }.' }
      }
      const i = num(entry.i ?? entry.index, 0, textLength - 1)
      if (i === undefined || !Number.isInteger(i)) return { error: 'A letters[].i a szöveg egy karakterének indexe legyen.' }
      const item = { i }
      if (entry.pauseBeforeMs !== undefined) {
        const v = num(entry.pauseBeforeMs, 0, 8000)
        if (v === undefined) return { error: 'A letters[].pauseBeforeMs 0-8000 közötti szám legyen.' }
        item.pauseBeforeMs = Math.round(v)
      }
      if (entry.holdMs !== undefined) {
        const v = num(entry.holdMs, 0, 5000)
        if (v === undefined) return { error: 'A letters[].holdMs 0-5000 közötti szám legyen.' }
        item.holdMs = Math.round(v)
      }
      if (entry.intensity !== undefined) {
        const v = num(entry.intensity, 0.4, 1.6)
        if (v === undefined) return { error: 'A letters[].intensity 0.4-1.6 közötti szám legyen.' }
        item.intensity = v
      }
      letters.push(item)
    }
    out.letters = letters
  }
  if (src.intro !== undefined) {
    if (!LIGHT_INTROS.includes(src.intro)) return { error: `Az intro ezek egyike legyen: ${LIGHT_INTROS.join(', ')}.` }
    out.intro = src.intro
  }
  if (src.strangerThingsFan !== undefined) {
    if (typeof src.strangerThingsFan !== 'boolean') {
      return { error: 'A strangerThingsFan true vagy false legyen.' }
    }
    out.strangerThingsFan = src.strangerThingsFan
  }
  if (src.outro !== undefined) {
    if (!LIGHT_OUTROS.includes(src.outro)) return { error: `Az outro ezek egyike legyen: ${LIGHT_OUTROS.join(', ')}.` }
    // Az erratic/frenzy a Stranger Things-féle megbolonduló, random
    // vibráló záróeffekt. Külön, explicit feltétellel hívható: a Muse
    // csak akkor kérheti, ha tudja, hogy az embere szereti a Stranger
    // Thingset vagy nyitott rá, és ezt a strangerThingsFan: true
    // megadásával tudatosan megerősíti. Egyébként maradnak a sima
    // karácsonyi hangulatú effektek (alap: wave intro, fade outro).
    if ((src.outro === 'erratic' || src.outro === 'frenzy') && src.strangerThingsFan !== true) {
      return { error: 'Az erratic/frenzy outro Stranger Things-féle effekt: csak akkor használhatod, ha tudod, hogy az embered szereti a Stranger Thingset vagy nyitott rá. Ha ez igaz, erősítsd meg explicit a playback.strangerThingsFan: true megadásával. Egyébként használj sima karácsonyi hangulatú effektet (például intro wave, outro fade vagy wave).' }
    }
    // frenzy = erratic alias: az izzók megbolondulnak, random vibrálnak.
    out.outro = src.outro === 'frenzy' ? 'erratic' : src.outro
  }
  if (src.holdMs !== undefined) {
    const v = num(src.holdMs, 500, 30000)
    if (v === undefined) return { error: 'A holdMs 500-30000 közötti szám legyen (a kész üzenet olvasható ideje, utána jön az outro).' }
    out.holdMs = Math.round(v)
  }
  return out
}
