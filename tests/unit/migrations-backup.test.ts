import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkMigrationsDir, verifyBackupSqlDump } from '../../scripts/check-migrations.mjs';

describe('expand-then-contract migration safety & backup dump verification (T-086)', () => {
  it('passes on the repository migrations/ directory', () => {
    const result = checkMigrationsDir(resolve(process.cwd(), 'migrations'));
    expect(result.ok, result.errors.join('\n')).toBe(true);
    expect(result.files.length).toBeGreaterThanOrEqual(3);
  });

  it('rejects unapproved destructive DROP/RENAME statements and non-sequential numbering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-mig-test-'));
    try {
      writeFileSync(join(dir, '0001_init.sql'), 'CREATE TABLE demo_a (id INTEGER PRIMARY KEY);\n');
      writeFileSync(join(dir, '0003_bad_drop.sql'), 'DROP TABLE demo_a;\n');

      const failed = checkMigrationsDir(dir);
      expect(failed.ok).toBe(false);
      expect(failed.errors.some((e) => e.includes('expected sequence 0002'))).toBe(true);
      expect(failed.errors.some((e) => e.includes('DROP TABLE'))).toBe(true);

      writeFileSync(
        join(dir, '0002_contract.sql'),
        '-- expand-then-contract: contract-phase-approved\nDROP TABLE demo_a;\n',
      );
      rmSync(join(dir, '0003_bad_drop.sql'));

      const approved = checkMigrationsDir(dir);
      expect(approved.ok, approved.errors.join('\n')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates that exported D1 SQL dumps contain all required tables', () => {
    const sqlDump = [
      'CREATE TABLE cache_entries (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
      'CREATE TABLE IF NOT EXISTS "audit_log" (id INTEGER PRIMARY KEY);',
      'CREATE TABLE security_events (id INTEGER PRIMARY KEY);',
    ].join('\n');

    expect(verifyBackupSqlDump(sqlDump, ['cache_entries', 'audit_log', 'security_events'])).toEqual(
      { ok: true, missingTables: [] },
    );

    expect(verifyBackupSqlDump(sqlDump, ['cache_entries', 'consents'])).toEqual({
      ok: false,
      missingTables: ['consents'],
    });
  });
});
