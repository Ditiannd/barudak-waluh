import { describe, expect, it } from 'vitest';
import { Linter } from 'eslint';
import {
  DEFAULT_LOCALE,
  createTranslator,
  getAlternateLocale,
  getMessages,
  isLocale,
  resolveLocale,
  t,
  type MessageKey,
} from '../../apps/web/src/i18n';
import barudakI18nPlugin from '../../scripts/eslint-plugin-i18n.mjs';

const BRACKET_PLACEHOLDER_RE = /\[[A-Z][A-Z0-9 _-]{2,}\]/;
const PREVIEW_ONLY_RE = /\b(preview only|contoh balasan|data di preview ini contoh)\b/i;
const PLACEHOLDER_TOKEN_RE = /\{([a-zA-Z0-9_]+)\}/g;

function extractTokens(template: string): string[] {
  return Array.from(template.matchAll(PLACEHOLDER_TOKEN_RE), (match) => match[1] ?? '').sort();
}

describe('i18n catalogs and translator (T-013 / N4)', () => {
  it('maintains exact key and interpolation parity between id and en with zero placeholders or demo copy', () => {
    const idCatalog = getMessages('id');
    const enCatalog = getMessages('en');
    const idKeys = Object.keys(idCatalog).sort() as MessageKey[];
    const enKeys = Object.keys(enCatalog).sort() as MessageKey[];

    expect(idKeys).toEqual(enKeys);
    expect(idKeys.length).toBeGreaterThan(40);

    for (const key of idKeys) {
      const idVal = idCatalog[key];
      const enVal = enCatalog[key];
      expect(idVal.trim().length, `Empty id value for ${key}`).toBeGreaterThan(0);
      expect(enVal.trim().length, `Empty en value for ${key}`).toBeGreaterThan(0);
      expect(BRACKET_PLACEHOLDER_RE.test(idVal), `Bracket placeholder in id.${key}`).toBe(false);
      expect(BRACKET_PLACEHOLDER_RE.test(enVal), `Bracket placeholder in en.${key}`).toBe(false);
      expect(PREVIEW_ONLY_RE.test(idVal), `Preview-only string in id.${key}`).toBe(false);
      expect(PREVIEW_ONLY_RE.test(enVal), `Preview-only string in en.${key}`).toBe(false);
      expect(extractTokens(idVal), `Interpolation mismatch for ${key}`).toEqual(
        extractTokens(enVal),
      );
    }
  });

  it('defaults to Indonesian, resolves locales safely, and interpolates parameters', () => {
    expect(DEFAULT_LOCALE).toBe('id');
    expect(isLocale('id')).toBe(true);
    expect(isLocale('en')).toBe(true);
    expect(isLocale('fr')).toBe(false);

    expect(resolveLocale(undefined)).toBe('id');
    expect(resolveLocale('id-ID')).toBe('id');
    expect(resolveLocale('en')).toBe('en');
    expect(resolveLocale('en-US')).toBe('en');
    expect(resolveLocale('ja-JP')).toBe('id');
    expect(getAlternateLocale('id')).toBe('en');
    expect(getAlternateLocale('en')).toBe('id');

    expect(t('id', 'hero.onlineLine', { n: 12 })).toBe('12 orang online sekarang');
    expect(t('en', 'hero.onlineLine', { n: 12 })).toBe('12 people online now');

    const tr = createTranslator('id');
    expect(tr('live.playing', { game: 'VALORANT' })).toBe('Main VALORANT');
    expect(tr('state.outdated', { n: 5 })).toBe('Terakhir diperbarui 5 menit lalu');
  });

  it('blocks hard-coded UI text and translatable attributes via barudak-i18n/no-hardcoded-strings', () => {
    const linter = new Linter({ configType: 'flat' });
    const config = [
      {
        languageOptions: {
          ecmaVersion: 2022,
          sourceType: 'module' as const,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: {
          'barudak-i18n': barudakI18nPlugin,
        },
        rules: {
          'barudak-i18n/no-hardcoded-strings': 'error' as const,
        },
      },
    ];

    const badJsx = `
      export function Sample() {
        return (
          <section aria-label="Status server">
            <h2>Halo dunia</h2>
            <input placeholder="Tulis pesan" />
            <img src="/logo.png" alt="Logo server" />
          </section>
        );
      }
    `;
    const badResults = linter.verify(badJsx, config);
    expect(badResults).toHaveLength(4);
    expect(badResults.every((msg) => msg.ruleId === 'barudak-i18n/no-hardcoded-strings')).toBe(
      true,
    );

    const goodJsx = `
      export function Sample({ t, extra }) {
        return (
          <section aria-label={t('live.sectionLabel')}>
            <h2>{t('live.heading')}</h2>
            <input placeholder={t('ask.inputPlaceholder')} />
            <img src="/logo.png" alt="" />
            <span>+{extra}</span>
            <span>·</span>
          </section>
        );
      }
    `;
    const goodResults = linter.verify(goodJsx, config);
    expect(goodResults).toHaveLength(0);
  });
});
