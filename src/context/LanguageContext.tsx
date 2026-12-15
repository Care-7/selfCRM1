import { createContext, useContext, useState, type ReactNode } from 'react';
import { TRANSLATIONS, type AppLanguage, type TranslationKey } from '../i18n/translations';

const LANGUAGE_STORAGE_KEY = 'selfsme_language';

function readStoredLanguage(): AppLanguage {
  if (typeof window === 'undefined') return 'es';
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (raw === 'en' || raw === 'es') return raw;
  } catch {
    // Ignore storage errors in private mode / tests
  }
  return 'es';
}

interface LanguageContextValue {
  lang: AppLanguage;
  setLang: (next: AppLanguage) => void;
  t: (key: TranslationKey) => string;
}

const DEFAULT_VALUE: LanguageContextValue = {
  lang: 'es',
  setLang: () => {},
  t: (key: TranslationKey) => TRANSLATIONS.es[key] || key,
};

const LanguageContext = createContext<LanguageContextValue>(DEFAULT_VALUE);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<AppLanguage>(() => readStoredLanguage());

  const setLang = (next: AppLanguage) => {
    setLangState(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
    }
  };

  const t = (key: TranslationKey): string => {
    return TRANSLATIONS[lang]?.[key] || TRANSLATIONS.es[key] || key;
  };

  return (
    <LanguageContext.Provider value={{ lang, setLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}
