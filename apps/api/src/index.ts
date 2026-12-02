import { Hono } from 'hono';
import {
  createHealthPayload,
  validateHubConfig,
  validateWorkerEnv,
  type ApiError,
} from '@barudak-waluh/shared';
import hubConfig from '../../../hub.config';

export interface WorkerBindings {
  ASSETS?: Fetcher;
  DB?: D1Database;
  ENVIRONMENT?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_PUBLIC_KEY?: string;
  SESSION_PEPPER?: string;
  TOKEN_ENC_KEY?: string;
  OAUTH_REDIRECT_URI?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  INGEST_SECRET?: string;
  WEBHOOK_TAMU?: string;
  WEBHOOK_STAFFALERT?: string;
  WEBHOOK_STAFF?: string;
  WEBHOOK_BUGS?: string;
}

const APP_VERSION = '0.1.0';

const app = new Hono<{ Bindings: WorkerBindings }>();

app.use('/api/*', async (c, next) => {
  const envRecord = (c.env ?? {}) as Record<string, unknown>;
  const rawEnvironment =
    typeof envRecord.ENVIRONMENT === 'string' && envRecord.ENVIRONMENT.trim().length > 0
      ? envRecord.ENVIRONMENT.trim()
      : 'local';

  const configResult = validateHubConfig(hubConfig, { environment: rawEnvironment });
  if (!configResult.success) {
    const payload: ApiError = {
      error: {
        code: 'UNAVAILABLE',
        message: 'Service configuration is invalid',
      },
    };
    return c.json(payload, 503, { 'Cache-Control': 'no-store' });
  }

  const envResult = validateWorkerEnv(envRecord, configResult.data);
  if (!envResult.success) {
    const payload: ApiError = {
      error: {
        code: 'UNAVAILABLE',
        message: 'Service environment is incomplete',
      },
    };
    return c.json(payload, 503, { 'Cache-Control': 'no-store' });
  }

  await next();
});

app.get('/api/health', (c) => {
  return c.json(createHealthPayload(APP_VERSION), 200, {
    'Cache-Control': 'no-store',
  });
});

app.all('/api/*', (c) => {
  const payload: ApiError = {
    error: {
      code: 'NOT_FOUND',
      message: 'Endpoint not found',
    },
  };
  return c.json(payload, 404, {
    'Cache-Control': 'no-store',
  });
});

app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  const payload: ApiError = {
    error: {
      code: 'NOT_FOUND',
      message: 'Resource not found',
    },
  };
  return c.json(payload, 404, {
    'Cache-Control': 'no-store',
  });
});

export default app;
