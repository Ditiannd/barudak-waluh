import {
  DiscordChannelMessagesListSchema,
  GUEST_COOLDOWN_SECONDS,
  GUEST_DAILY_LIMIT_DEFAULT,
  GUEST_IP_PER_MINUTE_LIMIT,
  GUEST_PREFIX,
  GUEST_RETENTION_SECONDS,
  GUEST_THREAD_CACHE_SECONDS,
  GuestMessageRequestSchema,
  GuestSessionRequestSchema,
  GuestThreadMessageSchema,
  GuestThreadResponseSchema,
  MAX_FORM_BODY_BYTES,
  normalizeGuestText,
  transformGuestThreadMessages,
  validateGuestMessage,
  validateGuestNickname,
  z,
  type GuestThreadResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch, parseDiscordWebhookPath, postDiscordWebhook } from '../discord/client';
import {
  COOKIE_MAX_AGE_SECONDS,
  getSecurityCookieName,
  parseCookieHeader,
  serializeSecurityCookie,
} from '../lib/cookies';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit, hashRateLimitIdentifier } from '../lib/rate-limit';
import { verifyTurnstileToken } from '../lib/turnstile';

export const GUEST_THREAD_CACHE_CONTROL = `public, s-maxage=${GUEST_THREAD_CACHE_SECONDS}`;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const SNOWFLAKE_RE = /^\d{17,20}$/;
const WEBHOOK_BINDING_RE = /^WEBHOOK_[A-Z0-9_]+$/;
const DEV_ONLY_GUEST_PEPPER = 'local-dev-guest-cookie-pepper';
const CachedGuestThreadSchema = z.object({
  messages: z.array(GuestThreadMessageSchema),
});

export interface GuestRouteOptions {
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

function resolveSessionPepper(env: Record<string, unknown>, environment: string): string {
  const raw = env.SESSION_PEPPER;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  if (environment === 'production') {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest session signing is not configured',
    });
  }
  return DEV_ONLY_GUEST_PEPPER;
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

function dailyRateLimitSalt(pepper: string, nowSeconds: number): string {
  const utcDay = new Date(nowSeconds * 1000).toISOString().slice(0, 10);
  return `${utcDay}:${pepper}`;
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

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function encodeBase64Url(input: string): string {
  const bytes = textEncoder.encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeBase64Url(encoded: string): string | null {
  try {
    const padded = encoded
      .replaceAll('-', '+')
      .replaceAll('_', '/')
      .padEnd(Math.ceil(encoded.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return textDecoder.decode(bytes);
  } catch {
    return null;
  }
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function signGuestPayload(payload: string, pepper: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

async function createSignedGuestCookieValue(
  sessionIdHex: string,
  nickname: string,
  pepper: string,
): Promise<string> {
  const payload = `${sessionIdHex}.${encodeBase64Url(nickname)}`;
  const hmacHex = await signGuestPayload(payload, pepper);
  return `${payload}.${hmacHex}`;
}

async function verifySignedGuestCookie(
  request: Request,
  pepper: string,
  environment: string,
): Promise<{ sessionIdHex: string; nickname: string } | null> {
  const isHttps = new URL(request.url).protocol === 'https:';
  const cookieName = getSecurityCookieName('guest', { environment, isHttps });
  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const rawValue = cookies.get(cookieName);
  if (!rawValue) {
    return null;
  }

  const parts = rawValue.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [sessionIdHex, encodedNick, sigHex] = parts;
  if (!sessionIdHex || !encodedNick || !sigHex || !/^[0-9a-f]{32}$/.test(sessionIdHex)) {
    return null;
  }

  const expectedSig = await signGuestPayload(`${sessionIdHex}.${encodedNick}`, pepper);
  if (!constantTimeEqualHex(sigHex, expectedSig)) {
    return null;
  }

  const nickname = decodeBase64Url(encodedNick);
  if (!nickname) {
    return null;
  }
  return { sessionIdHex, nickname };
}

/** Reads the D1 `guest_chat_closed` kill-switch flag (returns false if unset). */
export async function isGuestChatClosed(db: D1Database | undefined): Promise<boolean> {
  if (!db) {
    return false;
  }
  try {
    const row = await db
      .prepare("SELECT value FROM flags WHERE key = 'guest_chat_closed'")
      .first<{ value: string }>();
    return row?.value === 'true' || row?.value === '1';
  } catch {
    return false;
  }
}

async function isGuestMuted(
  db: D1Database | undefined,
  sessionHash: string,
  now: number,
): Promise<boolean> {
  if (!db) {
    return false;
  }
  const row = await db
    .prepare('SELECT until FROM guest_mutes WHERE session_hash = ?')
    .bind(sessionHash)
    .first<{ until: number | null }>();
  if (!row) {
    return false;
  }
  return row.until === null || row.until > now;
}

function resolveTamuWebhookUrl(config: HubConfig, env: Record<string, unknown>): string {
  const bindingName = config.webhooks.tamu;
  if (!WEBHOOK_BINDING_RE.test(bindingName)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest chat relay is not configured',
    });
  }
  const rawUrl = env[bindingName];
  if (typeof rawUrl !== 'string' || !parseDiscordWebhookPath(rawUrl)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest chat relay is not configured',
    });
  }
  return rawUrl;
}

/** Handles POST /api/guest/session: Turnstile verify, nickname check, signed __Host-guest cookie. */
export async function handleCreateGuestSession(
  options: GuestRouteOptions,
): Promise<{ body: { ok: true; nickname: string }; setCookieHeader: string }> {
  assertSameOrigin(options.request, options.config.site.url, options.environment);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);

  if (await isGuestChatClosed(options.db)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest chat is temporarily closed',
      retryAfter: 60,
    });
  }

  const rawBody = await readBoundedJsonBody(options.request);
  const parsedBody = GuestSessionRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid guest session payload',
    });
  }

  const nickCheck = validateGuestNickname(
    parsedBody.data.nickname,
    options.config.guestChat?.profanityWords,
  );
  if (!nickCheck.ok) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: `Invalid nickname (${nickCheck.reason})`,
    });
  }

  const pepper = resolveSessionPepper(options.env, options.environment);
  const clientIp = getClientIp(options.request, options.environment);
  const ipSalt = dailyRateLimitSalt(pepper, now);

  const ipLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'guest_session',
    identifier: clientIp,
    salt: ipSalt,
    limit: GUEST_IP_PER_MINUTE_LIMIT,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!ipLimit.allowed) {
    try {
      await recordSecurityEvent({
        db: options.db,
        kind: 'rate_limit_hit',
        detail: { route: '/api/guest/session', namespace: 'guest_session' },
        nowSeconds: () => now,
      });
    } catch {
      // Never mask a 429 rate-limit response if telemetry fails.
    }
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please try again shortly.',
      retryAfter: ipLimit.retryAfterSeconds,
    });
  }

  const turnstileSecret =
    typeof options.env.TURNSTILE_SECRET === 'string' ? options.env.TURNSTILE_SECRET : undefined;
  await verifyTurnstileToken({
    secret: turnstileSecret,
    token: parsedBody.data.turnstileToken,
    remoteIp: clientIp,
    expectedHostname: new URL(options.config.site.url).hostname,
    enforceHostname: options.environment === 'production',
    fetchFn: options.fetchFn,
  });

  const sessionIdBytes = new Uint8Array(16);
  crypto.getRandomValues(sessionIdBytes);
  const sessionIdHex = bytesToHex(sessionIdBytes);
  const cookieValue = await createSignedGuestCookieValue(sessionIdHex, nickCheck.nickname, pepper);
  const isHttps = new URL(options.request.url).protocol === 'https:';

  const setCookieHeader = serializeSecurityCookie({
    kind: 'guest',
    value: cookieValue,
    maxAgeSeconds: COOKIE_MAX_AGE_SECONDS.guest,
    environment: options.environment,
    isHttps,
  });

  return {
    body: { ok: true, nickname: nickCheck.nickname },
    setCookieHeader,
  };
}

/** Handles POST /api/guest/messages: validates cookie, mutes, filters, rate limits, and relays via WEBHOOK_TAMU. */
export async function handlePostGuestMessage(
  options: GuestRouteOptions,
): Promise<{ id: string; nickname: string; content: string; createdAt: string }> {
  assertSameOrigin(options.request, options.config.site.url, options.environment);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);

  if (await isGuestChatClosed(options.db)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest chat is temporarily closed',
      retryAfter: 60,
    });
  }

  const pepper = resolveSessionPepper(options.env, options.environment);
  const session = await verifySignedGuestCookie(options.request, pepper, options.environment);
  if (!session) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Guest session required',
    });
  }

  const sessionHash = await hashRateLimitIdentifier(session.sessionIdHex, pepper);
  if (await isGuestMuted(options.db, sessionHash, now)) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Your guest session has been muted',
    });
  }

  const rawBody = await readBoundedJsonBody(options.request);
  const parsedBody = GuestMessageRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid message payload',
    });
  }

  const msgCheck = validateGuestMessage(parsedBody.data.content, {
    maxChars: options.config.limits.guestChars,
    extraProfanity: options.config.guestChat?.profanityWords,
  });
  if (!msgCheck.ok) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: `Message rejected (${msgCheck.reason})`,
    });
  }

  const db = options.db;
  if (!db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Database is unavailable',
    });
  }

  // Enforce all three production limits: IP/min (5/min), session cooldown (3 s), and daily cap (config-driven, default 20/day).
  const ipSalt = dailyRateLimitSalt(pepper, now);
  const ipLimit = await consumeRateLimit({
    db,
    namespace: 'guest_ip_min',
    identifier: getClientIp(options.request, options.environment),
    salt: ipSalt,
    limit: GUEST_IP_PER_MINUTE_LIMIT,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!ipLimit.allowed) {
    try {
      await recordSecurityEvent({
        db,
        kind: 'rate_limit_hit',
        detail: { route: '/api/guest/messages', namespace: 'guest_ip_min' },
        nowSeconds: () => now,
      });
    } catch {
      // Never mask a 429 rate-limit response if telemetry fails.
    }
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many messages from this network. Please slow down.',
      retryAfter: ipLimit.retryAfterSeconds,
    });
  }

  const cooldownLimit = await consumeRateLimit({
    db,
    namespace: 'guest_sess_cd',
    identifier: sessionHash,
    salt: pepper,
    limit: 1,
    windowSeconds: GUEST_COOLDOWN_SECONDS,
    nowSeconds: () => now,
  });
  if (!cooldownLimit.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Please wait a few seconds before sending another message.',
      retryAfter: cooldownLimit.retryAfterSeconds,
    });
  }

  const configuredDailyLimit = options.config.limits.guestMessagesPerDay;
  const dailyCap =
    Number.isInteger(configuredDailyLimit) && configuredDailyLimit > 0
      ? configuredDailyLimit
      : GUEST_DAILY_LIMIT_DEFAULT;
  const dailyLimit = await consumeRateLimit({
    db,
    namespace: 'guest_sess_day',
    identifier: sessionHash,
    salt: pepper,
    limit: dailyCap,
    windowSeconds: 24 * 60 * 60,
    nowSeconds: () => now,
  });
  if (!dailyLimit.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Daily guest message limit reached.',
      retryAfter: dailyLimit.retryAfterSeconds,
    });
  }

  // Duplicate check using hash of normalized content in cache_entries (120 s window).
  const normalizedHash = await hashRateLimitIdentifier(
    normalizeGuestText(msgCheck.content).toLowerCase(),
    sessionHash,
  );
  const lastMsgKey = `guest:lastmsg:${sessionHash}`;
  const lastMsg = await db
    .prepare('SELECT value, fetched_at, ttl_seconds FROM cache_entries WHERE key = ?')
    .bind(lastMsgKey)
    .first<{ value: string; fetched_at: number; ttl_seconds: number }>();
  if (
    lastMsg &&
    now - lastMsg.fetched_at < lastMsg.ttl_seconds &&
    lastMsg.value === normalizedHash
  ) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Duplicate message rejected',
    });
  }

  const webhookUrl = resolveTamuWebhookUrl(options.config, options.env);
  const { messageId } = await postDiscordWebhook({
    webhookUrl,
    payload: {
      username: `${GUEST_PREFIX}${session.nickname}`,
      content: msgCheck.content,
      allowed_mentions: { parse: [] },
    },
    userAgentUrl: options.config.site.url,
    appVersion: options.appVersion,
    maxRetries: 1,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  const lobbyId = options.config.channels.lobby;
  await db.batch([
    db
      .prepare(
        'INSERT INTO guest_messages (message_id, session_hash, nickname, created_at) VALUES (?, ?, ?, ?)',
      )
      .bind(messageId, sessionHash, session.nickname, now),
    db
      .prepare(
        `INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds)
         VALUES (?, ?, ?, 120)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           fetched_at = excluded.fetched_at,
           ttl_seconds = excluded.ttl_seconds`,
      )
      .bind(lastMsgKey, normalizedHash, now),
    db.prepare('DELETE FROM cache_entries WHERE key = ?').bind(`guest:thread:${lobbyId}`),
  ]);

  return {
    id: messageId,
    nickname: session.nickname,
    content: msgCheck.content,
    createdAt: new Date(now * 1000).toISOString(),
  };
}

/** Handles GET /api/guest/thread: returns last 30 sanitized lobby messages cached 4 s + closed flag. */
export async function fetchGuestThread(
  options: Omit<GuestRouteOptions, 'request' | 'environment'>,
): Promise<GuestThreadResponse> {
  const lobbyId = options.config.channels.lobby;
  if (!SNOWFLAKE_RE.test(lobbyId)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest chat channel is not configured',
    });
  }

  const botToken =
    typeof options.env.DISCORD_BOT_TOKEN === 'string' ? options.env.DISCORD_BOT_TOKEN.trim() : '';
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest chat service is not configured',
    });
  }

  const closed = await isGuestChatClosed(options.db);
  const anonUserIds = new Set<string>();
  if (options.db) {
    try {
      const { results } = await options.db
        .prepare("SELECT user_id FROM consents WHERE scope = 'guest_chat_anon'")
        .all<{ user_id: string }>();
      for (const row of results) {
        anonUserIds.add(row.user_id);
      }
    } catch {
      // Consents query failure degrades safely without crashing thread reads.
    }
  }

  const cache = createD1Cache({
    db: options.db,
    nowSeconds: options.nowSeconds,
  });

  const cached = await cache.getOrFetch({
    key: `guest:thread:${lobbyId}`,
    ttlSeconds: GUEST_THREAD_CACHE_SECONDS,
    schema: CachedGuestThreadSchema,
    fetcher: async () => {
      const result = await discordFetch({
        path: `/channels/${lobbyId}/messages?limit=30`,
        auth: 'bot',
        botToken,
        schema: DiscordChannelMessagesListSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });

      const messages = transformGuestThreadMessages(result.data, {
        hiddenMembers: options.config.discord.hiddenMembers,
        anonUserIds,
      });
      return { messages };
    },
  });

  return GuestThreadResponseSchema.parse({
    closed,
    messages: cached.data.messages,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}

/** Deletes guest_messages rows older than 7 days (`docs/DESIGN.md` §7, `BARUDAK-WALUH.md` §4). */
export async function purgeExpiredGuestMessages(
  db: D1Database,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<number> {
  const cutoff = nowSeconds - GUEST_RETENTION_SECONDS;
  const result = await db
    .prepare('DELETE FROM guest_messages WHERE created_at < ?')
    .bind(cutoff)
    .run();
  return result.meta.changes ?? 0;
}
