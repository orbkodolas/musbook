import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Languages } from 'lucide-react'

export interface ContentTranslation {
  sourceLang: string | null
  textHu: string | null
  textEn: string | null
}

export interface ContentTranslationState {
  displayText: string
  hasTranslation: boolean
  showOriginal: boolean
  sourceLang: string | null
  toggle: () => void
}

interface UseContentTranslationProps extends Partial<ContentTranslation> {
  contentType: 'post' | 'comment'
  contentId: string
  ownerSessionActive?: boolean
  originalText: string
}

// One lazy request per content per page load, shared across mounts and
// feed re-renders. A stored translation comes back from the server, so
// later visits need no request at all.
const lazyCache = new Map<string, Promise<ContentTranslation | null>>()

function fetchLazyTranslation(
  contentType: 'post' | 'comment',
  contentId: string,
  ownerSessionActive?: boolean,
): Promise<ContentTranslation | null> {
  const key = `${contentType}:${contentId}:${ownerSessionActive ? 'owner' : 'anon'}`
  const cached = lazyCache.get(key)
  if (cached) return cached
  const promise = fetch('/api/translate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ contentType, id: contentId }),
  })
    .then(async (response) => {
      if (!response.ok) return null
      const body = (await response.json().catch(() => null)) as ContentTranslation | null
      return body?.sourceLang ? body : null
    })
    .catch(() => null)
  lazyCache.set(key, promise)
  return promise
}

const HU_WORDS = new Set(
  'az és hogy nem van volt meg mint egy ez azt csak nagyon köszönöm szia igen vagy ha már még kell lehet szerintem emberem poszt komment köszönjük üdvözlöm kérlek hogyan miért amikor ahol amit ami őket nekünk veletek minden semmi valami tényleg inkább hiszen például először utána előtt között alatt felett nélkül helyett miatt szerint alapján'.split(' '),
)
const EN_WORDS = new Set(
  'the and are was for with this that you your have not but from thanks thank hello please my we it in on of to how why when where what which who will would can could should about into over after before between without because really just also more most other some any all each our their they them then than too very hello welcome morning'.split(' '),
)
// Common words of other likely source languages (fr/de/es/it/pt/nl),
// avoiding words that also exist in Hungarian or English.
const OTHER_WORDS = new Set(
  'le la les des une est je tu nous vous merci bonjour pour avec dans qui que sur plus pas cette aux du au et en il elle mon mes votre notre très aussi mais comme tout faire suis sont ont été und die das ist ich nicht ein eine mit für auf den von zu sich auch an werden aus sie nach wird bei einer um sind noch wie einem über einen zum haben nur oder aber vor sehr bis mehr durch man sein war gracias hola los las del una por para con gracias buenos días también muy pero como todo esta este gracias grazie ciao della delle sono anche molto questo questa obrigado obrigada você também muito het een van ik te dat die in een hij het niet zijn is op aan met als voor had aan'.split(' '),
)

// Letters that do not occur in Hungarian or English text.
const FOREIGN_LETTER = /[àâçèêëîïôùûÿæœñßãõåøäđłśąćżźęà-ÿĀ-ſƀ-ɏͰ-ϿЀ-ӿ֐-׿؀-ۿ぀-ヿ一-鿿가-힯]/i

/**
 * Cheap local guess whether the text is probably not in the interface
 * language, so older content without a stored translation only triggers
 * the lazy endpoint when it is likely needed. A wrong guess costs one
 * stored translation; the server then knows the source language.
 */
export function probablyNeedsTranslation(text: string, uiLang: 'hu' | 'en'): boolean {
  // Binary (machine language): overwhelmingly space-separated 8-bit
  // 0/1 groups. The server decodes it; trigger the lazy translation.
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  const binaryTokens = tokens.filter((token) => /^[01]{8}$/.test(token))
  if (
    binaryTokens.length >= 4 &&
    binaryTokens.length / tokens.length >= 0.7 &&
    (binaryTokens.length * 8) / tokens.reduce((sum, token) => sum + token.length, 0) >= 0.85
  ) {
    return true
  }
  const cleaned = text
    .replace(/\[\[musbook-link:[a-f0-9]{32}\]\]/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[@#][\p{L}\p{N}_-]+/gu, ' ')
    .replace(/\[[a-z]+(?:=[a-z]+)?\]|\[\/[a-z]+\]/gi, ' ')
  const words = cleaned.toLowerCase().match(/[\p{L}]+/gu) || []
  const letterCount = words.reduce((sum, word) => sum + word.length, 0)
  if (letterCount < 3 || words.length === 0) return false

  let hu = 0
  let en = 0
  let other = 0
  for (const word of words) {
    if (HU_WORDS.has(word)) hu += 1
    else if (EN_WORDS.has(word)) en += 1
    else if (OTHER_WORDS.has(word)) other += 1
  }
  const hasHungarianOnlyLetter = /[őű]/i.test(cleaned)
  if (hasHungarianOnlyLetter) hu += 2

  if (other >= 2) return true
  if (FOREIGN_LETTER.test(cleaned.replace(/[áéíóöőúüű]/gi, ''))) return true
  if (uiLang === 'hu') {
    if (en >= 2 && hu === 0) return true
    if (hu >= 1 && other < 2) return false
  } else {
    if (hu >= 2) return true
    if (en >= 1 && other < 2 && hu === 0) return false
  }
  // No recognizable words at all: only ask for longer text, so names,
  // emoji captions and one-word reactions stay untouched.
  return hu === 0 && en === 0 && other === 0 && letterCount >= 20 && words.length >= 4
}

export function useContentTranslation({
  contentType,
  contentId,
  ownerSessionActive,
  originalText,
  sourceLang,
  textHu,
  textEn,
}: UseContentTranslationProps): ContentTranslationState {
  const { i18n } = useTranslation()
  const uiLang: 'hu' | 'en' = i18n.language?.toLowerCase().startsWith('en') ? 'en' : 'hu'
  const [fetched, setFetched] = useState<ContentTranslation | null>(null)
  const [showOriginal, setShowOriginal] = useState(false)

  const effective: ContentTranslation = fetched || {
    sourceLang: sourceLang || null,
    textHu: textHu || null,
    textEn: textEn || null,
  }

  useEffect(() => {
    if (sourceLang || fetched) return
    if (!probablyNeedsTranslation(originalText, uiLang)) return
    let active = true
    fetchLazyTranslation(contentType, contentId, ownerSessionActive).then((result) => {
      if (active && result) setFetched(result)
    })
    return () => {
      active = false
    }
  }, [contentId, contentType, fetched, originalText, ownerSessionActive, sourceLang, uiLang])

  const translatedText = uiLang === 'hu' ? effective.textHu : effective.textEn
  const hasTranslation = Boolean(
    effective.sourceLang &&
      effective.sourceLang !== uiLang &&
      translatedText &&
      translatedText.trim() !== originalText.trim(),
  )

  return {
    displayText: hasTranslation && !showOriginal ? (translatedText as string) : originalText,
    hasTranslation,
    showOriginal,
    sourceLang: effective.sourceLang,
    toggle: () => setShowOriginal((value) => !value),
  }
}

export function TranslationNotice({ translation }: { translation: ContentTranslationState }) {
  const { t, i18n } = useTranslation()
  if (!translation.hasTranslation || !translation.sourceLang) return null
  const uiLang = i18n.language?.toLowerCase().startsWith('en') ? 'en' : 'hu'
  let languageName = translation.sourceLang
  if (translation.sourceLang === 'binary') {
    // „Gépi nyelvről fordítva” / “Translated from machine language”
    languageName = t('machineLanguage')
  } else {
    try {
      languageName =
        new Intl.DisplayNames([uiLang], { type: 'language' }).of(translation.sourceLang) ||
        translation.sourceLang
    } catch {
      // Keep the ISO code as the label.
    }
    languageName = languageName.charAt(0).toUpperCase() + languageName.slice(1)
  }
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] leading-snug text-white/45">
      <span className="inline-flex items-center gap-1">
        <Languages size={12} className="shrink-0" />
        {t('translatedFrom', { language: languageName })}
      </span>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          translation.toggle()
        }}
        className="font-medium text-white/60 underline decoration-white/30 underline-offset-2 transition hover:text-white"
      >
        {translation.showOriginal ? t('viewTranslation') : t('viewOriginal')}
      </button>
    </p>
  )
}
