import { beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const CRITICAL_TABLES = [
  'cache_entries',
  'consents',
  'audit_log',
  'security_events',
  'outbox',
  'rate_limits',
] as const;

function toSqlLiteral(value: unknown): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** Exports table rows as INSERT statements to simulate a portable D1 SQL backup dump. */
async function exportTableInserts(db: D1Database, tables: readonly string[]): Promise<string[]> {
  const statements: string[] = [];
  for (const table of tables) {
    const { results } = await db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>();
    for (const row of results) {
      const cols = Object.keys(row);
      const vals = cols.map((col) => toSqlLiteral(row[col]));
      statements.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${vals.join(', ')});`);
    }
  }
  return statements;
}

describe('D1 backup and restore drill (T-086 / PRODUCTION.md §7)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('exports critical tables, recovers cleanly into a wiped D1 database, and preserves row integrity', async () => {
    const now = 1_764_750_000;

    // 1. Seed synthetic state across critical D1 tables.
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        'INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds) VALUES (?, ?, ?, ?)',
      ).bind('status:invite', '{"members":17,"humans":4}', now, 60),
      testEnv.DB.prepare('INSERT INTO consents (user_id, scope, granted_at) VALUES (?, ?, ?)').bind(
        '100000000000000001',
        'presence',
        now,
      ),
      testEnv.DB.prepare(
        'INSERT INTO audit_log (actor_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      ).bind('100000000000000001', 'flag.update', 'guestChat', '{"next":false}', now),
      testEnv.DB.prepare(
        'INSERT INTO security_events (kind, user_id, detail, created_at) VALUES (?, ?, ?, ?)',
      ).bind('auth.login.success', '100000000000000001', '{}', now),
      testEnv.DB.prepare(
        'INSERT INTO outbox (webhook_key, payload, attempts, created_at) VALUES (?, ?, ?, ?)',
      ).bind('staff', '{"content":"synthetic"}', 1, now),
      testEnv.DB.prepare(
        'INSERT INTO rate_limits (bucket_key, count, window_start, expires_at) VALUES (?, ?, ?, ?)',
      ).bind('forms:synthetic_hash', 2, now, now + 600),
    ]);

    // 2. Export backup statements (simulating `wrangler d1 export --output=backup.sql`).
    const backupStatements = await exportTableInserts(testEnv.DB, CRITICAL_TABLES);
    expect(backupStatements).toHaveLength(CRITICAL_TABLES.length);

    // 3. Simulate total D1 loss and measure clean restore time.
    const startedMs = Date.now();
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    for (const stmt of backupStatements) {
      await testEnv.DB.prepare(stmt).run();
    }
    const elapsedMs = Date.now() - startedMs;

    // 4. Verify 100% row-count and data integrity after restore.
    for (const table of CRITICAL_TABLES) {
      const row = await testEnv.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<{
        count: number;
      }>();
      expect(row?.count, `${table} row count after restore`).toBe(1);
    }

    const restoredAudit = await testEnv.DB.prepare(
      'SELECT actor_id, action, target FROM audit_log LIMIT 1',
    ).first<{ actor_id: string; action: string; target: string }>();
    expect(restoredAudit).toEqual({
      actor_id: '100000000000000001',
      action: 'flag.update',
      target: 'guestChat',
    });

    // Well under the 4-hour RTO target.
    expect(elapsedMs).toBeLessThan(10_000);
  });
});
