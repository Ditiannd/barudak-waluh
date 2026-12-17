import {
  CachedEventsDataSchema,
  DISCORD_APPLICATION_COMMAND_TYPES,
  DISCORD_INTERACTION_TYPES,
  DiscordInteractionPayloadSchema,
  buildInteractionMessageResponse,
  buildPongResponse,
  getInteractionActorId,
  getInteractionStringOption,
  getResolvedTargetMessage,
  isQuoteAuthorExcluded,
  isQuoteContextCommandName,
  parseShortLinkSource,
  resolveMemberRole,
  sanitizeQuoteAuthorName,
  sanitizeQuoteText,
  type DiscordInteractionPayload,
  type DiscordInteractionResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { sendStaffAlert } from '../lib/alerts';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { isReadOnlyMode } from '../lib/kill-switch';
import { invalidateQuotesCache } from '../routes/quotes';
import { claimInteractionId, verifyDiscordSignature } from './verify';

const MAX_INTERACTION_BODY_BYTES = 262_144;
const SIGNATURE_FAILURE_BURST_THRESHOLD = 5;
const SIGNATURE_FAILURE_BURST_WINDOW_SECONDS = 300;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();

export interface DiscordInteractionRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  appVersion: string;
  commands?: Readonly<Record<string, InteractionCommandHandler>> | undefined;
  components?: Readonly<Record<string, InteractionComponentHandler>> | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

export type InteractionCommandHandler = (
  payload: DiscordInteractionPayload,
  context: { config: HubConfig; db: D1Database | undefined; now: number },
) => Promise<DiscordInteractionResponse> | DiscordInteractionResponse;

export type InteractionComponentHandler = (
  payload: DiscordInteractionPayload,
  context: { config: HubConfig; db: D1Database | undefined; now: number },
) => Promise<DiscordInteractionResponse> | DiscordInteractionResponse;

async function recordSignatureFailure(options: {
  reason: string;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  appVersion: string;
  now: number;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<void> {
  if (!options.db) {
    return;
  }
  await recordSecurityEvent({
    db: options.db,
    kind: 'signature_failure',
    detail: { route: 'POST /discord/interactions', reason: options.reason },
    nowSeconds: () => options.now,
  });

  const since = options.now - SIGNATURE_FAILURE_BURST_WINDOW_SECONDS;
  const countRow = await options.db
    .prepare(
      "SELECT COUNT(*) AS n FROM security_events WHERE kind = 'signature_failure' AND created_at >= ?1",
    )
    .bind(since)
    .first<{ n: number }>();

  if (Number(countRow?.n ?? 0) >= SIGNATURE_FAILURE_BURST_THRESHOLD) {
    await sendStaffAlert({
      config: options.config,
      env: options.env,
      db: options.db,
      kind: 'signature_failure',
      severity: 'warning',
      summary: `Burst of ${countRow?.n ?? SIGNATURE_FAILURE_BURST_THRESHOLD} Discord interaction signature failures in 5 minutes.`,
      detail: { reason: options.reason, count5m: Number(countRow?.n ?? 0) },
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: () => options.now,
    }).catch(() => {
      // Alert failure must never change the 401 signature rejection response.
    });
  }
}

async function handleEventCommand(
  config: HubConfig,
  db: D1Database | undefined,
): Promise<DiscordInteractionResponse> {
  const liveUrl = `${config.site.url.replace(/\/+$/, '')}/#live`;
  if (db && SNOWFLAKE_RE.test(config.discord.guildId)) {
    const row = await db
      .prepare('SELECT value FROM cache_entries WHERE key = ?1')
      .bind(`events:guild:${config.discord.guildId}`)
      .first<{ value: string }>();
    if (row?.value) {
      try {
        const parsed = CachedEventsDataSchema.safeParse(JSON.parse(row.value));
        if (parsed.success && parsed.data.events.length > 0) {
          const lines = parsed.data.events.slice(0, 3).map((ev) => {
            const start = ev.scheduledStartTime.slice(0, 16).replace('T', ' ');
            return `- **${ev.name}** (${start} UTC)`;
          });
          return buildInteractionMessageResponse(
            `Event terdekat di ${config.site.name}:\n${lines.join('\n')}\nLihat selengkapnya: ${liveUrl}`,
            { ephemeral: true },
          );
        }
      } catch {
        // Fall through to calm link fallback if cached JSON is malformed.
      }
    }
  }
  return buildInteractionMessageResponse(
    `Belum ada jadwal event aktif saat ini. Cek jadwal terbaru di ${liveUrl}`,
    { ephemeral: true },
  );
}

function handleLinkCommand(
  payload: DiscordInteractionPayload,
  config: HubConfig,
): DiscordInteractionResponse {
  const baseUrl = config.site.url.replace(/\/+$/, '');
  const rawSource = getInteractionStringOption(payload, 'source');
  if (rawSource) {
    const normalized = parseShortLinkSource(rawSource) ?? 'other';
    const shortUrl = `${baseUrl}/join/${normalized}`;
    return buildInteractionMessageResponse(
      `Link undangan ${config.site.name} (${normalized}): ${shortUrl}\nWebsite: ${baseUrl}`,
      { ephemeral: true },
    );
  }
  return buildInteractionMessageResponse(
    `Link ${config.site.name}:\n- Website: ${baseUrl}\n- Undangan Discord: ${config.discord.inviteUrl}`,
    { ephemeral: true },
  );
}

function handleSiteCommand(config: HubConfig): DiscordInteractionResponse {
  const baseUrl = config.site.url.replace(/\/+$/, '');
  return buildInteractionMessageResponse(
    `Website resmi ${config.site.name}: ${baseUrl}\nDashboard Member: ${baseUrl}/dashboard`,
    { ephemeral: true },
  );
}

function resolveTargetQuoteFields(
  payload: DiscordInteractionPayload,
  config: HubConfig,
  now: number,
):
  | {
      ok: true;
      messageId: string;
      channelId: string;
      authorId: string;
      authorName: string;
      content: string;
      createdAt: number;
    }
  | { ok: false; message: string } {
  const target = getResolvedTargetMessage(payload);
  if (!target || !target.author) {
    return { ok: false, message: 'Pesan target tidak ditemukan.' };
  }
  if (isQuoteAuthorExcluded(target.author, config.discord.hiddenMembers)) {
    return { ok: false, message: 'Pesan dari bot tidak dapat ditambahkan ke dinding kutipan.' };
  }

  const content = sanitizeQuoteText(target.content ?? '');
  if (content.length === 0) {
    return { ok: false, message: 'Pesan tidak memiliki teks yang bisa dikutip.' };
  }

  const rawAuthor =
    target.member?.nick?.trim() ||
    target.author.global_name?.trim() ||
    target.author.username?.trim() ||
    '';
  const authorName = sanitizeQuoteAuthorName(rawAuthor);
  if (authorName.length === 0) {
    return { ok: false, message: 'Nama penulis pesan tidak valid.' };
  }

  const channelId = target.channel_id ?? payload.channel_id ?? '';
  if (!SNOWFLAKE_RE.test(channelId)) {
    return { ok: false, message: 'Channel pesan tidak valid.' };
  }

  const parsedMs = target.timestamp ? Date.parse(target.timestamp) : Number.NaN;
  const createdAt = Number.isFinite(parsedMs) && parsedMs > 0 ? Math.floor(parsedMs / 1000) : now;
  return {
    ok: true,
    messageId: target.id,
    channelId,
    authorId: target.author.id,
    authorName,
    content,
    createdAt,
  };
}

/** Handles `J2` Message Context Menu ("Send to website") to curate a message into D1 `quotes`. */
async function handleQuoteContextCommand(
  payload: DiscordInteractionPayload,
  config: HubConfig,
  db: D1Database | undefined,
  now: number,
): Promise<DiscordInteractionResponse> {
  if (!config.modules.community) {
    return buildInteractionMessageResponse('Dinding kutipan sedang tidak aktif.', {
      ephemeral: true,
    });
  }
  if (!db) {
    return buildInteractionMessageResponse('Basis data sementara tidak tersedia.', {
      ephemeral: true,
    });
  }
  if (await isReadOnlyMode(db)) {
    return buildInteractionMessageResponse(
      'Layanan sedang dalam mode baca-saja sementara. Silakan coba lagi nanti.',
      { ephemeral: true },
    );
  }

  const actorId = getInteractionActorId(payload);
  const actorRoles = payload.member?.roles ?? [];
  const actorIsBot =
    payload.member?.user?.bot === true ||
    payload.user?.bot === true ||
    (SNOWFLAKE_RE.test(config.discord.roleIds.serverBot) &&
      actorRoles.includes(config.discord.roleIds.serverBot));
  const actorRole = resolveMemberRole(actorRoles, Boolean(payload.member), config.discord.roleIds);
  if (!actorId || actorIsBot || (actorRole !== 'staff' && actorRole !== 'owner')) {
    await recordSecurityEvent({
      db,
      kind: 'role_check_denied',
      userId: actorId,
      detail: { route: 'POST /discord/interactions', command: 'quote_context_menu', actorRole },
      nowSeconds: () => now,
    });
    return buildInteractionMessageResponse(
      'Hanya Staff atau Owner yang dapat mengirim kutipan ke website.',
      { ephemeral: true },
    );
  }

  const quote = resolveTargetQuoteFields(payload, config, now);
  if (!quote.ok) {
    return buildInteractionMessageResponse(quote.message, { ephemeral: true });
  }

  await db
    .prepare(
      `INSERT INTO quotes (message_id, channel_id, author_id, author_name, content, hidden, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)
       ON CONFLICT(message_id) DO UPDATE SET
         author_name = excluded.author_name,
         content = excluded.content,
         hidden = 0`,
    )
    .bind(
      quote.messageId,
      quote.channelId,
      quote.authorId,
      quote.authorName,
      quote.content,
      quote.createdAt,
    )
    .run();

  await invalidateQuotesCache(db, config.discord.guildId);
  await recordAuditLog({
    db,
    actorId,
    action: 'quote_curated',
    target: quote.messageId,
    detail: {
      channelId: quote.channelId,
      authorId: quote.authorId,
      source: 'context_menu',
    },
    nowSeconds: () => now,
  });

  const wallUrl = `${config.site.url.replace(/\/+$/, '')}/#komunitas`;
  return buildInteractionMessageResponse(
    `Kutipan dari **${quote.authorName}** berhasil dikirim ke website: ${wallUrl}`,
    { ephemeral: true },
  );
}

async function dispatchApplicationCommand(
  payload: DiscordInteractionPayload,
  config: HubConfig,
  db: D1Database | undefined,
  now: number,
  extraCommands?: Readonly<Record<string, InteractionCommandHandler>>,
): Promise<DiscordInteractionResponse> {
  if (payload.data?.type === DISCORD_APPLICATION_COMMAND_TYPES.MESSAGE) {
    if (isQuoteContextCommandName(payload.data?.name)) {
      return handleQuoteContextCommand(payload, config, db, now);
    }
    return buildInteractionMessageResponse('Perintah pesan ini belum didukung.', {
      ephemeral: true,
    });
  }
  const name = payload.data?.name?.toLowerCase();
  if (name && extraCommands?.[name]) {
    return extraCommands[name](payload, { config, db, now });
  }
  if (name === 'site') {
    return handleSiteCommand(config);
  }
  if (name === 'link') {
    return handleLinkCommand(payload, config);
  }
  if (name === 'event') {
    return handleEventCommand(config, db);
  }
  return buildInteractionMessageResponse(
    `Perintah tidak dikenal. Kunjungi ${config.site.url} untuk info terbaru.`,
    { ephemeral: true },
  );
}

async function dispatchMessageComponent(
  payload: DiscordInteractionPayload,
  config: HubConfig,
  db: D1Database | undefined,
  now: number,
  extraComponents?: Readonly<Record<string, InteractionComponentHandler>>,
): Promise<DiscordInteractionResponse> {
  const customId = payload.data?.custom_id ?? '';
  if (!customId) {
    return buildInteractionMessageResponse('Interaksi tidak valid.', { ephemeral: true });
  }
  const prefix = customId.split(':')[0] ?? '';
  if (prefix && extraComponents?.[prefix]) {
    return extraComponents[prefix](payload, { config, db, now });
  }
  return buildInteractionMessageResponse(
    `Aksi ini belum aktif di server ini. Cek ${config.site.url} untuk info terbaru.`,
    { ephemeral: true },
  );
}

/**
 * Handles `POST /discord/interactions` (`T-040` / `J1`, `docs/SECURITY.md` §9 & §15 #13):
 * 1. Verifies Ed25519 signature over the exact raw body (`X-Signature-Timestamp + rawBody`)
 *    and enforces a 5-minute timestamp window (HTTP 401 on any failure).
 * 2. Validates the JSON payload via Zod and verifies `application_id` when configured.
 * 3. Atomically blocks replayed interaction IDs in D1 (HTTP 401 on replay).
 * 4. Answers `PING` with `PONG` and routes `/site`, `/link`, `/event` and components
 *    with `allowed_mentions: { parse: [] }` in well under Discord's 3 s budget.
 */
export async function handleDiscordInteraction(
  options: DiscordInteractionRouteOptions,
): Promise<DiscordInteractionResponse> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const publicKey =
    typeof options.env.DISCORD_PUBLIC_KEY === 'string' ? options.env.DISCORD_PUBLIC_KEY.trim() : '';
  if (!publicKey) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Discord interactions endpoint is not configured',
    });
  }

  const rawBody = await options.request.text();
  if (textEncoder.encode(rawBody).byteLength > MAX_INTERACTION_BODY_BYTES) {
    throw new AppError({
      status: 413,
      code: 'BAD_REQUEST',
      message: 'Interaction payload exceeds maximum allowed size',
    });
  }

  const verification = await verifyDiscordSignature({
    publicKeyHex: publicKey,
    signatureHex: options.request.headers.get('X-Signature-Ed25519'),
    timestamp: options.request.headers.get('X-Signature-Timestamp'),
    rawBody,
    nowSeconds: now,
  });
  if (!verification.ok) {
    await recordSignatureFailure({
      reason: verification.reason,
      config: options.config,
      env: options.env,
      db: options.db,
      appVersion: options.appVersion,
      now,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Invalid request signature',
    });
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawBody) as unknown;
  } catch {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Interaction body must be valid JSON',
    });
  }

  const parsed = DiscordInteractionPayloadSchema.safeParse(rawJson);
  if (!parsed.success) {
    const issuePaths = parsed.error.issues
      .map((issue) => issue.path.join('.') || 'root')
      .slice(0, 5)
      .join(', ');
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: issuePaths
        ? `Invalid Discord interaction payload (${issuePaths})`
        : 'Invalid Discord interaction payload',
    });
  }
  const payload = parsed.data;

  // Reject cross-application payloads when applicationId is configured as a real snowflake.
  if (
    SNOWFLAKE_RE.test(options.config.discord.applicationId) &&
    payload.application_id !== options.config.discord.applicationId
  ) {
    await recordSignatureFailure({
      reason: 'application_id_mismatch',
      config: options.config,
      env: options.env,
      db: options.db,
      appVersion: options.appVersion,
      now,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Invalid interaction application',
    });
  }

  // Reject cross-guild interactions when guildId is configured as a real snowflake.
  // Mutating MESSAGE_COMPONENT and MESSAGE context-menu commands must originate from the configured guild.
  const isMessageContextMenu =
    payload.type === DISCORD_INTERACTION_TYPES.APPLICATION_COMMAND &&
    payload.data?.type === DISCORD_APPLICATION_COMMAND_TYPES.MESSAGE;
  if (
    SNOWFLAKE_RE.test(options.config.discord.guildId) &&
    payload.type !== DISCORD_INTERACTION_TYPES.PING &&
    ((payload.guild_id != null && payload.guild_id !== options.config.discord.guildId) ||
      ((payload.type === DISCORD_INTERACTION_TYPES.MESSAGE_COMPONENT || isMessageContextMenu) &&
        payload.guild_id !== options.config.discord.guildId))
  ) {
    await recordSignatureFailure({
      reason: 'guild_id_mismatch',
      config: options.config,
      env: options.env,
      db: options.db,
      appVersion: options.appVersion,
      now,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Invalid interaction guild',
    });
  }

  const claimed = await claimInteractionId(options.db, payload.id, now);
  if (!claimed) {
    await recordSignatureFailure({
      reason: 'replayed_interaction_id',
      config: options.config,
      env: options.env,
      db: options.db,
      appVersion: options.appVersion,
      now,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Replayed interaction rejected',
    });
  }

  if (payload.type === DISCORD_INTERACTION_TYPES.PING) {
    return buildPongResponse();
  }
  if (payload.type === DISCORD_INTERACTION_TYPES.APPLICATION_COMMAND) {
    return dispatchApplicationCommand(payload, options.config, options.db, now, options.commands);
  }
  if (payload.type === DISCORD_INTERACTION_TYPES.MESSAGE_COMPONENT) {
    // Respect global read-only kill switch for all mutating Discord button actions (SECURITY.md §8).
    if (await isReadOnlyMode(options.db)) {
      return buildInteractionMessageResponse(
        'Layanan sedang dalam mode baca-saja sementara. Silakan coba lagi nanti.',
        { ephemeral: true },
      );
    }
    return dispatchMessageComponent(payload, options.config, options.db, now, options.components);
  }

  return buildInteractionMessageResponse('Tipe interaksi ini belum didukung.', { ephemeral: true });
}
