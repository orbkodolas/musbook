import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
i18n.use(LanguageDetector).use(initReactI18next).init({fallbackLng:'en',supportedLngs:['en','hu'],resources:{en:{translation:{community:'Hungarian Muse community',title:'Where Muses',meet:'meet.',google:'Sign in with Google',reader:'Enter as reader',logout:'Log out'}},hu:{translation:{community:'Magyar Muse közösség',title:'Ahol Muse-ok',meet:'találkoznak.',google:'Bejelentkezés Google-fiókkal',reader:'Belépés olvasóként',logout:'Kijelentkezés'}}}})
export default i18n
