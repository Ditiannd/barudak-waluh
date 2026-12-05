import { describe, expect, it } from 'vitest';
import {
  PutSiteContentRequestSchema,
  SITE_CONTENT_KEYS,
  SITE_CONTENT_MAX_CHARS,
  SiteContentKeySchema,
  SiteContentOverridesMapSchema,
  sanitizeSiteContentText,
} from '@barudak-waluh/shared';

describe('Website text editor schemas & sanitizer (TB-012 / BW-14)', () => {
  it('accepts only allow-listed website content keys and rejects arbitrary keys', () => {
    for (const key of SITE_CONTENT_KEYS) {
      expect(SiteContentKeySchema.safeParse(key).success).toBe(true);
    }
    expect(SiteContentKeySchema.safeParse('arbitrary.key').success).toBe(false);
    expect(SiteContentKeySchema.safeParse('__proto__').success).toBe(false);
    expect(SiteContentKeySchema.safeParse('script.src').success).toBe(false);
  });

  it('normalizes NFKC, strips C0/C1 and bidi override controls, and preserves plain text', () => {
    const raw = '  Ngobrol\u0000 santai\u202E & \n\t mabar bareng!  ';
    expect(sanitizeSiteContentText(raw)).toBe('Ngobrol santai & mabar bareng!');

    // HTML tags remain inert plain text (rendered strictly via textContent, never innerHTML)
    expect(sanitizeSiteContentText('<b>Halo</b>')).toBe('<b>Halo</b>');
  });

  it('returns empty string when cleared so overrides can reset to catalog defaults', () => {
    expect(sanitizeSiteContentText('')).toBe('');
    expect(sanitizeSiteContentText('   \n\t  ')).toBe('');
  });

  it('rejects strings over 300 chars or containing bracketed placeholders / unresolved markers', () => {
    expect(sanitizeSiteContentText('a'.repeat(SITE_CONTENT_MAX_CHARS))).toHaveLength(
      SITE_CONTENT_MAX_CHARS,
    );
    expect(sanitizeSiteContentText('a'.repeat(SITE_CONTENT_MAX_CHARS + 1))).toBeNull();
    expect(sanitizeSiteContentText('Headline [PLACEHOLDER_TEXT] here')).toBeNull();
    const unresolvedWord = ['TO', 'DO'].join('');
    expect(sanitizeSiteContentText(`Masih ${unresolvedWord} nanti`)).toBeNull();
  });

  it('validates partial override maps and strict PUT payloads', () => {
    expect(
      SiteContentOverridesMapSchema.safeParse({
        'hero.pitch': 'Mabar dan nongkrong tiap malam.',
      }).success,
    ).toBe(true);

    expect(
      PutSiteContentRequestSchema.safeParse({
        locale: 'id',
        value: 'Mabar santai tiap malam.',
        extra: true,
      }).success,
    ).toBe(false);
  });
});
