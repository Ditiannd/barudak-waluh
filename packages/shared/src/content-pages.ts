import { z } from './zod-setup';
import type { ContentPageChannelKey, HubConfig } from './config';
import { FeedItemSchema } from './feed';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const ALL_ZERO_SNOWFLAKE_RE = /^0+$/;

/** Strict allow-list pattern for `/info/:slug` and `/api/pages/:slug` (T-022 / D2). */
export const CONTENT_PAGE_SLUG_RE = /^[a-z0-9-]+$/;

/** Cache TTL (120 s fresh, 24 h stale fallback) matching docs/DESIGN.md §6 & §9. */
export const CONTENT_PAGE_CACHE_TTL_SECONDS = 120;

/** Per-IP rate limit (60 req/min) for GET /api/pages/:slug. */
export const CONTENT_PAGE_RATE_LIMIT_PER_MINUTE = 60;

/** Built-in fallback channel keys exposed when `config.contentPages` is omitted. */
export const DEFAULT_CONTENT_PAGE_KEYS = ['rules', 'welcome'] as const;

export const ContentPageSlugParamSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(CONTENT_PAGE_SLUG_RE, 'Content page slug must match ^[a-z0-9-]+$');

export interface ResolvedContentPage {
  slug: string;
  channelId: string;
  channelKey: ContentPageChannelKey | null;
  title?: { id: string; en: string } | undefined;
  description?: { id: string; en: string } | undefined;
}

export const CachedContentPageDataSchema = z.object({
  slug: ContentPageSlugParamSchema,
  items: z.array(FeedItemSchema),
});

export type CachedContentPageData = z.infer<typeof CachedContentPageDataSchema>;

export const ContentPageResponseSchema = z.object({
  slug: ContentPageSlugParamSchema,
  items: z.array(FeedItemSchema),
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
});

export type ContentPageResponse = z.infer<typeof ContentPageResponseSchema>;

function isValidSnowflake(value: string): boolean {
  return SNOWFLAKE_RE.test(value) && !ALL_ZERO_SNOWFLAKE_RE.test(value);
}

/**
 * Resolves all active config-driven content pages (`T-022` / `D2`).
 * Returns an empty list when `modules.home` is disabled.
 * Falls back to `rules` and `welcome` when `config.contentPages` is omitted and those
 * channels are configured with valid Discord snowflakes (live Discord channels only, R15).
 */
export function resolveConfiguredContentPages(config: HubConfig): ResolvedContentPage[] {
  if (!config.modules.home) {
    return [];
  }

  const resolved: ResolvedContentPage[] = [];

  if (config.contentPages === undefined) {
    for (const key of DEFAULT_CONTENT_PAGE_KEYS) {
      const channelId = config.channels[key];
      if (!isValidSnowflake(channelId)) {
        continue;
      }
      resolved.push({
        slug: key,
        channelId,
        channelKey: key,
      });
    }
    return resolved;
  }

  for (const [slug, entry] of Object.entries(config.contentPages)) {
    if (!ContentPageSlugParamSchema.safeParse(slug).success) {
      continue;
    }

    const channelKey: ContentPageChannelKey | null =
      'channelKey' in entry ? entry.channelKey : null;
    const channelId = 'channelKey' in entry ? config.channels[entry.channelKey] : entry.channelId;
    if (!isValidSnowflake(channelId)) {
      continue;
    }

    resolved.push({
      slug,
      channelId,
      channelKey,
      title: entry.title,
      description: entry.description,
    });
  }

  return resolved;
}

/**
 * Looks up a single content page strictly from the configured allow-list.
 * Never accepts arbitrary channel IDs or slugs outside the resolved config map.
 */
export function resolveContentPageBySlug(
  config: HubConfig,
  rawSlug: string,
): ResolvedContentPage | null {
  const parsed = ContentPageSlugParamSchema.safeParse(rawSlug);
  if (!parsed.success) {
    return null;
  }
  const slug = parsed.data;
  const pages = resolveConfiguredContentPages(config);
  return pages.find((page) => page.slug === slug) ?? null;
}

/** Lists all public indexable `/info/:slug` and `/en/info/:slug` paths for `sitemap.xml`. */
export function listContentPageSitemapPaths(config: HubConfig): string[] {
  const pages = resolveConfiguredContentPages(config);
  const paths: string[] = [];
  const hasId = config.site.locales.includes('id');
  const hasEn = config.site.locales.includes('en');

  for (const page of pages) {
    if (hasId) {
      paths.push(`/info/${page.slug}`);
    }
    if (hasEn) {
      paths.push(`/en/info/${page.slug}`);
    }
  }

  return paths;
}
