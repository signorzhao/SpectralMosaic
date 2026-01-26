/**
 * 国际化状态管理
 */

import { create } from 'zustand'
import { translations, Language } from '../i18n/translations'

interface I18nState {
  language: Language
  setLanguage: (lang: Language) => void
  t: (key: string) => string
}

export const useI18nStore = create<I18nState>((set, get) => ({
  language: 'zh',
  
  setLanguage: (lang: Language) => set({ language: lang }),
  
  t: (key: string): string => {
    const { language } = get()
    const dict = translations[language]
    return dict[key] || key
  },
}))
