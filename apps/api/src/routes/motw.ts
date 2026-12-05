import {
  MAX_FORM_BODY_BYTES,
  MOTW_MIN_MEMBER_DAYS,
  MotwNominateRequestSchema,
  MotwOwnerAnnounceRequestSchema,
  MotwStateResponseSchema,
  MotwVoteRequestSchema,
  getMotwWeekInfo,
  pickMotwWinner,
  sanitizeMotwReason,
  z,
  type HubConfig,
  type MotwStateResponse,
  type MotwWinner,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { resolveAuthenticatedSession } from '../auth/sessions';
import {
  DiscordApiError,
  discordFetch,
  parseDiscordWebhookPath,
  postDiscordWebhook,
} from '../discord/client';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();
const AnyDiscordSuccessSchema = z.unknown();
const DiscordMemberJoinedAtSchema = z.object({
  joined_at: z.string().optional(),
  user: z.object({ id: z.string(), bot: z.boolean().optional() }).optional(),
});

export interface MotwRouteOptions {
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

async function checkVoterMembershipAge(options: {
  userId: string;
  config: HubConfig;
  env: Record<string, unknown>;
  appVersion: string;
  now: number;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<void> {
  const botToken = getBotToken(options.env);
  if (!botToken || !SNOWFLAKE_RE.test(options.config.discord.guildId)) {
    return;
  }
  try {
    const res = await discordFetch({
      path: `/guilds/${options.config.discord.guildId}/members/${options.userId}`,
      auth: 'bot',
      botToken,
      schema: DiscordMemberJoinedAtSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    if (res.data.user?.bot) {
      throw new AppError({
        status: 403,
        code: 'FORBIDDEN',
        message: 'Bots are not eligible to vote',
      });
    }
    if (res.data.joined_at) {
      const joinedAtMs = Date.parse(res.data.joined_at);
      if (Number.isFinite(joinedAtMs)) {
        const minAgeSeconds = MOTW_MIN_MEMBER_DAYS * 86_400;
        const ageSeconds = options.now - Math.floor(joinedAtMs / 1000);
        if (ageSeconds < minAgeSeconds) {
          throw new AppError({
            status: 403,
            code: 'FORBIDDEN',
            message: `Voters must be server members for at least ${MOTW_MIN_MEMBER_DAYS} days`,
          });
        }
      }
    }
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    // Fail closed: non-members (404/403) are forbidden; upstream failures return 503.
    if (err instanceof DiscordApiError && (err.status === 404 || err.status === 403)) {
      throw new AppError({
        status: 403,
        code: 'FORBIDDEN',
        message: 'Voters must be active server members',
      });
    }
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Unable to verify server membership age',
    });
  }
}

async function buildMotwState(
  db: D1Database,
  config: HubConfig,
  now: number,
  viewerId: string | null,
): Promise<MotwStateResponse> {
  const { week, votingOpen } = getMotwWeekInfo(now, config.site.timezone);

  const [winnerRow, nomRows, voteRows, myNomRow, myVoteRow] = await Promise.all([
    db
      .prepare('SELECT week, user_id, announced_at FROM motw_winners WHERE week = ?1')
      .bind(week)
      .first<{ week: string; user_id: string; announced_at: number }>(),
    db
      .prepare(
        `SELECT nominee_id, MIN(created_at) AS first_at, COUNT(*) AS nom_count,
                (SELECT n2.reason FROM motw_nominations n2
                 WHERE n2.week = n.week AND n2.nominee_id = n.nominee_id
                 ORDER BY n2.created_at ASC LIMIT 1) AS first_reason
         FROM motw_nominations n
         WHERE week = ?1
         GROUP BY nominee_id
         ORDER BY first_at ASC`,
      )
      .bind(week)
      .all<{ nominee_id: string; first_at: number; nom_count: number; first_reason: string }>(),
    db
      .prepare(
        'SELECT nominee_id, COUNT(*) AS votes FROM motw_votes WHERE week = ?1 GROUP BY nominee_id',
      )
      .bind(week)
      .all<{ nominee_id: string; votes: number }>(),
    viewerId
      ? db
          .prepare('SELECT nominee_id FROM motw_nominations WHERE week = ?1 AND nominator_id = ?2')
          .bind(week, viewerId)
          .first<{ nominee_id: string }>()
      : Promise.resolve(null),
    viewerId
      ? db
          .prepare('SELECT nominee_id FROM motw_votes WHERE week = ?1 AND voter_id = ?2')
          .bind(week, viewerId)
          .first<{ nominee_id: string }>()
      : Promise.resolve(null),
  ]);

  const announced = winnerRow !== null;
  const voteMap = new Map<string, number>();
  for (const row of voteRows.results ?? []) {
    voteMap.set(row.nominee_id, Number(row.votes ?? 0));
  }

  return MotwStateResponseSchema.parse({
    week,
    votingOpen: votingOpen && !announced,
    announced,
    winner: winnerRow
      ? {
          week: winnerRow.week,
          userId: winnerRow.user_id,
          announcedAt: winnerRow.announced_at,
        }
      : null,
    nominees: (nomRows.results ?? []).map((row) => ({
      nomineeId: row.nominee_id,
      reason: row.first_reason,
      nominationCount: Number(row.nom_count ?? 1),
      // Strictly hide vote counts until the winner is announced (BW-21).
      voteCount: announced ? (voteMap.get(row.nominee_id) ?? 0) : null,
    })),
    myNomination: myNomRow?.nominee_id ?? null,
    myVote: myVoteRow?.nominee_id ?? null,
  });
}

async function rotateMotwRoleAndAnnounce(options: {
  db: D1Database;
  config: HubConfig;
  env: Record<string, unknown>;
  week: string;
  winnerId: string;
  previousWinnerId: string | null;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<void> {
  const roleId = options.config.discord.roleIds.memberOfTheWeek;
  const botToken = getBotToken(options.env);
  if (botToken && SNOWFLAKE_RE.test(roleId) && SNOWFLAKE_RE.test(options.config.discord.guildId)) {
    if (options.previousWinnerId && options.previousWinnerId !== options.winnerId) {
      await discordFetch({
        path: `/guilds/${options.config.discord.guildId}/members/${options.previousWinnerId}/roles/${roleId}`,
        method: 'DELETE',
        auth: 'bot',
        botToken,
        includeAllowedMentions: false,
        auditLogReason: `Barudak Waluh MOTW rotation (${options.week})`,
        schema: AnyDiscordSuccessSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      }).catch(() => {});
    }
    await discordFetch({
      path: `/guilds/${options.config.discord.guildId}/members/${options.winnerId}/roles/${roleId}`,
      method: 'PUT',
      auth: 'bot',
      botToken,
      includeAllowedMentions: false,
      auditLogReason: `Barudak Waluh MOTW winner (${options.week})`,
      schema: AnyDiscordSuccessSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    }).catch(() => {});
  }

  const staffWebhookBinding = options.config.webhooks.staff;
  const rawWebhook = staffWebhookBinding ? options.env[staffWebhookBinding] : undefined;
  if (typeof rawWebhook === 'string' && parseDiscordWebhookPath(rawWebhook)) {
    await postDiscordWebhook({
      webhookUrl: rawWebhook,
      payload: {
        content: `Selamat kepada Member of the Week (${options.week}): user ID \`${options.winnerId}\`! Lihat di ${options.config.site.url}/dashboard`,
      },
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    }).catch(() => {});
  }
}

/**
 * Announces the Member of the Week winner for the current week (idempotent; used by both
 * the Sunday 20:00 scheduler job and `POST /api/owner/motw/announce`).
 */
export async function announceMotwWinner(options: {
  db: D1Database;
  config: HubConfig;
  env: Record<string, unknown>;
  appVersion: string;
  nowSeconds: number;
  overrideWinnerId?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<MotwWinner | null> {
  if (!options.config.modules.community) {
    return null;
  }
  const { week } = getMotwWeekInfo(options.nowSeconds, options.config.site.timezone);

  const existing = await options.db
    .prepare('SELECT week, user_id, announced_at FROM motw_winners WHERE week = ?1')
    .bind(week)
    .first<{ week: string; user_id: string; announced_at: number }>();
  if (existing) {
    return { week: existing.week, userId: existing.user_id, announcedAt: existing.announced_at };
  }

  let winnerId = options.overrideWinnerId ?? null;
  if (!winnerId) {
    const rows = await options.db
      .prepare(
        `SELECT n.nominee_id, MIN(n.created_at) AS earliest_at,
                (SELECT COUNT(*) FROM motw_votes v WHERE v.week = n.week AND v.nominee_id = n.nominee_id) AS votes
         FROM motw_nominations n
         WHERE n.week = ?1
         GROUP BY n.nominee_id`,
      )
      .bind(week)
      .all<{ nominee_id: string; earliest_at: number; votes: number }>();

    winnerId = pickMotwWinner(
      (rows.results ?? []).map((r) => ({
        nomineeId: r.nominee_id,
        votes: Number(r.votes ?? 0),
        earliestNominationAt: Number(r.earliest_at ?? 0),
      })),
    );
  }
  if (!winnerId) {
    return null;
  }

  const prevWinner = await options.db
    .prepare('SELECT user_id FROM motw_winners WHERE week < ?1 ORDER BY week DESC LIMIT 1')
    .bind(week)
    .first<{ user_id: string }>();

  await options.db
    .prepare(
      `INSERT INTO motw_winners (week, user_id, announced_at)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(week) DO NOTHING`,
    )
    .bind(week, winnerId, options.nowSeconds)
    .run();

  await rotateMotwRoleAndAnnounce({
    db: options.db,
    config: options.config,
    env: options.env,
    week,
    winnerId,
    previousWinnerId: prevWinner?.user_id ?? null,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  return { week, userId: winnerId, announcedAt: options.nowSeconds };
}

/** GET /api/motw (`TB-020` / `BW-21`): returns nominees with hidden vote counts until announced. */
export async function handleGetMotw(
  options: MotwRouteOptions,
): Promise<{ payload: MotwStateResponse; isAuthenticated: boolean }> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  let viewerId: string | null = null;
  const pepper =
    typeof options.env.SESSION_PEPPER === 'string' ? options.env.SESSION_PEPPER.trim() : '';
  if (pepper) {
    const sess = await resolveAuthenticatedSession(options.request, {
      db: options.db,
      pepper,
      environment: options.environment,
      nowSeconds: now,
    });
    viewerId = sess?.userId ?? null;
  }
  const payload = await buildMotwState(options.db, options.config, now, viewerId);
  return { payload, isAuthenticated: viewerId !== null };
}

/** POST /api/motw/nominate (`TB-020` / `BW-21`): Mon–Sat, 1 nomination/member/week, no self-nomination. */
export async function handleNominateMotw(options: MotwRouteOptions): Promise<MotwStateResponse> {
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
    namespace: 'api_motw_nominate',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 5,
    windowSeconds: 3600,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/motw/nominate' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many nomination attempts',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const { week, votingOpen } = getMotwWeekInfo(now, options.config.site.timezone);
  const announced = await options.db
    .prepare('SELECT week FROM motw_winners WHERE week = ?1')
    .bind(week)
    .first<{ week: string }>();
  if (!votingOpen || announced) {
    throw new AppError({
      status: 409,
      code: 'BAD_REQUEST',
      message: 'Nominations are closed for this week',
    });
  }

  const parsed = MotwNominateRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid nomination payload' });
  }
  if (parsed.data.nomineeId === authorized.user.id) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'You cannot nominate yourself',
    });
  }
  const safeReason = sanitizeMotwReason(parsed.data.reason);
  if (safeReason.length < 5) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Nomination reason is too short',
    });
  }

  await options.db
    .prepare(
      `INSERT INTO motw_nominations (week, nominee_id, nominator_id, reason, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(week, nominator_id) DO UPDATE SET
         nominee_id = excluded.nominee_id,
         reason = excluded.reason,
         created_at = excluded.created_at`,
    )
    .bind(week, parsed.data.nomineeId, authorized.user.id, safeReason, now)
    .run();

  return buildMotwState(options.db, options.config, now, authorized.user.id);
}

/** POST /api/motw/vote (`TB-020` / `BW-21`): Mon–Sat, 1 vote/member/week, no self-vote, >= 7-day member. */
export async function handleVoteMotw(options: MotwRouteOptions): Promise<MotwStateResponse> {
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
    namespace: 'api_motw_vote',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 20,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/motw/vote' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many vote attempts',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const { week, votingOpen } = getMotwWeekInfo(now, options.config.site.timezone);
  const announced = await options.db
    .prepare('SELECT week FROM motw_winners WHERE week = ?1')
    .bind(week)
    .first<{ week: string }>();
  if (!votingOpen || announced) {
    throw new AppError({
      status: 409,
      code: 'BAD_REQUEST',
      message: 'Voting is closed for this week',
    });
  }

  const parsed = MotwVoteRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid vote payload' });
  }
  if (parsed.data.nomineeId === authorized.user.id) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Self-votes are not allowed' });
  }

  await checkVoterMembershipAge({
    userId: authorized.user.id,
    config: options.config,
    env: options.env,
    appVersion: options.appVersion,
    now,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  const isNominee = await options.db
    .prepare('SELECT nominee_id FROM motw_nominations WHERE week = ?1 AND nominee_id = ?2 LIMIT 1')
    .bind(week, parsed.data.nomineeId)
    .first<{ nominee_id: string }>();
  if (!isNominee) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Nominee not found for this week',
    });
  }

  await options.db
    .prepare(
      `INSERT INTO motw_votes (week, voter_id, nominee_id)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(week, voter_id) DO UPDATE SET nominee_id = excluded.nominee_id`,
    )
    .bind(week, authorized.user.id, parsed.data.nomineeId)
    .run();

  return buildMotwState(options.db, options.config, now, authorized.user.id);
}

/** POST /api/owner/motw/announce (`TB-020` / `BW-21`): Owner announces winner early. */
export async function handleOwnerAnnounceMotw(
  options: MotwRouteOptions,
): Promise<MotwStateResponse> {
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
    minimumRole: 'owner',
    requireCsrf: true,
    requireFreshLogin: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_owner_motw_announce',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 10,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/owner/motw/announce' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many announce requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  let overrideWinnerId: string | undefined;
  const contentType = options.request.headers.get('content-type') ?? '';
  if (contentType.toLowerCase().includes('application/json')) {
    const parsed = MotwOwnerAnnounceRequestSchema.safeParse(await readBoundedJson(options.request));
    if (!parsed.success) {
      throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid announce payload' });
    }
    overrideWinnerId = parsed.data.winnerUserId;
  }

  const winner = await announceMotwWinner({
    db: options.db,
    config: options.config,
    env: options.env,
    appVersion: options.appVersion,
    nowSeconds: now,
    overrideWinnerId,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });
  if (!winner) {
    throw new AppError({ status: 409, code: 'BAD_REQUEST', message: 'No nominees to announce' });
  }

  await recordAuditLog({
    db: options.db,
    actorId: authorized.user.id,
    action: 'motw_announced',
    target: winner.userId,
    detail: { week: winner.week, manual: true },
    nowSeconds: () => now,
  });

  return buildMotwState(options.db, options.config, now, authorized.user.id);
}

/** DELETE /api/owner/motw/announce (`TB-020` / `BW-21`): Owner undoes current week's announcement. */
export async function handleOwnerUndoMotw(options: MotwRouteOptions): Promise<MotwStateResponse> {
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
    minimumRole: 'owner',
    requireCsrf: true,
    requireFreshLogin: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_owner_motw_undo',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 10,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'DELETE /api/owner/motw/announce' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many undo requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const { week } = getMotwWeekInfo(now, options.config.site.timezone);
  const existing = await options.db
    .prepare('SELECT user_id FROM motw_winners WHERE week = ?1')
    .bind(week)
    .first<{ user_id: string }>();
  if (!existing) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'No winner announced this week',
    });
  }

  await options.db.prepare('DELETE FROM motw_winners WHERE week = ?1').bind(week).run();

  const roleId = options.config.discord.roleIds.memberOfTheWeek;
  const botToken = getBotToken(options.env);
  if (botToken && SNOWFLAKE_RE.test(roleId) && SNOWFLAKE_RE.test(options.config.discord.guildId)) {
    await discordFetch({
      path: `/guilds/${options.config.discord.guildId}/members/${existing.user_id}/roles/${roleId}`,
      method: 'DELETE',
      auth: 'bot',
      botToken,
      includeAllowedMentions: false,
      auditLogReason: `Barudak Waluh MOTW undo (${week})`,
      schema: AnyDiscordSuccessSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    }).catch(() => {});
  }

  await recordAuditLog({
    db: options.db,
    actorId: authorized.user.id,
    action: 'motw_announcement_undone',
    target: existing.user_id,
    detail: { week },
    nowSeconds: () => now,
  });

  return buildMotwState(options.db, options.config, now, authorized.user.id);
}
