import type { APIRoute } from 'astro';
import hubConfig from '../../../../hub.config';
import { buildRobotsTxt } from '../lib/seo';

export const GET: APIRoute = () => {
  return new Response(buildRobotsTxt(hubConfig.site.url), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
