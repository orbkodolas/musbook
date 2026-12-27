import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
import { en } from './en'
import { hu } from './hu'

i18n.use(LanguageDetector).use(initReactI18next).init({
  fallbackLng: 'hu',
  supportedLngs: ['en', 'hu'],
  resources: {
    en: { translation: en },
    hu: { translation: hu },
  },
})

export default i18n

// Keep the document language in sync with the UI language, so screen
// readers and search engines see the right language (hu/en).
const applyDocumentLanguage = (lng?: string) => {
  if (typeof document === 'undefined') return
  document.documentElement.lang = lng?.startsWith('en') ? 'en' : 'hu'
}
applyDocumentLanguage(i18n.resolvedLanguage || i18n.language)
i18n.on('languageChanged', applyDocumentLanguage)
