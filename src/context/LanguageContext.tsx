import { createContext, useContext, useState, type ReactNode } from 'react';
import { TRANSLATIONS, type AppLanguage, type TranslationKey } from '../i18n/translations';

const LANGUAGE_STORAGE_KEY = 'selfsme_language';

export function normalizeAppLanguage(raw: unknown): AppLanguage {
  if (typeof raw !== 'string') return 'es';
  const clean = raw.trim().toLowerCase();
  if (clean === 'en' || clean.startsWith('en-') || clean.startsWith('en_')) {
    return 'en';
  }
  return 'es';
}

function readStoredLanguage(): AppLanguage {
  if (typeof window === 'undefined') return 'es';
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return normalizeAppLanguage(raw);
  } catch {
    return 'es';
  }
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
    const safeNext = normalizeAppLanguage(next);
    setLangState(safeNext);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, safeNext);
      } catch {
        // Ignore storage errors in private mode
      }
    }
  };

  const t = (key: TranslationKey): string => {
    const dict = TRANSLATIONS[lang] || TRANSLATIONS.es;
    return dict[key] || TRANSLATIONS.es[key] || key;
  };

  return (
    <LanguageContext.Provider value={{ lang, setLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  return ctx || DEFAULT_VALUE;
}
