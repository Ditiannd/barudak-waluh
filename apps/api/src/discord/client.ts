import { z, type ErrorCode } from '@barudak-waluh/shared';

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DISCORD_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'canary.discord.com',
  'ptb.discord.com',
]);
const DISCORD_WEBHOOK_PATH_RE =
  /^\/api(?:\/v\d+)?\/webhooks\/(\d{17,20})\/([A-Za-z0-9_-]{10,200})$/;
const DiscordWebhookMessageResponseSchema = z.object({
  id: z.string().regex(/^\d{17,20}$/),
});
const DEFAULT_USER_AGENT_URL = 'https://barudakwaluh.netlify.app';
const DEFAULT_APP_VERSION = '0.1.0';
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MAX_RETRY_WAIT_MS = 2_000;
const DEFAULT_MAX_SUBREQUESTS = 10;

const BOT_OR_BEARER_TOKEN_RE = /\b(Bot|Bearer)\s+[A-Za-z0-9._-]{4,}/gi;
const WEBHOOK_URL_RE =
  /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/gi;

/** Redacts Discord bot/bearer tokens and webhook URLs before logging or throwing errors. */
export function redactSensitiveText(input: string): string {
  return input
    .replace(WEBHOOK_URL_RE, 'https://discord.com/api/webhooks/[REDACTED]')
    .replace(BOT_OR_BEARER_TOKEN_RE, '$1 [REDACTED]');
}

/** Structural Zod-compatible parser interface so callers pass Zod schemas at boundaries. */
export interface SchemaParser<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false; error: unknown };
}

/** Rate-limit metadata parsed from Discord response headers. */
export interface DiscordRateLimitInfo {
  bucket?: string | undefined;
  remaining?: number | undefined;
  resetAfterSeconds?: number | undefined;
  retryAfterSeconds?: number | undefined;
  isGlobal: boolean;
  scope?: string | undefined;
}

export interface DiscordApiErrorOptions {
  message: string;
  status: number;
  code: ErrorCode;
  retryAfter?: number | undefined;
  isGlobalRateLimit?: boolean | undefined;
}

/** Typed upstream Discord API error (redacted, safe for structured logging). */
export class DiscordApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly retryAfter: number | undefined;
  readonly isGlobalRateLimit: boolean;

  constructor(options: DiscordApiErrorOptions) {
    super(redactSensitiveText(options.message));
    this.name = 'DiscordApiError';
    this.status = options.status;
    this.code = options.code;
    this.retryAfter = options.retryAfter;
    this.isGlobalRateLimit = options.isGlobalRateLimit ?? false;
  }
}

/** Per-invocation upstream subrequest counter (docs/DESIGN.md section 9: max 10 per request). */
export class RequestBudget {
  private used = 0;
  readonly maxSubrequests: number;

  constructor(maxSubrequests: number = DEFAULT_MAX_SUBREQUESTS) {
    if (!Number.isInteger(maxSubrequests) || maxSubrequests < 1) {
      throw new Error('RequestBudget maxSubrequests must be a positive integer');
    }
    this.maxSubrequests = maxSubrequests;
  }

  get remaining(): number {
    return Math.max(0, this.maxSubrequests - this.used);
  }

  consume(): void {
    if (this.used >= this.maxSubrequests) {
      throw new DiscordApiError({
        message: `Upstream subrequest budget exhausted (${this.maxSubrequests} max per request)`,
        status: 503,
        code: 'UNAVAILABLE',
        retryAfter: 5,
      });
    }
    this.used += 1;
  }
}

export interface DiscordFetchOptions<T> {
  /** Relative Discord API v10 path beginning with '/', e.g. '/guilds/123'. */
  path: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | undefined;
  auth?: 'bot' | 'bearer' | 'none' | undefined;
  botToken?: string | undefined;
  bearerToken?: string | undefined;
  body?: Record<string, unknown> | undefined;
  formBody?: URLSearchParams | undefined;
  /** Defaults to true (AGENTS.md R7). Set false for non-message guild/member REST endpoints. */
  includeAllowedMentions?: boolean | undefined;
  /** Optional Discord `X-Audit-Log-Reason` header (URL-encoded, max 512 chars; FACTS.md #51). */
  auditLogReason?: string | undefined;
  schema: SchemaParser<T>;
  userAgentUrl?: string | undefined;
  appVersion?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  maxRetryWaitMs?: number | undefined;
  budget?: RequestBudget | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  randomFn?: (() => number) | undefined;
}

export interface DiscordFetchResult<T> {
  data: T;
  status: number;
  rateLimit: DiscordRateLimitInfo;
}

function buildDiscordUrl(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('..')) {
    throw new DiscordApiError({
      message: 'Discord REST path must be a normalized relative path starting with /',
      status: 400,
      code: 'BAD_REQUEST',
    });
  }
  const url = new URL(`${DISCORD_API_BASE}${path}`);
  if (url.origin !== 'https://discord.com' || !url.pathname.startsWith('/api/v10/')) {
    throw new DiscordApiError({
      message: 'Discord REST URL resolved outside the official Discord API origin',
      status: 400,
      code: 'BAD_REQUEST',
    });
  }
  return url.toString();
}

function parseFiniteNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined;
  }
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function parseRateLimitHeaders(headers: Headers): DiscordRateLimitInfo {
  const remaining = parseFiniteNumber(headers.get('X-RateLimit-Remaining'));
  const resetAfterSeconds = parseFiniteNumber(headers.get('X-RateLimit-Reset-After'));
  const retryAfterSeconds = parseFiniteNumber(headers.get('Retry-After'));
  const bucket = headers.get('X-RateLimit-Bucket') ?? undefined;
  const scope = headers.get('X-RateLimit-Scope') ?? undefined;
  const isGlobal =
    headers.get('X-RateLimit-Global')?.toLowerCase() === 'true' || scope === 'global';

  return { bucket, remaining, resetAfterSeconds, retryAfterSeconds, isGlobal, scope };
}

function buildRequestInit<T>(options: DiscordFetchOptions<T>): RequestInit {
  const method = options.method ?? 'GET';
  const auth = options.auth ?? 'bot';
  const headers = new Headers({
    Accept: 'application/json',
    'User-Agent': `DiscordBot (${options.userAgentUrl ?? DEFAULT_USER_AGENT_URL}, ${options.appVersion ?? DEFAULT_APP_VERSION})`,
  });

  if (auth === 'bot') {
    const token = options.botToken?.trim();
    if (!token) {
      throw new DiscordApiError({
        message: 'Discord bot token is missing',
        status: 503,
        code: 'UNAVAILABLE',
      });
    }
    headers.set('Authorization', `Bot ${token}`);
  } else if (auth === 'bearer') {
    const token = options.bearerToken?.trim();
    if (!token) {
      throw new DiscordApiError({
        message: 'Discord bearer token is missing',
        status: 401,
        code: 'UNAUTHENTICATED',
      });
    }
    headers.set('Authorization', `Bearer ${token}`);
  }

  if (options.auditLogReason && options.auditLogReason.trim().length > 0) {
    const encodedReason = encodeURIComponent(options.auditLogReason.trim()).slice(0, 512);
    headers.set('X-Audit-Log-Reason', encodedReason);
  }

  let encodedBody: string | undefined;
  if (options.formBody !== undefined) {
    headers.set('Content-Type', 'application/x-www-form-urlencoded');
    encodedBody = options.formBody.toString();
  } else if (options.body !== undefined) {
    // Enforce AGENTS.md R7: default allowed_mentions to none on every message write payload.
    const addAllowedMentions = options.includeAllowedMentions ?? true;
    const payload =
      addAllowedMentions && (method === 'POST' || method === 'PATCH' || method === 'PUT')
        ? { allowed_mentions: { parse: [] }, ...options.body }
        : options.body;
    headers.set('Content-Type', 'application/json');
    encodedBody = JSON.stringify(payload);
  }

  return encodedBody !== undefined ? { method, headers, body: encodedBody } : { method, headers };
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    throw new DiscordApiError({
      message: isAbort
        ? `Discord request timed out after ${timeoutMs} ms`
        : `Discord network failure: ${error instanceof Error ? error.message : 'unknown error'}`,
      status: isAbort ? 504 : 502,
      code: 'UPSTREAM_ERROR',
    });
  } finally {
    clearTimeout(timer);
  }
}

async function parse429Body(
  response: Response,
): Promise<{ retryAfterSeconds?: number | undefined; isGlobal?: boolean | undefined }> {
  try {
    const raw = (await response.json()) as Record<string, unknown>;
    const retryAfterSeconds =
      typeof raw.retry_after === 'number' &&
      Number.isFinite(raw.retry_after) &&
      raw.retry_after >= 0
        ? raw.retry_after
        : undefined;
    const isGlobal = typeof raw.global === 'boolean' ? raw.global : undefined;
    return { retryAfterSeconds, isGlobal };
  } catch {
    return {};
  }
}

async function handleRateLimitedResponse(
  response: Response,
  rateLimit: DiscordRateLimitInfo,
  attempt: number,
  maxRetries: number,
  maxRetryWaitMs: number,
  randomFn: () => number,
  sleepFn: (ms: number) => Promise<void>,
): Promise<void> {
  const body = await parse429Body(response);
  const retrySec =
    body.retryAfterSeconds ?? rateLimit.retryAfterSeconds ?? rateLimit.resetAfterSeconds ?? 1;
  const isGlobal = body.isGlobal ?? rateLimit.isGlobal;
  const baseWaitMs = Math.ceil(retrySec * 1000);
  const jitterMs = Math.floor(randomFn() * 150);
  const waitMs = baseWaitMs + jitterMs;

  if (attempt >= maxRetries || baseWaitMs > maxRetryWaitMs) {
    throw new DiscordApiError({
      message: isGlobal ? 'Discord global rate limit reached' : 'Discord route rate limit reached',
      status: 429,
      code: 'RATE_LIMITED',
      retryAfter: Math.max(1, Math.ceil(retrySec)),
      isGlobalRateLimit: isGlobal,
    });
  }

  await sleepFn(waitMs);
}

async function parseValidatedJson<T>(response: Response, schema: SchemaParser<T>): Promise<T> {
  let rawJson: unknown;
  if (response.status === 204) {
    rawJson = {};
  } else {
    try {
      rawJson = await response.json();
    } catch {
      throw new DiscordApiError({
        message: 'Discord API returned invalid JSON',
        status: 502,
        code: 'UPSTREAM_ERROR',
      });
    }
  }

  const parsed = schema.safeParse(rawJson);
  if (!parsed.success) {
    throw new DiscordApiError({
      message: 'Discord API response failed schema validation',
      status: 502,
      code: 'UPSTREAM_ERROR',
    });
  }

  return parsed.data;
}

/** Centralized Discord REST client (AGENTS.md R8, docs/DESIGN.md section 9). */
export async function discordFetch<T>(
  options: DiscordFetchOptions<T>,
): Promise<DiscordFetchResult<T>> {
  const url = buildDiscordUrl(options.path);
  const init = buildRequestInit(options);
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const randomFn = options.randomFn ?? Math.random;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = Math.min(options.maxRetries ?? DEFAULT_MAX_RETRIES, DEFAULT_MAX_RETRIES);
  const maxRetryWaitMs = options.maxRetryWaitMs ?? DEFAULT_MAX_RETRY_WAIT_MS;
  const budget = options.budget ?? new RequestBudget();

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    budget.consume();

    let response: Response;
    try {
      response = await fetchWithTimeout(fetchFn, url, init, timeoutMs);
    } catch (error) {
      if (attempt < maxRetries && error instanceof DiscordApiError && error.status >= 500) {
        const backoffMs = 200 * 2 ** attempt + Math.floor(randomFn() * 100);
        await sleepFn(Math.min(backoffMs, maxRetryWaitMs));
        continue;
      }
      throw error;
    }

    const rateLimit = parseRateLimitHeaders(response.headers);
    if (response.status === 429) {
      await handleRateLimitedResponse(
        response,
        rateLimit,
        attempt,
        maxRetries,
        maxRetryWaitMs,
        randomFn,
        sleepFn,
      );
      continue;
    }

    if (response.status >= 500) {
      if (attempt < maxRetries) {
        const backoffMs = 200 * 2 ** attempt + Math.floor(randomFn() * 100);
        await sleepFn(Math.min(backoffMs, maxRetryWaitMs));
        continue;
      }
      throw new DiscordApiError({
        message: `Discord upstream returned HTTP ${response.status}`,
        status: response.status,
        code: 'UPSTREAM_ERROR',
      });
    }

    if (!response.ok) {
      throw new DiscordApiError({
        message: `Discord API rejected request with HTTP ${response.status}`,
        status: response.status,
        code: 'UPSTREAM_ERROR',
      });
    }

    const data = await parseValidatedJson(response, options.schema);
    return { data, status: response.status, rateLimit };
  }

  throw new DiscordApiError({
    message: 'Discord API retries exhausted',
    status: 502,
    code: 'UPSTREAM_ERROR',
  });
}

/** Validates an official Discord webhook URL and extracts its safe API v10 path. */
export function parseDiscordWebhookPath(webhookUrl: string): string | null {
  const trimmed = webhookUrl.trim();
  if (trimmed.includes('..') || trimmed.includes('\\')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      !DISCORD_WEBHOOK_HOSTS.has(parsed.hostname) ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      return null;
    }
    const match = DISCORD_WEBHOOK_PATH_RE.exec(parsed.pathname);
    if (!match) {
      return null;
    }
    return `/webhooks/${match[1]}/${match[2]}`;
  } catch {
    return null;
  }
}

export interface PostDiscordWebhookOptions {
  webhookUrl: string;
  payload: Record<string, unknown>;
  userAgentUrl?: string | undefined;
  appVersion?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  budget?: RequestBudget | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  randomFn?: (() => number) | undefined;
}

/**
 * Posts a payload to an official Discord webhook via discordFetch() (AGENTS.md R7 & R8).
 * Forces allowed_mentions: { parse: [] } and never exposes the webhook URL in errors.
 */
export async function postDiscordWebhook(
  options: PostDiscordWebhookOptions,
): Promise<{ messageId: string }> {
  const webhookPath = parseDiscordWebhookPath(options.webhookUrl);
  if (!webhookPath) {
    throw new DiscordApiError({
      message: 'Configured Discord webhook URL is invalid',
      status: 503,
      code: 'UNAVAILABLE',
    });
  }

  const safeBody: Record<string, unknown> = {
    ...options.payload,
    allowed_mentions: { parse: [] },
  };

  const result = await discordFetch({
    path: `${webhookPath}?wait=true`,
    method: 'POST',
    auth: 'none',
    body: safeBody,
    schema: DiscordWebhookMessageResponseSchema,
    userAgentUrl: options.userAgentUrl,
    appVersion: options.appVersion,
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    budget: options.budget,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    randomFn: options.randomFn,
  });

  return { messageId: result.data.id };
}
