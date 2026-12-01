import { Hono } from 'hono';
import { createHealthPayload, type ApiError } from '@barudak-waluh/shared';

export interface WorkerBindings {
  ASSETS?: Fetcher;
}

const APP_VERSION = '0.1.0';

const app = new Hono<{ Bindings: WorkerBindings }>();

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
