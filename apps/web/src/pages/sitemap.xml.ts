import type { APIRoute } from 'astro';
import { listContentPageSitemapPaths } from '@barudak-waluh/shared';
import hubConfig from '../../../../hub.config';
import { buildSitemapXml } from '../lib/seo';

const PUBLIC_SITEMAP_PATHS = [
  '/',
  '/en',
  '/privacy',
  '/terms',
  '/cookies',
  '/accessibility',
  '/contact',
  '/en/privacy',
  '/en/terms',
  '/en/cookies',
  '/en/accessibility',
  '/en/contact',
] as const;

export const GET: APIRoute = () => {
  const paths = [...PUBLIC_SITEMAP_PATHS, ...listContentPageSitemapPaths(hubConfig)];
  return new Response(buildSitemapXml(hubConfig.site.url, paths), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
