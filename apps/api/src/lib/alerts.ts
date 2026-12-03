import { sanitizeFormText, type HubConfig } from '@barudak-waluh/shared';
import {
  parseDiscordWebhookPath,
  postDiscordWebhook,
  redactSensitiveText,
} from '../discord/client';
import { recordSecurityEvent, type SecurityEventKind } from './audit';
import { sanitizeStructuredFields } from './logger';

export type StaffAlertSeverity = 'warning' | 'critical';

const DEFAULT_DEDUPE_WINDOW_SECONDS = 300;
const SEVERITY_COLOR: Record<StaffAlertSeverity, number> = {
  warning: 0xd97706, // Amber
  critical: 0xc81e27, // Dark Red (--rd)
};

export interface SendStaffAlertOptions {
  config: HubConfig;
  env: Record<string, unknown>;
  db?: D1Database | undefined;
  kind: SecurityEventKind;
  severity: StaffAlertSeverity;
  summary: string;
  detail?: Record<string, unknown> | undefined;
  dedupeWindowSeconds?: number | undefined;
  appVersion?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

export interface SendStaffAlertResult {
  sent: boolean;
  reason: 'delivered' | 'deduplicated' | 'unconfigured' | 'failed';
}

function resolveStaffAlertWebhookUrl(
  config: HubConfig,
  env: Record<string, unknown>,
): string | null {
  const bindingName = config.webhooks.staffAlert;
  if (!bindingName || bindingName === 'TODO') {
    return null;
  }
  const rawUrl = env[bindingName];
  if (typeof rawUrl !== 'string' || !parseDiscordWebhookPath(rawUrl)) {
    return null;
  }
  return rawUrl;
}

async function isDeduplicatedInD1(
  db: D1Database | undefined,
  dedupeKey: string,
  now: number,
  windowSeconds: number,
): Promise<boolean> {
  if (!db || windowSeconds <= 0) {
    return false;
  }
  try {
    const existing = await db
      .prepare('SELECT fetched_at, ttl_seconds FROM cache_entries WHERE key = ?')
      .bind(dedupeKey)
      .first<{ fetched_at: number; ttl_seconds: number }>();
    if (existing && now - existing.fetched_at < existing.ttl_seconds) {
      return true;
    }
    await db
      .prepare(
        `INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds)
         VALUES (?, '1', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           fetched_at = excluded.fetched_at,
           ttl_seconds = excluded.ttl_seconds`,
      )
      .bind(dedupeKey, now, windowSeconds)
      .run();
    return false;
  } catch {
    return false;
  }
}

/**
 * Dispatches a redacted, deduplicated security alert to the private staff alert webhook
 * via postDiscordWebhook() (AGENTS.md R7/R8, docs/SECURITY.md §12).
 */
export async function sendStaffAlert(
  options: SendStaffAlertOptions,
): Promise<SendStaffAlertResult> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const dedupeWindow = options.dedupeWindowSeconds ?? DEFAULT_DEDUPE_WINDOW_SECONDS;

  if (options.db) {
    await recordSecurityEvent({
      db: options.db,
      kind: options.kind,
      detail: options.detail,
      nowSeconds: () => now,
    });
  }

  const dedupeKey = `alert:dedupe:${options.kind}`;
  if (await isDeduplicatedInD1(options.db, dedupeKey, now, dedupeWindow)) {
    return { sent: false, reason: 'deduplicated' };
  }

  const webhookUrl = resolveStaffAlertWebhookUrl(options.config, options.env);
  if (!webhookUrl) {
    return { sent: false, reason: 'unconfigured' };
  }

  const safeSummary = sanitizeFormText(redactSensitiveText(options.summary)).slice(0, 500);
  const fields: Array<{ name: string; value: string; inline?: boolean }> = [
    { name: 'Event', value: options.kind, inline: true },
    { name: 'Severity', value: options.severity.toUpperCase(), inline: true },
    { name: 'Summary', value: safeSummary || 'Security alert triggered' },
  ];

  if (options.detail && Object.keys(options.detail).length > 0) {
    const redactedDetail = sanitizeFormText(
      JSON.stringify(sanitizeStructuredFields(options.detail)),
    ).slice(0, 900);
    fields.push({ name: 'Detail', value: redactedDetail });
  }

  try {
    await postDiscordWebhook({
      webhookUrl,
      payload: {
        allowed_mentions: { parse: [] },
        embeds: [
          {
            title: `Security Alert (${options.severity.toUpperCase()})`,
            color: SEVERITY_COLOR[options.severity],
            fields,
            timestamp: new Date(now * 1000).toISOString(),
            footer: { text: `alert:${options.kind}` },
          },
        ],
      },
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion ?? '0.1.0',
      maxRetries: 1,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return { sent: true, reason: 'delivered' };
  } catch {
    return { sent: false, reason: 'failed' };
  }
}
