import { describe, expect, it } from 'vitest';
import {
  ContentPageResponseSchema,
  listContentPageSitemapPaths,
  resolveConfiguredContentPages,
  resolveContentPageBySlug,
  validateHubConfig,
  type HubConfig,
} from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';

function cloneConfig(overrides: Partial<HubConfig> = {}): HubConfig {
  return {
    ...hubConfig,
    channels: { ...hubConfig.channels },
    modules: { ...hubConfig.modules },
    site: { ...hubConfig.site, locales: [...hubConfig.site.locales] },
    ...overrides,
  };
}

describe('content pages config schema and helpers (T-022 / D2)', () => {
  it('resolves rules and welcome by default when contentPages is omitted', () => {
    const pages = resolveConfiguredContentPages(hubConfig);
    expect(pages.map((p) => p.slug)).toEqual(['rules', 'welcome']);
    expect(pages[0]?.channelId).toBe(hubConfig.channels.rules);
    expect(pages[0]?.channelKey).toBe('rules');
    expect(pages[1]?.channelId).toBe(hubConfig.channels.welcome);
    expect(pages[1]?.channelKey).toBe('welcome');

    expect(listContentPageSitemapPaths(hubConfig)).toEqual([
      '/info/rules',
      '/en/info/rules',
      '/info/welcome',
      '/en/info/welcome',
    ]);
  });

  it('skips unresolved channels and disables all pages when modules.home is false', () => {
    const partial = cloneConfig({
      channels: {
        ...hubConfig.channels,
        welcome: 'TODO',
      },
    });
    expect(resolveConfiguredContentPages(partial).map((p) => p.slug)).toEqual(['rules']);
    expect(resolveContentPageBySlug(partial, 'welcome')).toBeNull();

    const homeDisabled = cloneConfig({
      modules: { ...hubConfig.modules, home: false },
    });
    expect(resolveConfiguredContentPages(homeDisabled)).toEqual([]);
    expect(resolveContentPageBySlug(homeDisabled, 'rules')).toBeNull();
    expect(listContentPageSitemapPaths(homeDisabled)).toEqual([]);
  });

  it('validates custom contentPages map with channelKey and direct channelId snowflakes', () => {
    const customConfig = cloneConfig({
      contentPages: {
        rules: { channelKey: 'rules' },
        links: {
          channelId: '100000000000000811',
          title: { id: 'Tautan penting', en: 'Important links' },
          description: { id: 'Kumpulan tautan resmi server.', en: 'Official server links.' },
        },
        'faq-umum': { channelKey: 'announcements' },
      },
    });

    const validation = validateHubConfig(customConfig, { environment: 'local' });
    expect(validation.success).toBe(true);

    const pages = resolveConfiguredContentPages(customConfig);
    expect(pages.map((p) => p.slug)).toEqual(['rules', 'links', 'faq-umum']);
    expect(resolveContentPageBySlug(customConfig, 'links')?.channelId).toBe('100000000000000811');
    expect(resolveContentPageBySlug(customConfig, 'welcome')).toBeNull();
  });

  it('rejects arbitrary channel IDs, invalid slugs, placeholder titles, and >20 pages', () => {
    // Raw Discord snowflake must never resolve as a slug.
    expect(resolveContentPageBySlug(hubConfig, hubConfig.channels.rules)).toBeNull();
    expect(resolveContentPageBySlug(hubConfig, '../rules')).toBeNull();
    expect(resolveContentPageBySlug(hubConfig, 'Rules')).toBeNull();
    expect(resolveContentPageBySlug(hubConfig, 'rules_v2')).toBeNull();

    const badSlug = validateHubConfig(
      {
        ...cloneConfig(),
        contentPages: {
          'Bad_Slug!': { channelKey: 'rules' },
        },
      },
      { environment: 'local' },
    );
    expect(badSlug.success).toBe(false);

    const zeroSnowflake = validateHubConfig(
      {
        ...cloneConfig(),
        contentPages: {
          links: { channelId: '000000000000000000' },
        },
      },
      { environment: 'local' },
    );
    expect(zeroSnowflake.success).toBe(false);

    const placeholderTitle = validateHubConfig(
      {
        ...cloneConfig(),
        contentPages: {
          links: {
            channelId: '100000000000000812',
            title: { id: '[JUDUL HALAMAN]', en: 'Links' },
          },
        },
      },
      { environment: 'local' },
    );
    expect(placeholderTitle.success).toBe(false);

    const tooManyPages: Record<string, { channelId: string }> = {};
    for (let i = 1; i <= 21; i += 1) {
      tooManyPages[`page-${i}`] = { channelId: `1000000000000009${String(i).padStart(2, '0')}` };
    }
    const overLimit = validateHubConfig(
      {
        ...cloneConfig(),
        contentPages: tooManyPages,
      },
      { environment: 'local' },
    );
    expect(overLimit.success).toBe(false);
  });

  it('validates ContentPageResponseSchema strictly', () => {
    const valid = ContentPageResponseSchema.safeParse({
      slug: 'rules',
      items: [],
      updatedAt: '2026-12-17T08:00:00.000Z',
      stale: false,
    });
    expect(valid.success).toBe(true);

    const invalidSlug = ContentPageResponseSchema.safeParse({
      slug: 'INVALID_SLUG',
      items: [],
      updatedAt: '2026-12-17T08:00:00.000Z',
      stale: false,
    });
    expect(invalidSlug.success).toBe(false);
  });
});
