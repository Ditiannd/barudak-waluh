import type { APIRoute } from 'astro';
import hubConfig from '../../../../../hub.config';
import { buildSecurityTxt } from '../../lib/seo';

export const GET: APIRoute = () => {
  return new Response(
    buildSecurityTxt({
      siteUrl: hubConfig.site.url,
      securityEmail: hubConfig.site.securityEmail,
    }),
    {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
      },
    },
  );
};
