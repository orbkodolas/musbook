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
