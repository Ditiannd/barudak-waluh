import type { Locale } from '../i18n';

export const DEFAULT_OG_IMAGE_PATH = '/og-card.png';
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const THEME_COLOR = '#C81E27';

export interface SeoMetadataInput {
  siteUrl: string;
  siteName: string;
  pathname: string;
  title: string;
  description: string;
  ogImageAlt: string;
  lang: Locale;
  ogImagePath?: string | undefined;
}

export interface SeoMetadata {
  canonicalUrl: string;
  ogImageUrl: string;
  ogLocale: 'id_ID' | 'en_US';
  title: string;
  description: string;
  siteName: string;
  ogImageAlt: string;
}

function normalizeBaseUrl(siteUrl: string): string {
  const parsed = new URL(siteUrl);
  return parsed.origin;
}

/** Resolves absolute canonical and Open Graph URLs required by Discord and WhatsApp scrapers. */
export function buildSeoMetadata(input: SeoMetadataInput): SeoMetadata {
  const origin = normalizeBaseUrl(input.siteUrl);
  const cleanPath = input.pathname.startsWith('/') ? input.pathname : `/${input.pathname}`;
  const canonicalUrl = new URL(cleanPath, origin).toString();
  const imagePath = input.ogImagePath ?? DEFAULT_OG_IMAGE_PATH;
  const ogImageUrl = new URL(imagePath, origin).toString();

  return {
    canonicalUrl,
    ogImageUrl,
    ogLocale: input.lang === 'id' ? 'id_ID' : 'en_US',
    title: input.title,
    description: input.description,
    siteName: input.siteName,
    ogImageAlt: input.ogImageAlt,
  };
}

/** Generates robots.txt disallowing private/API/internal routes and linking sitemap.xml. */
export function buildRobotsTxt(siteUrl: string): string {
  const origin = normalizeBaseUrl(siteUrl);
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /auth/',
    'Disallow: /dashboard/',
    'Disallow: /tokens',
    'Disallow: /403',
    'Disallow: /500',
    'Disallow: /maintenance',
    'Disallow: /en/403',
    'Disallow: /en/404',
    'Disallow: /en/500',
    'Disallow: /en/maintenance',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
}

export interface SecurityTxtInput {
  siteUrl: string;
  securityEmail?: string | undefined;
  expiresAt?: Date | undefined;
}

/**
 * Generates an RFC 9116 compliant /.well-known/security.txt document.
 * Uses the configured monitored email when present and always links the public /contact page.
 */
export function buildSecurityTxt(input: SecurityTxtInput): string {
  const origin = normalizeBaseUrl(input.siteUrl);
  const expires = input.expiresAt ?? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const expiresIso = expires.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const lines: string[] = [];

  if (input.securityEmail && input.securityEmail.trim().length > 0) {
    lines.push(`Contact: mailto:${input.securityEmail.trim()}`);
  }
  lines.push(`Contact: ${origin}/contact`);
  lines.push(`Expires: ${expiresIso}`);
  lines.push('Preferred-Languages: id, en');
  lines.push(`Canonical: ${origin}/.well-known/security.txt`);
  lines.push(`Policy: ${origin}/privacy`);
  lines.push('');

  return lines.join('\n');
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** Generates a standards-compliant sitemap.xml for public indexable routes only. */
export function buildSitemapXml(siteUrl: string, publicPaths: readonly string[]): string {
  const origin = normalizeBaseUrl(siteUrl);
  const uniquePaths = Array.from(
    new Set(publicPaths.map((p) => (p.startsWith('/') ? p : `/${p}`))),
  );

  const entries = uniquePaths
    .map((path) => {
      const loc = escapeXml(new URL(path, origin).toString());
      return `  <url>\n    <loc>${loc}</loc>\n  </url>`;
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    entries,
    '</urlset>',
    '',
  ].join('\n');
}
