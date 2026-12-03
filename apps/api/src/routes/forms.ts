import {
  FORM_SCHEMAS,
  FormAcceptedResponseSchema,
  FormTypeSchema,
  MAX_FORM_BODY_BYTES,
  buildFormWebhookPayload,
  type FormAcceptedResponse,
  type FormPayloadByType,
  type FormType,
  type HubConfig,
} from '@barudak-waluh/shared';
import {
  DiscordApiError,
  parseDiscordWebhookPath,
  postDiscordWebhook,
  RequestBudget,
} from '../discord/client';
import { sendStaffAlert } from '../lib/alerts';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';
import { verifyTurnstileToken } from '../lib/turnstile';

const textEncoder = new TextEncoder();
const DEFAULT_OUTBOX_MAX_BATCH = 10;
const DEFAULT_OUTBOX_MAX_ATTEMPTS = 5;

export interface HandleFormSubmissionOptions {
  request: Request;
  rawType: string;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

interface OutboxRow {
  id: number;
  webhook_key: string;
  payload: string;
  attempts: number;
  created_at: number;
}

function assertSameOrigin(request: Request, siteUrl: string, environment: string): void {
  const origin = request.headers.get('origin');
  const secFetchSite = request.headers.get('sec-fetch-site');

  if (secFetchSite && secFetchSite !== 'same-origin') {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin request rejected',
    });
  }

  if (!origin) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Missing request origin',
    });
  }

  const requestOrigin = new URL(request.url).origin;
  const siteOrigin = new URL(siteUrl).origin;
  const isAllowed =
    environment === 'production'
      ? origin === siteOrigin && origin === requestOrigin
      : origin === requestOrigin || origin === siteOrigin;

  if (!isAllowed) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin request rejected',
    });
  }
}

async function readBoundedJsonBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Content-Type must be application/json',
    });
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_FORM_BODY_BYTES) {
      throw new AppError({
        status: 413,
        code: 'BAD_REQUEST',
        message: 'Request body exceeds maximum allowed size',
      });
    }
  }

  const rawText = await request.text();
  if (textEncoder.encode(rawText).byteLength > MAX_FORM_BODY_BYTES) {
    throw new AppError({
      status: 413,
      code: 'BAD_REQUEST',
      message: 'Request body exceeds maximum allowed size',
    });
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Request body must be valid JSON',
    });
  }
}

function getClientIp(request: Request, environment: string): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) {
    return cfIp;
  }
  if (environment === 'production') {
    return 'unknown';
  }
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded && forwarded.length > 0 ? forwarded : 'unknown';
}

function resolveWebhookUrl(
  config: HubConfig,
  env: Record<string, unknown>,
  webhookKey: string,
): string | null {
  const webhooksRecord = config.webhooks as Record<string, string | undefined>;
  const bindingName = webhooksRecord[webhookKey];
  if (!bindingName || bindingName === 'TODO') {
    return null;
  }
  const rawUrl = env[bindingName];
  if (typeof rawUrl !== 'string' || !parseDiscordWebhookPath(rawUrl)) {
    return null;
  }
  return rawUrl;
}

async function enqueueOutbox(
  db: D1Database | undefined,
  webhookKey: string,
  payload: Record<string, unknown>,
  now: number,
): Promise<void> {
  if (!db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Form delivery is temporarily unavailable',
      retryAfter: 30,
    });
  }
  try {
    await db
      .prepare(
        `INSERT INTO outbox (webhook_key, payload, attempts, created_at)
         VALUES (?, ?, 1, ?)`,
      )
      .bind(webhookKey, JSON.stringify(payload), now)
      .run();
  } catch {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Form delivery is temporarily unavailable',
      retryAfter: 30,
    });
  }
}

async function enforceFormRateLimit(
  options: HandleFormSubmissionOptions,
  clientIp: string,
  formType: FormType,
  now: number,
): Promise<void> {
  const rawPepper =
    typeof options.env.SESSION_PEPPER === 'string' && options.env.SESSION_PEPPER.trim().length > 0
      ? options.env.SESSION_PEPPER.trim()
      : null;

  if (!rawPepper && options.environment === 'production') {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit service is not configured',
    });
  }

  const utcDay = new Date(now * 1000).toISOString().slice(0, 10);
  const dailySalt = `${utcDay}:${rawPepper ?? 'forms-rate-limit'}`;

  const rateLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'forms',
    identifier: clientIp,
    salt: dailySalt,
    limit: options.config.limits.formsPerWindow,
    windowSeconds: options.config.limits.formsWindowMinutes * 60,
    nowSeconds: () => now,
  });

  if (!rateLimit.allowed) {
    try {
      await recordSecurityEvent({
        db: options.db,
        kind: 'rate_limit_hit',
        detail: { route: `/api/forms/${formType}`, namespace: 'forms' },
        nowSeconds: () => now,
      });
    } catch {
      // Never mask a 429 rate-limit response if telemetry fails.
    }
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many form submissions. Please try again later.',
      retryAfter: rateLimit.retryAfterSeconds,
    });
  }
}

async function deliverOrQueueWebhook(
  options: HandleFormSubmissionOptions,
  webhookKey: string,
  webhookUrl: string,
  webhookPayload: Record<string, unknown>,
  now: number,
): Promise<FormAcceptedResponse> {
  try {
    await postDiscordWebhook({
      webhookUrl,
      payload: webhookPayload,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      maxRetries: 1,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return FormAcceptedResponseSchema.parse({
      accepted: true,
      delivered: true,
      queued: false,
    });
  } catch (error) {
    if (error instanceof DiscordApiError && (error.status === 401 || error.status === 404)) {
      try {
        await sendStaffAlert({
          config: options.config,
          env: options.env,
          db: options.db,
          kind: 'webhook_failure',
          severity: 'critical',
          summary: `Discord webhook "${webhookKey}" returned HTTP ${error.status}; inspect or rotate the webhook.`,
          detail: { webhookKey, status: error.status },
          appVersion: options.appVersion,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
          nowSeconds: () => now,
        });
      } catch {
        // Alerting failures must not leak webhook secrets or crash error mapping.
      }
    }
    if (error instanceof DiscordApiError && error.status === 400) {
      throw new AppError({
        status: 502,
        code: 'UPSTREAM_ERROR',
        message: 'Form delivery failed',
      });
    }
    await enqueueOutbox(options.db, webhookKey, webhookPayload, now);
    return FormAcceptedResponseSchema.parse({
      accepted: true,
      delivered: false,
      queued: true,
    });
  }
}

/**
 * Handles POST /api/forms/:type (F1): same-origin check, 16 KB body limit, strict Zod schema,
 * hashed-IP D1 rate limit, Turnstile verification, Discord webhook relay, and D1 outbox fallback.
 */
export async function handleFormSubmission(
  options: HandleFormSubmissionOptions,
): Promise<FormAcceptedResponse> {
  const typeResult = FormTypeSchema.safeParse(options.rawType);
  if (!typeResult.success) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Form type not found' });
  }
  const formType: FormType = typeResult.data;
  const formConfig = options.config.forms[formType];
  if (!formConfig) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Form type is not enabled' });
  }

  assertSameOrigin(options.request, options.config.site.url, options.environment);
  const rawBody = await readBoundedJsonBody(options.request);
  const parsedResult = FORM_SCHEMAS[formType].safeParse(rawBody);
  if (!parsedResult.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid form submission' });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const clientIp = getClientIp(options.request, options.environment);
  await enforceFormRateLimit(options, clientIp, formType, now);

  await verifyTurnstileToken({
    secret:
      typeof options.env.TURNSTILE_SECRET === 'string' ? options.env.TURNSTILE_SECRET : undefined,
    token: parsedResult.data.turnstileToken,
    remoteIp: clientIp !== 'unknown' ? clientIp : undefined,
    expectedHostname: new URL(options.config.site.url).hostname,
    expectedAction: `form:${formType}`,
    enforceHostname: options.environment === 'production',
    fetchFn: options.fetchFn,
  });

  const webhookKey = formConfig.webhook;
  const webhookUrl = resolveWebhookUrl(options.config, options.env, webhookKey);
  if (!webhookUrl) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Form delivery is not configured',
    });
  }

  const webhookPayload = buildFormWebhookPayload(
    formType,
    parsedResult.data as FormPayloadByType[typeof formType],
    new Date(now * 1000).toISOString(),
  );

  return deliverOrQueueWebhook(
    options,
    webhookKey,
    webhookUrl,
    webhookPayload as unknown as Record<string, unknown>,
    now,
  );
}

export interface FlushOutboxOptions {
  db: D1Database;
  config: HubConfig;
  env: Record<string, unknown>;
  appVersion: string;
  maxBatch?: number | undefined;
  maxAttempts?: number | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

export interface FlushOutboxResult {
  processed: number;
  delivered: number;
  retried: number;
}

/** Retries queued webhook deliveries stored in the D1 outbox table (bounded batch & budget). */
export async function flushOutbox(options: FlushOutboxOptions): Promise<FlushOutboxResult> {
  const maxBatch = Math.min(options.maxBatch ?? DEFAULT_OUTBOX_MAX_BATCH, 10);
  const maxAttempts = options.maxAttempts ?? DEFAULT_OUTBOX_MAX_ATTEMPTS;
  const budget = new RequestBudget(maxBatch);

  const queryResult = await options.db
    .prepare(
      `SELECT id, webhook_key, payload, attempts, created_at
       FROM outbox
       WHERE attempts < ?
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .bind(maxAttempts, maxBatch)
    .all<OutboxRow>();

  const rows = queryResult.results ?? [];
  let delivered = 0;
  let retried = 0;

  for (const row of rows) {
    const webhookUrl = resolveWebhookUrl(options.config, options.env, row.webhook_key);
    if (!webhookUrl) {
      await options.db
        .prepare('UPDATE outbox SET attempts = attempts + 1 WHERE id = ?')
        .bind(row.id)
        .run();
      retried += 1;
      continue;
    }

    let parsedPayload: Record<string, unknown>;
    try {
      parsedPayload = JSON.parse(row.payload) as Record<string, unknown>;
    } catch {
      await options.db.prepare('DELETE FROM outbox WHERE id = ?').bind(row.id).run();
      continue;
    }

    try {
      await postDiscordWebhook({
        webhookUrl,
        payload: parsedPayload,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        maxRetries: 0,
        budget,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
      await options.db.prepare('DELETE FROM outbox WHERE id = ?').bind(row.id).run();
      delivered += 1;
    } catch {
      await options.db
        .prepare('UPDATE outbox SET attempts = attempts + 1 WHERE id = ?')
        .bind(row.id)
        .run();
      retried += 1;
    }
  }

  return { processed: rows.length, delivered, retried };
}
