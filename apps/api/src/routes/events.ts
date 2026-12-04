import {
  CachedEventsDataSchema,
  DiscordScheduledEventsListSchema,
  EventRsvpMutationResponseSchema,
  EventsResponseSchema,
  MyEventRsvpsResponseSchema,
  transformScheduledEvents,
  type EventRsvpMutationResponse,
  type EventsResponse,
  type HubConfig,
  type MyEventRsvpsResponse,
} from '@barudak-waluh/shared';
import {
  assertSameOriginAndCsrf,
  resolveAuthenticatedSession,
  type SessionRecord,
} from '../auth/sessions';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

/** Cache-Control header required by docs/DESIGN.md section 6.1 for GET /api/events. */
export const EVENTS_CACHE_CONTROL = 'public, s-maxage=300';
const EVENTS_CACHE_TTL_SECONDS = 300;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const RSVP_READ_LIMIT_PER_MIN = 60;
const RSVP_WRITE_LIMIT_PER_MIN = 20;

export interface FetchScheduledEventsOptions {
  config: HubConfig;
  db: D1Database | undefined;
  botToken: string | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

/**
 * Fetches active/upcoming Discord guild scheduled events via discordFetch with shared D1 caching
 * (300 s TTL, 24 h stale fallback; docs/DESIGN.md §6.1, docs/BARUDAK-WALUH.md §5).
 */
export async function fetchScheduledEvents(
  options: FetchScheduledEventsOptions,
): Promise<EventsResponse> {
  const guildId = options.config.discord.guildId;
  if (!SNOWFLAKE_RE.test(guildId)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guild configuration is invalid',
    });
  }

  const botToken = options.botToken?.trim();
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Events service is not configured',
    });
  }

  const cache = createD1Cache({
    db: options.db,
    nowSeconds: options.nowSeconds,
  });

  const cached = await cache.getOrFetch({
    key: `events:guild:${guildId}`,
    ttlSeconds: EVENTS_CACHE_TTL_SECONDS,
    schema: CachedEventsDataSchema,
    fetcher: async () => {
      const result = await discordFetch({
        path: `/guilds/${guildId}/scheduled-events?with_user_count=true`,
        auth: 'bot',
        botToken,
        schema: DiscordScheduledEventsListSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });

      return { events: transformScheduledEvents(result.data) };
    },
  });

  return EventsResponseSchema.parse({
    events: cached.data.events,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}

export interface EventRsvpRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  nowSeconds?: (() => number) | undefined;
}

function resolveRequiredPepper(env: Record<string, unknown>): string {
  const raw = env.SESSION_PEPPER;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication service is not configured',
    });
  }
  return raw.trim();
}

function dailySalt(pepper: string, nowSeconds: number): string {
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
}

async function requireRsvpSession(
  options: EventRsvpRouteOptions,
  now: number,
  requireCsrf: boolean,
): Promise<{ db: D1Database; pepper: string; session: SessionRecord }> {
  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Database is unavailable',
    });
  }
  const pepper = resolveRequiredPepper(options.env);
  const session = await resolveAuthenticatedSession(options.request, {
    db: options.db,
    pepper,
    environment: options.environment,
    nowSeconds: now,
  });
  if (!session) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required',
    });
  }
  if (requireCsrf) {
    assertSameOriginAndCsrf(options.request, session, options.config.site.url, options.environment);
  }
  return { db: options.db, pepper, session };
}

function assertValidEventId(rawEventId: string): string {
  if (!SNOWFLAKE_RE.test(rawEventId)) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Event ID must be a valid Discord snowflake',
    });
  }
  return rawEventId;
}

async function countEventRsvps(db: D1Database, eventId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS total FROM event_rsvps WHERE event_id = ?1')
    .bind(eventId)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

/**
 * GET /api/events/rsvps — returns the signed-in member's stored event RSVPs (TB-006 / BW-06, BW-10).
 */
export async function handleGetMyEventRsvps(
  options: EventRsvpRouteOptions,
): Promise<MyEventRsvpsResponse> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requireRsvpSession(options, now, false);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_events_rsvps_get',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: RSVP_READ_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const rows = await db
    .prepare(
      'SELECT event_id, status, updated_at FROM event_rsvps WHERE user_id = ?1 ORDER BY updated_at DESC',
    )
    .bind(session.userId)
    .all<{ event_id: string; status: string; updated_at: number }>();

  return MyEventRsvpsResponseSchema.parse({
    rsvps: rows.results.map((row) => ({
      eventId: row.event_id,
      status: row.status === 'going' ? 'going' : 'going',
      updatedAt: new Date(row.updated_at * 1000).toISOString(),
    })),
  });
}

/**
 * POST /api/events/:id/rsvp — records or refreshes the signed-in member's "Ikut" RSVP (TB-006 / BW-06).
 */
export async function handleJoinEventRsvp(
  options: EventRsvpRouteOptions & { rawEventId: string },
): Promise<EventRsvpMutationResponse> {
  const eventId = assertValidEventId(options.rawEventId);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requireRsvpSession(options, now, true);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_events_rsvp_write',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: RSVP_WRITE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db,
      kind: 'rate_limit_hit',
      userId: session.userId,
      detail: { route: 'POST/DELETE /api/events/:id/rsvp' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many RSVP updates. Please try again shortly.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  await db
    .prepare(
      `INSERT INTO event_rsvps (event_id, user_id, status, created_at, updated_at)
       VALUES (?1, ?2, 'going', ?3, ?3)
       ON CONFLICT(event_id, user_id) DO UPDATE SET status = 'going', updated_at = excluded.updated_at`,
    )
    .bind(eventId, session.userId, now)
    .run();

  const rsvpCount = await countEventRsvps(db, eventId);
  return EventRsvpMutationResponseSchema.parse({
    ok: true,
    eventId,
    joined: true,
    rsvpCount,
    updatedAt: new Date(now * 1000).toISOString(),
  });
}

/**
 * DELETE /api/events/:id/rsvp — removes the signed-in member's RSVP (TB-006 / BW-06).
 */
export async function handleLeaveEventRsvp(
  options: EventRsvpRouteOptions & { rawEventId: string },
): Promise<EventRsvpMutationResponse> {
  const eventId = assertValidEventId(options.rawEventId);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requireRsvpSession(options, now, true);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_events_rsvp_write',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: RSVP_WRITE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db,
      kind: 'rate_limit_hit',
      userId: session.userId,
      detail: { route: 'POST/DELETE /api/events/:id/rsvp' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many RSVP updates. Please try again shortly.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  await db
    .prepare('DELETE FROM event_rsvps WHERE event_id = ?1 AND user_id = ?2')
    .bind(eventId, session.userId)
    .run();

  const rsvpCount = await countEventRsvps(db, eventId);
  return EventRsvpMutationResponseSchema.parse({
    ok: true,
    eventId,
    joined: false,
    rsvpCount,
    updatedAt: new Date(now * 1000).toISOString(),
  });
}
