import {
  DiscordWidgetResponseSchema,
  HOURLY_STATS_RETENTION_DAYS,
  PAGE_VIEW_RETENTION_DAYS,
  computeRetentionCutoffDay,
  getZonedClockParts,
  resolveScheduledJobs,
  transformWidgetSnapshot,
  z,
  type CachedRaidSnapshot,
  type HubConfig,
  type SchedulerJobName,
} from '@barudak-waluh/shared';
import { purgeExpiredOAuthStates, purgeExpiredSessions } from '../auth/sessions';
import { purgeExpiredCache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { purgeExpiredAuditLog, purgeExpiredSecurityEvents } from '../lib/audit';
import { createLogger } from '../lib/logger';
import { runMonitoredJob } from '../lib/monitoring';
import { purgeExpiredRateLimits } from '../lib/rate-limit';
import { sendDailyBirthdayGreeting } from '../routes/birthdays';
import { drawDueGiveaways, purgeExpiredGiveaways } from '../routes/giveaways';
import { purgeExpiredGuestMessages } from '../routes/guest-chat';
import { expireStaleLfgPosts, purgeExpiredLfgPosts } from '../routes/lfg';
import { announceMotwWinner } from '../routes/motw';
import { purgeExpiredPageViews } from '../routes/page-views';
import { runRaidCheck } from '../routes/raid';

export interface HourlySnapshotResult {
  day: string;
  hour: number;
  peopleOnline: number;
  voicePeople: number;
}

export interface RunScheduledTickOptions {
  scheduledTimeMs: number;
  config: HubConfig;
  env: Record<string, unknown>;
  db?: D1Database | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

export interface ScheduledTickReport {
  day: string;
  hour: number;
  minute: number;
  jobsExecuted: SchedulerJobName[];
  snapshot?: HourlySnapshotResult | undefined;
  purgedHourlyStats?: number | undefined;
  raidSnapshot?: CachedRaidSnapshot | null | undefined;
}

const DiscordGuildCountsSchema = z.object({
  id: z.string().min(1),
  approximate_presence_count: z.number().int().nonnegative().optional(),
  approximate_member_count: z.number().int().nonnegative().optional(),
});

function readBotToken(env?: Record<string, unknown>): string | null {
  const token = env?.DISCORD_BOT_TOKEN;
  return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
}

/**
 * Fetches online human counts via discordFetch() and upserts the hourly peak into `hourly_stats`.
 * Uses Bot-authenticated `GET /guilds/:id?with_counts=true` when `botToken` is configured so
 * Cloudflare Workers stay on the bot's own 50 req/s bucket instead of shared-IP unauthenticated
 * rate limits (FACTS.md #55); falls back to public `widget.json` when no bot token is set.
 */
export async function recordHourlyStatsSnapshot(options: {
  config: HubConfig;
  db: D1Database;
  appVersion: string;
  nowSeconds: number;
  botToken?: string | null | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<HourlySnapshotResult> {
  const botToken = options.botToken?.trim() || null;
  let peopleOnline: number;
  let voicePeople = 0;

  if (botToken) {
    const guildRes = await discordFetch({
      path: `/guilds/${options.config.discord.guildId}?with_counts=true`,
      auth: 'bot',
      botToken,
      schema: DiscordGuildCountsSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    const rawOnline = guildRes.data.approximate_presence_count ?? 0;
    peopleOnline = Math.max(0, rawOnline - options.config.discord.botCount);
  } else {
    const result = await discordFetch({
      path: `/guilds/${options.config.discord.guildId}/widget.json`,
      auth: 'none',
      schema: DiscordWidgetResponseSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });

    const snapshot = transformWidgetSnapshot(
      result.data,
      options.config.discord.hiddenMembers,
      new Date(options.nowSeconds * 1000),
    );
    peopleOnline = snapshot.onlineHumans;
    voicePeople = snapshot.voiceChannels.reduce((sum, ch) => sum + ch.members.length, 0);
  }

  const { day, hour } = getZonedClockParts(options.nowSeconds, options.config.site.timezone);

  await options.db
    .prepare(
      `INSERT INTO hourly_stats (day, hour, people_online, voice_people)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (day, hour) DO UPDATE SET
         people_online = MAX(people_online, excluded.people_online),
         voice_people = MAX(voice_people, excluded.voice_people)`,
    )
    .bind(day, hour, peopleOnline, voicePeople)
    .run();

  return {
    day,
    hour,
    peopleOnline,
    voicePeople,
  };
}

/** Deletes `hourly_stats` rows older than the 8-week retention cutoff (docs/DESIGN.md §7). */
export async function purgeExpiredHourlyStats(db: D1Database, cutoffDay: string): Promise<number> {
  const result = await db.prepare('DELETE FROM hourly_stats WHERE day < ?1').bind(cutoffDay).run();
  return result.meta.changes ?? 0;
}

/**
 * Runs one 5-minute scheduler tick, branching by configured timezone into due jobs.
 * Each active job runs inside `runMonitoredJob()` so failures record security_events and alert staff.
 */
export async function runScheduledTick(
  options: RunScheduledTickOptions,
): Promise<ScheduledTickReport> {
  const nowSeconds = Math.floor(options.scheduledTimeMs / 1000);
  const parts = getZonedClockParts(nowSeconds, options.config.site.timezone);
  const dueJobs = resolveScheduledJobs(parts);
  const logger = createLogger();

  let snapshot: HourlySnapshotResult | undefined;
  let purgedHourlyStats: number | undefined;
  let raidSnapshot: CachedRaidSnapshot | null | undefined;

  for (const jobName of dueJobs) {
    if (jobName === 'five_minute_checks' && options.db) {
      const db = options.db;
      raidSnapshot = await runMonitoredJob({
        jobName,
        config: options.config,
        env: options.env,
        db,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: () => nowSeconds,
        run: async () => {
          const raid = await runRaidCheck({
            config: options.config,
            env: options.env,
            db,
            appVersion: options.appVersion,
            nowSeconds,
            fetchFn: options.fetchFn,
            sleepFn: options.sleepFn,
          });
          await drawDueGiveaways({
            db,
            config: options.config,
            env: options.env,
            appVersion: options.appVersion,
            nowSeconds,
            fetchFn: options.fetchFn,
            sleepFn: options.sleepFn,
          });
          return raid;
        },
      });
    } else if (jobName === 'hourly_stats_snapshot' && options.db) {
      const db = options.db;
      snapshot = await runMonitoredJob({
        jobName,
        config: options.config,
        env: options.env,
        db,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: () => nowSeconds,
        run: () =>
          recordHourlyStatsSnapshot({
            config: options.config,
            db,
            appVersion: options.appVersion,
            nowSeconds,
            botToken: readBotToken(options.env),
            fetchFn: options.fetchFn,
            sleepFn: options.sleepFn,
          }),
      });
    } else if (jobName === 'hourly_maintenance' && options.db) {
      const db = options.db;
      await runMonitoredJob({
        jobName,
        config: options.config,
        env: options.env,
        db,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: () => nowSeconds,
        run: async () => {
          await purgeExpiredCache(db, nowSeconds);
          await purgeExpiredGuestMessages(db, nowSeconds);
          await purgeExpiredRateLimits(db, nowSeconds);
          await purgeExpiredSessions(db, nowSeconds);
          await purgeExpiredOAuthStates(db, nowSeconds);
          await expireStaleLfgPosts(db, nowSeconds);
        },
      });
    } else if (jobName === 'daily_midnight' && options.db) {
      const db = options.db;
      const cutoffDay = computeRetentionCutoffDay(
        nowSeconds,
        options.config.site.timezone,
        HOURLY_STATS_RETENTION_DAYS,
      );
      const pageViewsCutoffDay = computeRetentionCutoffDay(
        nowSeconds,
        options.config.site.timezone,
        PAGE_VIEW_RETENTION_DAYS,
      );
      purgedHourlyStats = await runMonitoredJob({
        jobName,
        config: options.config,
        env: options.env,
        db,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: () => nowSeconds,
        run: async () => {
          const purgedStats = await purgeExpiredHourlyStats(db, cutoffDay);
          await purgeExpiredPageViews(db, pageViewsCutoffDay);
          await purgeExpiredSecurityEvents(db, nowSeconds);
          await purgeExpiredAuditLog(db, nowSeconds);
          await purgeExpiredLfgPosts(db, nowSeconds);
          await purgeExpiredGiveaways(db, nowSeconds);
          await sendDailyBirthdayGreeting({
            db,
            config: options.config,
            env: options.env,
            appVersion: options.appVersion,
            nowSeconds,
            fetchFn: options.fetchFn,
            sleepFn: options.sleepFn,
          });
          return purgedStats;
        },
      });
    } else if (jobName === 'weekly_sunday_20' && options.db) {
      const db = options.db;
      await runMonitoredJob({
        jobName,
        config: options.config,
        env: options.env,
        db,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: () => nowSeconds,
        run: () =>
          announceMotwWinner({
            db,
            config: options.config,
            env: options.env,
            appVersion: options.appVersion,
            nowSeconds,
            fetchFn: options.fetchFn,
            sleepFn: options.sleepFn,
          }),
      });
    }
  }

  logger.info('scheduler_tick_complete', {
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    jobs: dueJobs,
  });

  return {
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    jobsExecuted: dueJobs,
    snapshot,
    purgedHourlyStats,
    raidSnapshot,
  };
}
