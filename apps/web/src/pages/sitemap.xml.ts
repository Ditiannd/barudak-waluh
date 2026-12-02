import type { APIRoute } from 'astro';
import hubConfig from '../../../../hub.config';
import { buildSitemapXml } from '../lib/seo';

const PUBLIC_SITEMAP_PATHS = ['/'] as const;

export const GET: APIRoute = () => {
  return new Response(buildSitemapXml(hubConfig.site.url, PUBLIC_SITEMAP_PATHS), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
