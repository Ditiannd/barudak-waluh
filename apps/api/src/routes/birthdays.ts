import {
  MAX_FORM_BODY_BYTES,
  MyBirthdayResponseSchema,
  TodayBirthdaysResponseSchema,
  UpsertBirthdayRequestSchema,
  getZonedMonthDay,
  z,
  type HubConfig,
  type MyBirthdayResponse,
  type TodayBirthdaysResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { DiscordApiError, discordFetch } from '../discord/client';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { isReadOnlyMode } from '../lib/kill-switch';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();
const TODAY_BIRTHDAYS_LIMIT = 50;
const BIRTHDAY_WRITE_LIMIT_PER_MIN = 15;
const GREETING_DEDUP_TTL_SECONDS = 172_800; // 48 hours
const AnyDiscordSuccessSchema = z.unknown();

export const BIRTHDAYS_TODAY_CACHE_CONTROL = 'public, s-maxage=300';

export interface BirthdaysRouteOptions {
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

interface BirthdayRow {
  user_id: string;
  day: number;
  month: number;
  public: number;
}

function assertCommunityEnabled(config: HubConfig): void {
  if (!config.modules.community) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Community module is disabled',
    });
  }
}

function dailySalt(env: Record<string, unknown>, nowSeconds: number): string {
  const pepper = typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
}

function getBotToken(env: Record<string, unknown>): string | null {
  const token = env.DISCORD_BOT_TOKEN;
  return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
}

async function readBoundedJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Content-Type must be application/json',
    });
  }
  const raw = await request.text();
  if (textEncoder.encode(raw).byteLength > MAX_FORM_BODY_BYTES) {
    throw new AppError({
      status: 413,
      code: 'BAD_REQUEST',
      message: 'Request body exceeds maximum allowed size',
    });
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Request body must be valid JSON',
    });
  }
}

/**
 * GET /api/birthday (`TB-025` / `BW-25`):
 * Returns the authenticated member's opt-in birthday (day/month + public flag; never stores a year).
 */
export async function handleGetMyBirthday(
  options: BirthdaysRouteOptions,
): Promise<MyBirthdayResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const authorized = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'member',
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const row = await options.db
    .prepare('SELECT user_id, day, month, public FROM birthdays WHERE user_id = ?1')
    .bind(authorized.user.id)
    .first<BirthdayRow>();

  return MyBirthdayResponseSchema.parse({
    birthday: row
      ? {
          day: Number(row.day),
          month: Number(row.month),
          public: Number(row.public) === 1,
        }
      : null,
  });
}

/**
 * PUT /api/birthday (`TB-025` / `BW-25`):
 * Saves the member's day/month and public visibility switch. Rejects any `year` field (`400`).
 */
export async function handlePutMyBirthday(
  options: BirthdaysRouteOptions,
): Promise<MyBirthdayResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const authorized = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'member',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_birthday_put',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: BIRTHDAY_WRITE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'PUT /api/birthday' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many birthday updates',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = UpsertBirthdayRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid birthday payload (day and month only; never send a birth year)',
    });
  }

  await options.db
    .prepare(
      `INSERT INTO birthdays (user_id, day, month, public)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id) DO UPDATE SET
         day = excluded.day,
         month = excluded.month,
         public = excluded.public`,
    )
    .bind(authorized.user.id, parsed.data.day, parsed.data.month, parsed.data.public ? 1 : 0)
    .run();

  return MyBirthdayResponseSchema.parse({
    birthday: {
      day: parsed.data.day,
      month: parsed.data.month,
      public: parsed.data.public,
    },
  });
}

/**
 * DELETE /api/birthday (`TB-025` / `BW-25`):
 * Removes the authenticated member's stored birthday row.
 */
export async function handleDeleteMyBirthday(
  options: BirthdaysRouteOptions,
): Promise<MyBirthdayResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const authorized = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'member',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_birthday_delete',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: BIRTHDAY_WRITE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'DELETE /api/birthday' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many birthday removal requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  await options.db
    .prepare('DELETE FROM birthdays WHERE user_id = ?1')
    .bind(authorized.user.id)
    .run();

  return MyBirthdayResponseSchema.parse({ birthday: null });
}

/**
 * GET /api/birthdays/today (`TB-025` / `BW-25`):
 * Lists ONLY members who explicitly enabled `public = 1` for today's date in `config.site.timezone`.
 */
export async function handleGetTodayBirthdays(
  options: BirthdaysRouteOptions,
): Promise<TodayBirthdaysResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { day, month } = getZonedMonthDay(now, options.config.site.timezone);

  const rows = await options.db
    .prepare(
      `SELECT user_id, day, month
       FROM birthdays
       WHERE month = ?1 AND day = ?2 AND public = 1
       ORDER BY user_id ASC
       LIMIT ?3`,
    )
    .bind(month, day, TODAY_BIRTHDAYS_LIMIT)
    .all<{ user_id: string; day: number; month: number }>();

  return TodayBirthdaysResponseSchema.parse({
    date: { day, month },
    birthdays: (rows.results ?? []).map((row) => ({
      userId: row.user_id,
      day: Number(row.day),
      month: Number(row.month),
    })),
  });
}

/**
 * Midnight scheduler job (`daily_midnight`, `TB-025` / `BW-25`):
 * Posts a single daily birthday greeting to `channels.birthdays` for opted-in (`public = 1`)
 * members with `allowed_mentions: { parse: [] }` (AGENTS.md R7). Idempotent per calendar day.
 */
export async function sendDailyBirthdayGreeting(options: {
  db: D1Database;
  config: HubConfig;
  env: Record<string, unknown>;
  appVersion: string;
  nowSeconds: number;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<number> {
  if (!options.config.modules.community) {
    return 0;
  }
  if (await isReadOnlyMode(options.db)) {
    return 0;
  }
  const channelId = options.config.channels.birthdays;
  const botToken = getBotToken(options.env);
  if (!SNOWFLAKE_RE.test(channelId) || !botToken) {
    return 0;
  }

  const { day, month, isoDay } = getZonedMonthDay(options.nowSeconds, options.config.site.timezone);
  const rows = await options.db
    .prepare(
      `SELECT user_id FROM birthdays
       WHERE month = ?1 AND day = ?2 AND public = 1
       ORDER BY user_id ASC
       LIMIT ?3`,
    )
    .bind(month, day, TODAY_BIRTHDAYS_LIMIT)
    .all<{ user_id: string }>();
  const celebrants = (rows.results ?? []).map((r) => r.user_id);
  if (celebrants.length === 0) {
    return 0;
  }

  const dedupKey = `birthdays:greeted:${isoDay}`;
  const claim = await options.db
    .prepare(
      `INSERT OR IGNORE INTO cache_entries (key, value, fetched_at, ttl_seconds)
       VALUES (?1, '1', ?2, ?3)`,
    )
    .bind(dedupKey, options.nowSeconds, GREETING_DEDUP_TTL_SECONDS)
    .run();
  if ((claim.meta.changes ?? 0) !== 1) {
    return 0;
  }

  const idList = celebrants.map((id) => `\`${id}\``).join(', ');
  try {
    await discordFetch({
      path: `/channels/${channelId}/messages`,
      method: 'POST',
      auth: 'bot',
      botToken,
      body: {
        content: `Selamat ulang tahun untuk member ${options.config.site.name} hari ini (${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}): ${idList}!`,
        allowed_mentions: { parse: [] },
      },
      includeAllowedMentions: true,
      schema: AnyDiscordSuccessSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return celebrants.length;
  } catch (err) {
    if (!(err instanceof DiscordApiError)) {
      throw err;
    }
    return 0;
  }
}
