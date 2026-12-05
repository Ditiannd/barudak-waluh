import { env } from 'node:process';
import { defineConfig, envField } from 'astro/config';
import preact from '@astrojs/preact';
import { assertValidHubConfig } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config.ts';

const validatedConfig = assertValidHubConfig(hubConfig, {
  environment: env.ENVIRONMENT,
});

export default defineConfig({
  site: validatedConfig.site.url,
  output: 'static',
  build: {
    inlineStylesheets: 'never',
  },
  integrations: [preact()],
  env: {
    schema: {
      PUBLIC_SITE_NAME: envField.string({
        context: 'client',
        access: 'public',
        default: validatedConfig.site.name,
      }),
      PUBLIC_TURNSTILE_SITE_KEY: envField.string({
        context: 'client',
        access: 'public',
        default: '0x4AAAAAAGha1KShKqY-PkW4',
      }),
    },
  },
});
