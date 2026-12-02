import idMessages from './id.json';
import enMessages from './en.json';

export const DEFAULT_LOCALE = 'id' as const;
export const SUPPORTED_LOCALES = ['id', 'en'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];
export type MessageKey = keyof typeof idMessages;
export type MessageCatalog = Record<MessageKey, string>;
export type TranslateParams = Record<string, string | number>;

const CATALOGS: Record<Locale, MessageCatalog> = {
  id: idMessages,
  en: enMessages,
};

const INTERPOLATION_RE = /\{([a-zA-Z0-9_]+)\}/g;

/** Type guard for supported UI locales (`id` or `en`). */
export function isLocale(value: unknown): value is Locale {
  return value === 'id' || value === 'en';
}

/** Resolves an untrusted locale string to a supported locale, defaulting to Indonesian (`id`). */
export function resolveLocale(input?: string | null): Locale {
  if (!input) {
    return DEFAULT_LOCALE;
  }
  const normalized = input.trim().toLowerCase();
  if (normalized === 'en' || normalized.startsWith('en-')) {
    return 'en';
  }
  return DEFAULT_LOCALE;
}

/** Returns the alternate locale for language-switch controls. */
export function getAlternateLocale(locale: Locale): Locale {
  return locale === 'id' ? 'en' : 'id';
}

/** Returns the full message catalog for a locale. */
export function getMessages(locale: Locale): MessageCatalog {
  return CATALOGS[locale];
}

/** Looks up a message key and safely interpolates `{param}` placeholders as plain text. */
export function t(locale: Locale, key: MessageKey, params?: TranslateParams): string {
  const template = CATALOGS[locale][key];
  if (!params) {
    return template;
  }
  return template.replace(INTERPOLATION_RE, (fullMatch, token: string) => {
    const replacement = params[token];
    return replacement === undefined ? fullMatch : String(replacement);
  });
}

/** Creates a bound translator function for a given locale. */
export function createTranslator(
  locale: Locale,
): (key: MessageKey, params?: TranslateParams) => string {
  return (key, params) => t(locale, key, params);
}
