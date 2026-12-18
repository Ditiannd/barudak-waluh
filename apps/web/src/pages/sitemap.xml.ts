import type { APIRoute } from 'astro';
import hubConfig from '../../../../hub.config';
import { buildSitemapXml } from '../lib/seo';

const BASE_PUBLIC_SITEMAP_PATHS = [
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

const COMMUNITY_SITEMAP_PATHS = [
  '/expressions',
  '/en/expressions',
  '/faq-forum',
  '/en/faq-forum',
] as const;

export const GET: APIRoute = () => {
  const paths =
    hubConfig.modules.community || hubConfig.modules.home
      ? [...BASE_PUBLIC_SITEMAP_PATHS, ...COMMUNITY_SITEMAP_PATHS]
      : [...BASE_PUBLIC_SITEMAP_PATHS];

  return new Response(buildSitemapXml(hubConfig.site.url, paths), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
