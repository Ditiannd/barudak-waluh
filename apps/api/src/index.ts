import { Hono } from 'hono';
import {
  createHealthPayload,
  validateHubConfig,
  validateWorkerEnv,
  type ApiError,
  type ConfigValidationResult,
  type HubConfig,
} from '@barudak-waluh/shared';
import hubConfig from '../../../hub.config';
import {
  handleAuthCallback,
  handleAuthLogin,
  handleAuthLogout,
  handleAuthLogoutAll,
  handleGetMe,
} from './auth/oauth';
import { handleDiscordInteraction } from './interactions/handler';
import { sendStaffAlert } from './lib/alerts';
import { AppError, mapErrorToEnvelope } from './lib/errors';
import { isReadOnlyMode } from './lib/kill-switch';
import { createLogger } from './lib/logger';
import { checkD1Health } from './lib/monitoring';
import type { CloudflareImagesBinding, ImageReencodeFn } from './lib/media-storage';
import { securityHeadersMiddleware, applySecurityHeaders } from './middleware/security-headers';
import {
  EVENTS_CACHE_CONTROL,
  fetchScheduledEvents,
  handleGetMyEventRsvps,
  handleJoinEventRsvp,
  handleLeaveEventRsvp,
} from './routes/events';
import {
  EXPRESSIONS_CACHE_CONTROL,
  FORUM_FAQ_CACHE_CONTROL,
  fetchForumFaq,
  fetchGuildExpressions,
} from './routes/expressions-faq';
import { FEED_CACHE_CONTROL, fetchChannelFeed } from './routes/feed';
import { handleFormSubmission } from './routes/forms';
import {
  GUEST_THREAD_CACHE_CONTROL,
  fetchGuestThread,
  handleCreateGuestSession,
  handlePostGuestMessage,
} from './routes/guest-chat';
import { handleGetAuditLog } from './routes/audit-log';
import { handleExecuteModAction, handleGetModActions } from './routes/moderation';
import { BOOSTERS_CACHE_CONTROL, fetchBoosters } from './routes/boosters';
import {
  BIRTHDAYS_TODAY_CACHE_CONTROL,
  handleDeleteMyBirthday,
  handleGetMyBirthday,
  handleGetTodayBirthdays,
  handlePutMyBirthday,
} from './routes/birthdays';
import {
  handleEnterGiveaway,
  handleGetGiveaways,
  handleGiveawayButtonInteraction,
  handleOwnerRerollGiveaway,
  handlePollButtonInteraction,
  handleStaffCreateGiveaway,
  handleStaffEndGiveaway,
} from './routes/giveaways';
import {
  handleGetMotw,
  handleNominateMotw,
  handleOwnerAnnounceMotw,
  handleOwnerUndoMotw,
  handleVoteMotw,
} from './routes/motw';
import {
  handleCreateIdea,
  handleGetIdeas,
  handleStaffPatchIdea,
  handleVoteIdea,
} from './routes/ideas';
import {
  handleCloseLfgPost,
  handleCreateLfgPost,
  handleGetLfgPosts,
  handleJoinLfgPost,
  handleLeaveLfgPost,
  handleMabarButtonInteraction,
  handleMabarSlashCommand,
} from './routes/lfg';
import {
  handleGetOwnerBots,
  handleGetOwnerHealth,
  handleGetOwnerLinks,
  handlePutOwnerBot,
  handlePutOwnerFlag,
} from './routes/owner';
import {
  SITE_CONTENT_CACHE_CONTROL,
  handleGetOwnerSiteContent,
  handleGetPublicSiteContent,
  handlePutOwnerSiteContent,
} from './routes/site-content';
import { handleGetOwnerPageViews, handleRecordPageView } from './routes/page-views';
import { PEEK_CACHE_CONTROL, fetchChatPeek } from './routes/peek';
import {
  handleCreateAppeal,
  handleCreateReport,
  handleGetMyReports,
  handleGetStaffQueue,
  handlePatchStaffQueueItem,
} from './routes/queue';
import {
  handleDeleteMyData,
  handleExportMyData,
  handleGetProfile,
  handlePostConsent,
  handlePutProfile,
} from './routes/privacy';
import { handleGetStaffRaid, handlePostStaffRaidLockdown } from './routes/raid';
import { handleGetWelcome, handlePatchWelcome } from './routes/welcome';
import {
  LIVE_STREAMS_CACHE_CONTROL,
  handleCreateSong,
  handleDeleteSong,
  handleGetLiveStreams,
  handleGetSongs,
  handleVoteSong,
} from './routes/playlist-streams';
import {
  handleCreateShowcase,
  handleDeleteShowcase,
  handleGetShowcase,
  handleReportShowcase,
  handleServeMedia,
  handleStaffGetShowcase,
  handleStaffReviewShowcase,
} from './routes/showcase';
import { handleShortLinkRedirect } from './routes/short-links';
import {
  handleDeleteGuestMessage,
  handleGetStaffGuestChat,
  handleMuteGuestSession,
  handleToggleGuestChat,
} from './routes/staff-guest';
import { STATS_HOURS_CACHE_CONTROL, fetchHourlyStats } from './routes/stats';
import { STATUS_CACHE_CONTROL, fetchInviteStatus } from './routes/status';
import { runScheduledTick } from './scheduler/tick';

export interface WorkerBindings {
  ASSETS?: Fetcher;
  DB?: D1Database;
  MEDIA?: R2Bucket;
  IMAGES?: CloudflareImagesBinding;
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

export interface CreateAppOptions {
  hubConfig?: HubConfig | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
  reencodeImage?: ImageReencodeFn | undefined;
}

const APP_VERSION = '1.0.0';
const WORKER_PROTECTED_PREFIXES = ['/api', '/auth', '/discord', '/join', '/internal'] as const;

function getEnvironmentName(envRecord: Record<string, unknown>): string {
  return typeof envRecord.ENVIRONMENT === 'string' && envRecord.ENVIRONMENT.trim().length > 0
    ? envRecord.ENVIRONMENT.trim()
    : 'local';
}

function isProtectedWorkerPath(pathname: string): boolean {
  return WORKER_PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function isTokensPath(pathname: string): boolean {
  return pathname === '/tokens' || pathname.startsWith('/tokens/');
}

/** Builds the Hono Worker application with optional dependency overrides for testing. */
export function createApp(options: CreateAppOptions = {}): Hono<{ Bindings: WorkerBindings }> {
  const activeHubConfig = options.hubConfig ?? hubConfig;
  const configValidationCache = new Map<string, ConfigValidationResult<HubConfig>>();

  function getCachedHubConfig(environment: string): ConfigValidationResult<HubConfig> {
    const existing = configValidationCache.get(environment);
    if (existing) {
      return existing;
    }
    const result = validateHubConfig(activeHubConfig, { environment });
    configValidationCache.set(environment, result);
    return result;
  }

  const app = new Hono<{ Bindings: WorkerBindings }>();

  app.use('*', securityHeadersMiddleware);

  app.use('*', async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const rawEnvironment = getEnvironmentName(envRecord);

    if (rawEnvironment === 'production' && isTokensPath(pathname)) {
      throw new AppError({
        status: 404,
        code: 'NOT_FOUND',
        message: 'Resource not found',
      });
    }

    if (isProtectedWorkerPath(pathname)) {
      const configResult = getCachedHubConfig(rawEnvironment);
      if (!configResult.success) {
        throw new AppError({
          status: 503,
          code: 'UNAVAILABLE',
          message: 'Service configuration is invalid',
        });
      }

      const envResult = validateWorkerEnv(envRecord, configResult.data);
      if (!envResult.success) {
        throw new AppError({
          status: 503,
          code: 'UNAVAILABLE',
          message: 'Service environment is incomplete',
        });
      }
    }

    // Global no-deploy read-only kill switch blocks all state-changing /api/* writes (SECURITY.md §8),
    // except Owner recovery on PUT /api/owner/flags/read_only_mode (gated by live owner role + CSRF + fresh login).
    const method = c.req.method.toUpperCase();
    const isOwnerReadOnlyRecovery =
      method === 'PUT' && pathname === '/api/owner/flags/read_only_mode';
    if (
      (pathname === '/api' || pathname.startsWith('/api/')) &&
      method !== 'GET' &&
      method !== 'HEAD' &&
      method !== 'OPTIONS' &&
      !isOwnerReadOnlyRecovery &&
      (await isReadOnlyMode(c.env?.DB))
    ) {
      throw new AppError({
        status: 503,
        code: 'UNAVAILABLE',
        message: 'Service is temporarily in read-only mode',
        retryAfter: 60,
      });
    }

    await next();
  });

  app.onError((error, c) => {
    const pathname = new URL(c.req.url).pathname;
    const mapped = mapErrorToEnvelope(error);
    const logger = createLogger({ requestId: c.req.header('cf-ray') ?? undefined });

    logger.error('worker_request_error', {
      method: c.req.method,
      path: pathname,
      status: mapped.status,
      code: mapped.body.error.code,
      reason: error instanceof Error ? error.message : 'unknown_error',
    });

    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    if (mapped.retryAfter !== undefined) {
      headers.set('Retry-After', String(mapped.retryAfter));
    }

    const rawResponse = new Response(JSON.stringify(mapped.body), {
      status: mapped.status,
      headers,
    });
    return applySecurityHeaders(rawResponse, pathname);
  });

  app.get('/api/health', async (c) => {
    const health = await checkD1Health(c.env?.DB);
    if (!health.ok) {
      await sendStaffAlert({
        config: activeHubConfig,
        env: (c.env ?? {}) as Record<string, unknown>,
        kind: 'job_failed',
        severity: 'critical',
        summary: 'Health check failed: D1 database probe returned an error.',
        detail: { check: 'd1', status: health.checks.d1 },
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      throw new AppError({
        status: 503,
        code: 'UNAVAILABLE',
        message: 'Health check failed',
      });
    }
    return c.json(
      {
        ...createHealthPayload(APP_VERSION),
        checks: health.checks,
      },
      200,
      {
        'Cache-Control': 'no-store',
      },
    );
  });

  // Explicitly deny cross-origin CORS preflight probes without emitting CORS headers (SECURITY.md §4.3).
  app.options('/api/*', () => {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin requests are not allowed',
    });
  });

  app.options('/auth/*', () => {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin requests are not allowed',
    });
  });

  if (activeHubConfig.modules.live) {
    app.get('/api/status', async (c) => {
      const statusPayload = await fetchInviteStatus({
        config: activeHubConfig,
        db: c.env?.DB,
        appVersion: APP_VERSION,
        botToken: c.env?.DISCORD_BOT_TOKEN,
        fetchFn: options.fetchFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(statusPayload, 200, {
        'Cache-Control': STATUS_CACHE_CONTROL,
      });
    });

    app.get('/api/stats/hours', async (c) => {
      const statsPayload = await fetchHourlyStats({
        config: activeHubConfig,
        db: c.env?.DB,
        nowSeconds: options.nowSeconds,
      });
      return c.json(statsPayload, 200, {
        'Cache-Control': STATS_HOURS_CACHE_CONTROL,
      });
    });

    app.get('/api/events', async (c) => {
      const eventsPayload = await fetchScheduledEvents({
        config: activeHubConfig,
        db: c.env?.DB,
        botToken: c.env?.DISCORD_BOT_TOKEN,
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(eventsPayload, 200, {
        'Cache-Control': EVENTS_CACHE_CONTROL,
      });
    });

    app.get('/api/events/rsvps', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const payload = await handleGetMyEventRsvps({
        request: c.req.raw,
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        nowSeconds: options.nowSeconds,
      });
      return c.json(payload, 200, {
        'Cache-Control': 'private, no-store',
      });
    });

    app.post('/api/events/:id/rsvp', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const payload = await handleJoinEventRsvp({
        request: c.req.raw,
        rawEventId: c.req.param('id'),
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        nowSeconds: options.nowSeconds,
      });
      return c.json(payload, 200, {
        'Cache-Control': 'no-store',
      });
    });

    app.delete('/api/events/:id/rsvp', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const payload = await handleLeaveEventRsvp({
        request: c.req.raw,
        rawEventId: c.req.param('id'),
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        nowSeconds: options.nowSeconds,
      });
      return c.json(payload, 200, {
        'Cache-Control': 'no-store',
      });
    });
  }

  app.get('/api/feed/:key', async (c) => {
    const feedPayload = await fetchChannelFeed({
      rawKey: c.req.param('key'),
      config: activeHubConfig,
      db: c.env?.DB,
      botToken: c.env?.DISCORD_BOT_TOKEN,
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(feedPayload, 200, {
      'Cache-Control': FEED_CACHE_CONTROL,
    });
  });

  if (activeHubConfig.modules.community || activeHubConfig.modules.home) {
    app.get('/api/expressions', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const payload = await fetchGuildExpressions({
        request: c.req.raw,
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(payload, 200, {
        'Cache-Control': EXPRESSIONS_CACHE_CONTROL,
      });
    });

    app.get('/api/forum-faq', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const payload = await fetchForumFaq({
        request: c.req.raw,
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(payload, 200, {
        'Cache-Control': FORUM_FAQ_CACHE_CONTROL,
      });
    });
  }

  if (activeHubConfig.modules.peek) {
    app.get('/api/peek', async (c) => {
      const peekPayload = await fetchChatPeek({
        config: activeHubConfig,
        db: c.env?.DB,
        botToken: c.env?.DISCORD_BOT_TOKEN,
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(peekPayload, 200, {
        'Cache-Control': PEEK_CACHE_CONTROL,
      });
    });
  }

  if (activeHubConfig.modules.guestChat) {
    app.post('/api/guest/session', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const result = await handleCreateGuestSession({
        request: c.req.raw,
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(result.body, 201, {
        'Cache-Control': 'no-store',
        'Set-Cookie': result.setCookieHeader,
      });
    });

    app.post('/api/guest/messages', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const result = await handlePostGuestMessage({
        request: c.req.raw,
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(result, 201, {
        'Cache-Control': 'no-store',
      });
    });

    app.get('/api/guest/thread', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const threadPayload = await fetchGuestThread({
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(threadPayload, 200, {
        'Cache-Control': GUEST_THREAD_CACHE_CONTROL,
      });
    });
  }

  app.post('/api/forms/:type', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const result = await handleFormSubmission({
      request: c.req.raw,
      rawType: c.req.param('type'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(result, 202, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/join', async (c) =>
    handleShortLinkRedirect({
      config: activeHubConfig,
      db: c.env?.DB,
      nowSeconds: options.nowSeconds,
      requestId: c.req.header('cf-ray') ?? undefined,
    }),
  );

  app.get('/join/', async (c) =>
    handleShortLinkRedirect({
      config: activeHubConfig,
      db: c.env?.DB,
      nowSeconds: options.nowSeconds,
      requestId: c.req.header('cf-ray') ?? undefined,
    }),
  );

  app.get('/join/:source', async (c) =>
    handleShortLinkRedirect({
      rawSource: c.req.param('source'),
      config: activeHubConfig,
      db: c.env?.DB,
      nowSeconds: options.nowSeconds,
      requestId: c.req.header('cf-ray') ?? undefined,
    }),
  );

  app.all('/join/*', (c) => {
    const payload: ApiError = {
      error: {
        code: 'NOT_FOUND',
        message: 'Short link not found',
      },
    };
    return c.json(payload, 404, { 'Cache-Control': 'no-store' });
  });

  app.get('/auth/login', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    return handleAuthLogin({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
  });

  app.get('/auth/callback', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    return handleAuthCallback({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
  });

  app.post('/auth/logout', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    return handleAuthLogout({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
  });

  app.post('/auth/logout-all', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    return handleAuthLogoutAll({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
  });

  app.get('/api/me', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetMe({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.get('/api/me/export', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleExportMyData({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'attachment; filename="barudak-waluh-data.json"',
    });
  });

  app.delete('/api/me', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    return handleDeleteMyData({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      environment: getEnvironmentName(envRecord),
      nowSeconds: options.nowSeconds,
    });
  });

  app.post('/api/consent', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePostConsent({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/profile', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetProfile({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.put('/api/profile', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePutProfile({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  if (activeHubConfig.modules.dashboard) {
    app.get('/api/mod/audit', async (c) => {
      const envRecord = (c.env ?? {}) as Record<string, unknown>;
      const payload = await handleGetAuditLog({
        request: c.req.raw,
        config: activeHubConfig,
        env: envRecord,
        db: c.env?.DB,
        environment: getEnvironmentName(envRecord),
        appVersion: APP_VERSION,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        nowSeconds: options.nowSeconds,
      });
      return c.json(payload, 200, {
        'Cache-Control': 'private, no-store',
      });
    });
  }

  app.get('/api/staff/mod-actions', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetModActions({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.post('/api/staff/mod-actions', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleExecuteModAction({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, {
      'Cache-Control': 'no-store',
    });
  });

  app.post('/api/appeals', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleCreateAppeal({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, {
      'Cache-Control': 'no-store',
    });
  });

  app.post('/api/reports', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleCreateReport({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/my/reports', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetMyReports({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.get('/api/staff/queue', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetStaffQueue({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.patch('/api/staff/queue/:id', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePatchStaffQueueItem({
      request: c.req.raw,
      rawItemId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/staff/guest-chat', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetStaffGuestChat({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.put('/api/staff/guest-chat', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleToggleGuestChat({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.post('/api/staff/guests/:hash/mute', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleMuteGuestSession({
      request: c.req.raw,
      rawSessionHash: c.req.param('hash'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.post('/api/staff/messages/:id/delete', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleDeleteGuestMessage({
      request: c.req.raw,
      rawMessageId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/welcome', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetWelcome({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.patch('/api/welcome', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePatchWelcome({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/staff/raid', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetStaffRaid({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.post('/api/staff/raid/lockdown', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePostStaffRaidLockdown({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/owner/health', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetOwnerHealth({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.put('/api/owner/flags/:key', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePutOwnerFlag({
      request: c.req.raw,
      rawKey: c.req.param('key'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/owner/bots', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetOwnerBots({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.put('/api/owner/bots', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePutOwnerBot({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/content', async (c) => {
    const payload = await handleGetPublicSiteContent({
      request: c.req.raw,
      config: activeHubConfig,
      db: c.env?.DB,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': SITE_CONTENT_CACHE_CONTROL,
    });
  });

  app.get('/api/owner/content', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetOwnerSiteContent({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.put('/api/owner/content/:key', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePutOwnerSiteContent({
      request: c.req.raw,
      rawKey: c.req.param('key'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/owner/links', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetOwnerLinks({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.post('/api/metrics/pageview', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    return handleRecordPageView({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      nowSeconds: options.nowSeconds,
    });
  });

  app.get('/api/owner/pageviews', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetOwnerPageViews({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': 'private, no-store',
    });
  });

  app.get('/api/lfg', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const { payload, isAuthenticated } = await handleGetLfgPosts({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': isAuthenticated ? 'private, no-store' : 'public, s-maxage=15',
    });
  });

  app.post('/api/lfg', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleCreateLfgPost({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/lfg/:id/join', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleJoinLfgPost({
      request: c.req.raw,
      rawPostId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.delete('/api/lfg/:id/join', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleLeaveLfgPost({
      request: c.req.raw,
      rawPostId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.delete('/api/lfg/:id', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleCloseLfgPost({
      request: c.req.raw,
      rawPostId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/ideas', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const { payload, isAuthenticated } = await handleGetIdeas({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': isAuthenticated ? 'private, no-store' : 'public, s-maxage=30',
    });
  });

  app.post('/api/ideas', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleCreateIdea({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/ideas/:id/vote', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleVoteIdea({
      request: c.req.raw,
      rawIdeaId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.patch('/api/staff/ideas/:id', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleStaffPatchIdea({
      request: c.req.raw,
      rawIdeaId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/motw', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const { payload, isAuthenticated } = await handleGetMotw({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': isAuthenticated ? 'private, no-store' : 'public, s-maxage=30',
    });
  });

  app.post('/api/motw/nominate', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleNominateMotw({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/motw/vote', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleVoteMotw({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/owner/motw/announce', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleOwnerAnnounceMotw({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.delete('/api/owner/motw/announce', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleOwnerUndoMotw({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/giveaways', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const { payload, isAuthenticated } = await handleGetGiveaways({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': isAuthenticated ? 'private, no-store' : 'public, s-maxage=15',
    });
  });

  app.post('/api/giveaways/:id/enter', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleEnterGiveaway({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/staff/giveaways', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleStaffCreateGiveaway({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/staff/giveaways/:id/end', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleStaffEndGiveaway({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/owner/giveaways/:id/reroll', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleOwnerRerollGiveaway({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/birthday', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetMyBirthday({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'private, no-store' });
  });

  app.put('/api/birthday', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handlePutMyBirthday({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.delete('/api/birthday', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleDeleteMyBirthday({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/boosters', async (c) => {
    const payload = await fetchBoosters({
      config: activeHubConfig,
      db: c.env?.DB,
      botToken: c.env?.DISCORD_BOT_TOKEN,
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': BOOSTERS_CACHE_CONTROL });
  });

  app.get('/api/birthdays/today', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleGetTodayBirthdays({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': BIRTHDAYS_TODAY_CACHE_CONTROL });
  });

  app.get('/api/live/streams', async (c) => {
    const payload = await handleGetLiveStreams({
      config: activeHubConfig,
      db: c.env?.DB,
      fetchFn: options.fetchFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': LIVE_STREAMS_CACHE_CONTROL });
  });

  app.get('/api/songs', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const { payload, isAuthenticated } = await handleGetSongs({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': isAuthenticated ? 'private, no-store' : 'public, s-maxage=30',
    });
  });

  app.post('/api/songs', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleCreateSong({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/songs/:id/vote', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleVoteSong({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.delete('/api/songs/:id', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleDeleteSong({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/showcase', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const { payload, isAuthenticated } = await handleGetShowcase({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      imagesBinding: c.env?.IMAGES,
      reencodeImage: options.reencodeImage,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
      'Cache-Control': isAuthenticated ? 'private, no-store' : 'public, s-maxage=60',
    });
  });

  app.post('/api/showcase', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleCreateShowcase({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      imagesBinding: c.env?.IMAGES,
      reencodeImage: options.reencodeImage,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 201, { 'Cache-Control': 'no-store' });
  });

  app.delete('/api/showcase/:id', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleDeleteShowcase({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.post('/api/showcase/:id/report', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleReportShowcase({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/staff/showcase', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleStaffGetShowcase({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'private, no-store' });
  });

  app.patch('/api/staff/showcase/:id', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleStaffReviewShowcase({
      request: c.req.raw,
      rawId: c.req.param('id'),
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  });

  app.get('/api/media/:prefix/:filename', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const rawKey = `${c.req.param('prefix')}/${c.req.param('filename')}`;
    return handleServeMedia({
      request: c.req.raw,
      rawKey,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      mediaBucket: c.env?.MEDIA,
      environment: getEnvironmentName(envRecord),
      appVersion: APP_VERSION,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
  });

  app.post('/discord/interactions', async (c) => {
    const envRecord = (c.env ?? {}) as Record<string, unknown>;
    const payload = await handleDiscordInteraction({
      request: c.req.raw,
      config: activeHubConfig,
      env: envRecord,
      db: c.env?.DB,
      appVersion: APP_VERSION,
      commands: {
        mabar: handleMabarSlashCommand,
      },
      components: {
        mabar: handleMabarButtonInteraction,
        giveaway: handleGiveawayButtonInteraction,
        poll: handlePollButtonInteraction,
      },
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    return c.json(payload, 200, {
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
    return c.json(payload, 404, { 'Cache-Control': 'no-store' });
  });

  app.all('/auth/*', (c) => {
    const payload: ApiError = {
      error: {
        code: 'NOT_FOUND',
        message: 'Auth endpoint not found',
      },
    };
    return c.json(payload, 404, { 'Cache-Control': 'no-store' });
  });

  app.all('*', async (c) => {
    if (c.env?.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    const payload: ApiError = {
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
      },
    };
    return c.json(payload, 404, { 'Cache-Control': 'no-store' });
  });

  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    env: WorkerBindings,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      runScheduledTick({
        scheduledTimeMs: controller.scheduledTime,
        config: hubConfig,
        env: (env ?? {}) as Record<string, unknown>,
        db: env?.DB,
        appVersion: APP_VERSION,
      }),
    );
  },
};
