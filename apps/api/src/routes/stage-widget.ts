import {
  CachedStageStatusSchema,
  DiscordGuildChannelsForStageListSchema,
  STAGE_CACHE_TTL_SECONDS,
  STAGE_RATE_LIMIT_PER_MINUTE,
  StageInstanceSchema,
  StageStatusResponseSchema,
  WIDGET_IMAGE_MAX_BYTES,
  WIDGET_IMAGE_RATE_LIMIT_PER_MINUTE,
  WidgetImageQuerySchema,
  buildOfficialDiscordWidgetImageUrl,
  buildStageStatusFromInstance,
  isPngMagicBytes,
  selectPublicStageChannelIds,
  type CachedStageStatus,
  type DiscordWidgetStyle,
  type HubConfig,
  type StageStatusResponse,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { DiscordApiError, RequestBudget, discordFetch } from '../discord/client';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

/** Cache-Control header for GET /api/stage (docs/DESIGN.md §6.1). */
export const STAGE_CACHE_CONTROL = 'public, s-maxage=60';

/** Cache-Control header for GET /api/widget-image (docs/DESIGN.md §6.1). */
export const WIDGET_IMAGE_CACHE_CONTROL = 'public, s-maxage=300';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const WIDGET_IMAGE_TIMEOUT_MS = 5_000;
const RATE_LIMIT_WINDOW_SECONDS = 60;

export interface StageRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

export interface WidgetImageRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  nowSeconds?: (() => number) | undefined;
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

function resolveDailySalt(
  env: Record<string, unknown>,
  environment: string,
  nowSeconds: number,
  fallbackNamespace: string,
): string {
  const rawPepper =
    typeof env.SESSION_PEPPER === 'string' && env.SESSION_PEPPER.trim().length > 0
      ? env.SESSION_PEPPER.trim()
      : null;

  if (!rawPepper && environment === 'production') {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit service is not configured',
    });
  }

  const utcDay = new Date(nowSeconds * 1000).toISOString().slice(0, 10);
  return `${utcDay}:${rawPepper ?? fallbackNamespace}`;
}

async function enforcePublicIpRateLimit(options: {
  request: Request;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  namespace: string;
  routeLabel: string;
  limit: number;
  now: number;
}): Promise<void> {
  const salt = resolveDailySalt(options.env, options.environment, options.now, options.namespace);
  const result = await consumeRateLimit({
    db: options.db,
    namespace: options.namespace,
    identifier: getClientIp(options.request, options.environment),
    salt,
    limit: options.limit,
    windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
    nowSeconds: () => options.now,
  });

  if (!result.allowed) {
    if (options.db) {
      await recordSecurityEvent({
        db: options.db,
        kind: 'rate_limit_hit',
        detail: { route: options.routeLabel },
        nowSeconds: () => options.now,
      });
    }
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please slow down.',
      retryAfter: result.retryAfterSeconds,
    });
  }
}

async function pollPublicStageInstance(options: {
  guildId: string;
  botToken: string;
  siteUrl: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<CachedStageStatus> {
  const budget = new RequestBudget(10);
  const channelsRes = await discordFetch({
    path: `/guilds/${options.guildId}/channels`,
    auth: 'bot',
    botToken: options.botToken,
    schema: DiscordGuildChannelsForStageListSchema,
    userAgentUrl: options.siteUrl,
    appVersion: options.appVersion,
    budget,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  const publicStageChannelIds = selectPublicStageChannelIds(channelsRes.data, options.guildId);
  for (const channelId of publicStageChannelIds) {
    try {
      const stageRes = await discordFetch({
        path: `/stage-instances/${channelId}`,
        auth: 'bot',
        botToken: options.botToken,
        schema: StageInstanceSchema,
        userAgentUrl: options.siteUrl,
        appVersion: options.appVersion,
        budget,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
      const built = buildStageStatusFromInstance(stageRes.data, options.guildId, channelId);
      if (built) {
        return built;
      }
    } catch (error) {
      // 404 is Discord's normal response when a Stage channel is not live; 403 indicates private access.
      if (error instanceof DiscordApiError && (error.status === 404 || error.status === 403)) {
        continue;
      }
      throw error;
    }
  }

  return {
    active: false,
    topic: null,
    channelId: null,
  };
}

/**
 * GET /api/stage (`T-059` / `D9`):
 * Checks active public Discord guild stage instances via `discordFetch()`,
 * excluding private stage channels, cached 60 s in D1 with 24 h stale fallback.
 */
export async function handleGetStageStatus(
  options: StageRouteOptions,
): Promise<StageStatusResponse> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  await enforcePublicIpRateLimit({
    request: options.request,
    env: options.env,
    db: options.db,
    environment: options.environment,
    namespace: 'api_stage',
    routeLabel: 'GET /api/stage',
    limit: STAGE_RATE_LIMIT_PER_MINUTE,
    now,
  });

  const guildId = options.config.discord.guildId;
  if (!SNOWFLAKE_RE.test(guildId)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guild configuration is invalid',
    });
  }

  const botToken =
    typeof options.env.DISCORD_BOT_TOKEN === 'string' &&
    options.env.DISCORD_BOT_TOKEN.trim().length > 0
      ? options.env.DISCORD_BOT_TOKEN.trim()
      : null;
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Stage service is not configured',
    });
  }

  const cache = createD1Cache({
    db: options.db,
    nowSeconds: options.nowSeconds,
  });

  const cached = await cache.getOrFetch({
    key: `stage:guild:${guildId}`,
    ttlSeconds: STAGE_CACHE_TTL_SECONDS,
    schema: CachedStageStatusSchema,
    fetcher: () =>
      pollPublicStageInstance({
        guildId,
        botToken,
        siteUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      }),
  });

  return StageStatusResponseSchema.parse({
    ...cached.data,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}

function parseWidgetStyleQuery(requestUrl: string): DiscordWidgetStyle {
  const searchParams = new URL(requestUrl).searchParams;
  const rawObject: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    rawObject[key] = value;
  }
  const parsed = WidgetImageQuerySchema.safeParse(rawObject);
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid widget image style parameter',
    });
  }
  return parsed.data.style;
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new AppError({
        status: 502,
        code: 'UPSTREAM_ERROR',
        message: 'Upstream widget image exceeds allowed size',
      });
    }
  }

  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new AppError({
        status: 502,
        code: 'UPSTREAM_ERROR',
        message: 'Upstream widget image exceeds allowed size',
      });
    }
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AppError({
          status: 502,
          code: 'UPSTREAM_ERROR',
          message: 'Upstream widget image exceeds allowed size',
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function fetchDiscordWidgetPng(options: {
  upstreamUrl: string;
  siteUrl: string;
  appVersion: string;
  fetchFn: typeof fetch;
}): Promise<Uint8Array<ArrayBuffer>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WIDGET_IMAGE_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await options.fetchFn(options.upstreamUrl, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'image/png',
        'User-Agent': `DiscordBot (${options.siteUrl}, ${options.appVersion})`,
      },
      signal: controller.signal,
    });
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    throw new AppError({
      status: isAbort ? 504 : 502,
      code: 'UPSTREAM_ERROR',
      message: isAbort
        ? 'Discord widget image request timed out'
        : 'Failed to fetch Discord widget image',
    });
  } finally {
    clearTimeout(timer);
  }

  if (upstream.status === 403 || upstream.status === 404) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Discord server widget image is not enabled',
    });
  }

  if (upstream.status === 429) {
    const rawRetry = Number(upstream.headers.get('retry-after'));
    const retryAfter =
      Number.isFinite(rawRetry) && rawRetry > 0 ? Math.min(300, Math.ceil(rawRetry)) : 30;
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Upstream widget image rate limit reached',
      retryAfter,
    });
  }

  if (!upstream.ok) {
    throw new AppError({
      status: 502,
      code: 'UPSTREAM_ERROR',
      message: 'Discord widget image returned an upstream error',
    });
  }

  const mediaType = (upstream.headers.get('content-type') ?? '')
    .split(';')[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== 'image/png') {
    throw new AppError({
      status: 502,
      code: 'UPSTREAM_ERROR',
      message: 'Discord widget image did not return image/png',
    });
  }

  const bytes = await readBoundedBytes(upstream, WIDGET_IMAGE_MAX_BYTES);
  if (!isPngMagicBytes(bytes)) {
    throw new AppError({
      status: 502,
      code: 'UPSTREAM_ERROR',
      message: 'Discord widget image payload is not a valid PNG',
    });
  }

  return bytes;
}

/**
 * GET /api/widget-image?style=shield|banner1..banner4 (`T-059` / `A2`):
 * Same-origin proxy for Discord's official widget PNG so CSP `img-src` stays strict
 * (no `discord.com` added to `img-src`), verifying `redirect: 'error'`, `image/png` MIME,
 * and PNG magic bytes.
 */
export async function handleGetWidgetImage(options: WidgetImageRouteOptions): Promise<Response> {
  const style = parseWidgetStyleQuery(options.request.url);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);

  await enforcePublicIpRateLimit({
    request: options.request,
    env: options.env,
    db: options.db,
    environment: options.environment,
    namespace: 'api_widget_image',
    routeLabel: 'GET /api/widget-image',
    limit: WIDGET_IMAGE_RATE_LIMIT_PER_MINUTE,
    now,
  });

  const guildId = options.config.discord.guildId;
  if (!SNOWFLAKE_RE.test(guildId)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guild configuration is invalid',
    });
  }

  const upstreamUrl = buildOfficialDiscordWidgetImageUrl(guildId, style);
  const pngBytes = await fetchDiscordWidgetPng({
    upstreamUrl,
    siteUrl: options.config.site.url,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn ?? fetch,
  });

  return new Response(pngBytes, {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': WIDGET_IMAGE_CACHE_CONTROL,
    },
  });
}
