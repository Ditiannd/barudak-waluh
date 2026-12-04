import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { runScheduledTick } from '../../apps/api/src/scheduler/tick';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_tb023_raid';
const BOT_TOKEN = 'synthetic_bot_token_for_tb023_raid';
const STAFF_ALERT_WEBHOOK = [
  'https://discord.com',
  'api',
  'webhooks',
  '123456789012345678',
  'synthetic_staff_alert_token',
].join('/');
const BASE_NOW = 1_765_600_500; // minute % 15 !== 0 so only five_minute_checks runs
const DISCORD_EPOCH_MS = 1_420_070_400_000n;

function makeSnowflakeAt(unixSeconds: number, seq = 1n): string {
  const deltaMs = BigInt(unixSeconds) * 1000n - DISCORD_EPOCH_MS;
  return ((deltaMs << 22n) | seq).toString();
}

const ROLE_IDS = {
  owner: '100000000000000201',
  staff: '100000000000000202',
  customer: '100000000000000203',
  serverBot: '100000000000000204',
  memberOfTheWeek: '100000000000000205',
};

const RAID_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
};

const STAFF_ID = '200000000000009001';
const MEMBER_ID = '200000000000009002';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
    WEBHOOK_STAFFALERT: STAFF_ALERT_WEBHOOK,
  };
}

describe('Raid alert scheduler & quick lockdown routes (TB-023 / BW-33)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('detects a raid on the 5-minute tick, sends a deduplicated alert, and allows staff undoable guest-chat lockdown', async () => {
    const now = BASE_NOW;
    const webhookCalls: string[] = [];
    const raidMembers = Array.from({ length: 5 }, (_, idx) => ({
      user: { id: makeSnowflakeAt(now - 3600, BigInt(idx + 1)) },
      joined_at: new Date((now - 60) * 1000).toISOString(),
    }));

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/members?limit=1000')) {
        return new Response(JSON.stringify(raidMembers), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/webhooks/')) {
        webhookCalls.push(url);
        return new Response(JSON.stringify({ id: '300000000000009901' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff1' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${MEMBER_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_ID, username: 'member1' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    // 1. Run 5-minute scheduler tick twice -> alert delivered once (deduplicated)
    const tick1 = await runScheduledTick({
      scheduledTimeMs: now * 1000,
      config: RAID_HUB,
      env: makeEnv(),
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(tick1.jobsExecuted).toContain('five_minute_checks');
    expect(tick1.raidSnapshot?.alertActive).toBe(true);
    expect(tick1.raidSnapshot?.recentJoins).toBe(5);
    expect(tick1.raidSnapshot?.youngAccounts).toBe(5);
    expect(webhookCalls).toHaveLength(1);

    await runScheduledTick({
      scheduledTimeMs: (now + 60) * 1000,
      config: RAID_HUB,
      env: makeEnv(),
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(webhookCalls).toHaveLength(1);

    const app = createApp({
      hubConfig: RAID_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const memberSess = await createSession(testEnv.DB, {
      userId: MEMBER_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // 2. Member gets 403 on GET /api/staff/raid
    const memberDenied = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid`, {
        headers: { Cookie: `__Host-session=${memberSess.sessionId}` },
      }),
      makeEnv(),
    );
    expect(memberDenied.status).toBe(403);

    // 3. Staff reads raid alert state
    const raidGet = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid`, {
        headers: { Cookie: `__Host-session=${staffSess.sessionId}` },
      }),
      makeEnv(),
    );
    expect(raidGet.status).toBe(200);
    const raidBody = (await raidGet.json()) as {
      status: string;
      recentJoins: number;
      youngAccounts: number;
      guestChatClosed: boolean;
      verificationLevelChangeEnabled: boolean;
    };
    expect(raidBody.status).toBe('alert');
    expect(raidBody.recentJoins).toBe(5);
    expect(raidBody.youngAccounts).toBe(5);
    expect(raidBody.guestChatClosed).toBe(false);
    expect(raidBody.verificationLevelChangeEnabled).toBe(false);

    // 4. Verification level change is rejected by default (Manage Server off by default)
    const verifyBlocked = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          action: 'raise_verification',
          reason: 'Testing blocked verification raise',
        }),
      }),
      makeEnv(),
    );
    expect(verifyBlocked.status).toBe(403);

    // 5. Close guest chat (lockdown) -> previousValue = open, newValue = closed, manualStepsRequired = true
    const lockRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          action: 'close_guest_chat',
          reason: 'Suspicious join spike from new accounts',
        }),
      }),
      makeEnv(),
    );
    expect(lockRes.status).toBe(200);
    const lockBody = (await lockRes.json()) as {
      previousValue: string;
      newValue: string;
      guestChatClosed: boolean;
      manualStepsRequired: boolean;
      auditLogged: boolean;
    };
    expect(lockBody.previousValue).toBe('open');
    expect(lockBody.newValue).toBe('closed');
    expect(lockBody.guestChatClosed).toBe(true);
    expect(lockBody.manualStepsRequired).toBe(true);
    expect(lockBody.auditLogged).toBe(true);

    // 6. Reopen guest chat (undo) -> previousValue = closed, newValue = open
    const undoRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          action: 'reopen_guest_chat',
          reason: 'Raid subsided, restoring guest chat',
        }),
      }),
      makeEnv(),
    );
    expect(undoRes.status).toBe(200);
    const undoBody = (await undoRes.json()) as {
      previousValue: string;
      newValue: string;
      guestChatClosed: boolean;
    };
    expect(undoBody.previousValue).toBe('closed');
    expect(undoBody.newValue).toBe('open');
    expect(undoBody.guestChatClosed).toBe(false);

    // 7. Audit log has both actions recorded
    const auditRows = await testEnv.DB.prepare(
      "SELECT action, detail FROM audit_log WHERE action = 'raid_lockdown_guest_chat' ORDER BY id ASC",
    ).all<{ action: string; detail: string }>();
    expect(auditRows.results).toHaveLength(2);
  });

  it('allows raising and restoring guild verification level only when explicitly enabled in config and flag', async () => {
    const now = BASE_NOW;
    const enabledHub = {
      ...RAID_HUB,
      raid: {
        ...RAID_HUB.raid,
        allowVerificationLevelChange: true,
      },
    };
    let currentLevel = 1;
    let lastAuditHeader: string | null = null;

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff1' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/guilds/${enabledHub.discord.guildId}`)) {
        if ((init?.method ?? 'GET') === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { verification_level: number };
          currentLevel = parsed.verification_level;
          const headers = new Headers(init?.headers);
          lastAuditHeader = headers.get('X-Audit-Log-Reason');
        }
        return new Response(
          JSON.stringify({ id: enabledHub.discord.guildId, verification_level: currentLevel }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    await testEnv.DB.prepare(
      "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('raid_lockdown_verify', '1', ?1, ?2)",
    )
      .bind(STAFF_ID, now)
      .run();

    const app = createApp({
      hubConfig: enabledHub,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const raiseRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          action: 'raise_verification',
          reason: 'Active raid detected',
          targetVerificationLevel: 3,
        }),
      }),
      makeEnv(),
    );
    expect(raiseRes.status).toBe(200);
    const raiseBody = (await raiseRes.json()) as {
      previousValue: string;
      newValue: string;
      verificationLevel: number;
    };
    expect(raiseBody.previousValue).toBe('1');
    expect(raiseBody.newValue).toBe('3');
    expect(raiseBody.verificationLevel).toBe(3);
    expect(lastAuditHeader).toContain('Active%20raid%20detected');

    const restoreRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          action: 'restore_verification',
          reason: 'Restoring normal verification level',
          targetVerificationLevel: 1,
        }),
      }),
      makeEnv(),
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as {
      previousValue: string;
      newValue: string;
      verificationLevel: number;
    };
    expect(restoreBody.previousValue).toBe('3');
    expect(restoreBody.newValue).toBe('1');
    expect(restoreBody.verificationLevel).toBe(1);
  });
});
