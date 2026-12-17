import type { APIRoute } from 'astro';
import hubConfig from '../../../../hub.config';
import { buildSitemapXml } from '../lib/seo';

const PUBLIC_SITEMAP_PATHS = [
  '/',
  '/en',
  '/widget',
  '/en/widget',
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
  return new Response(buildSitemapXml(hubConfig.site.url, PUBLIC_SITEMAP_PATHS), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
