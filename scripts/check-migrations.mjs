import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATION_NAME_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;
const CONTRACT_APPROVAL_MARKER = '-- expand-then-contract: contract-phase-approved';
const DESTRUCTIVE_PATTERNS = [
  { name: 'DROP TABLE', pattern: /\bDROP\s+TABLE\b/i },
  { name: 'DROP COLUMN', pattern: /\bDROP\s+COLUMN\b/i },
  { name: 'TRUNCATE', pattern: /\bTRUNCATE\b/i },
  { name: 'ALTER TABLE RENAME', pattern: /\bALTER\s+TABLE\b[\s\S]{0,80}\bRENAME\b/i },
];

/**
 * Validates forward-only numbering and expand-then-contract safety across migrations/*.sql.
 * @param {string} migrationsDir
 * @returns {{ ok: boolean; files: string[]; errors: string[] }}
 */
export function checkMigrationsDir(migrationsDir) {
  const entries = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  /** @type {string[]} */
  const errors = [];

  if (entries.length === 0) {
    errors.push('No .sql migration files found.');
    return { ok: false, files: entries, errors };
  }

  let expectedSeq = 1;
  for (const fileName of entries) {
    const match = MIGRATION_NAME_RE.exec(fileName);
    if (!match) {
      errors.push(
        `${fileName}: migration filename must match NNNN_snake_case.sql (4-digit prefix).`,
      );
      continue;
    }

    const seq = Number.parseInt(match[1] ?? '0', 10);
    if (seq !== expectedSeq) {
      errors.push(
        `${fileName}: expected sequence ${String(expectedSeq).padStart(4, '0')}, got ${match[1]}.`,
      );
    }
    expectedSeq = seq + 1;

    const sql = readFileSync(join(migrationsDir, fileName), 'utf8');
    if (sql.trim().length === 0) {
      errors.push(`${fileName}: migration file is empty.`);
      continue;
    }

    const hasContractApproval = sql.includes(CONTRACT_APPROVAL_MARKER);
    if (!hasContractApproval) {
      for (const { name, pattern } of DESTRUCTIVE_PATTERNS) {
        if (pattern.test(sql)) {
          errors.push(
            `${fileName}: destructive statement (${name}) violates expand-then-contract rollback safety. Add "${CONTRACT_APPROVAL_MARKER}" only in a separate contract migration after the previous code is retired.`,
          );
        }
      }
    }
  }

  return { ok: errors.length === 0, files: entries, errors };
}

/**
 * Verifies that an exported SQL dump contains CREATE TABLE statements for all required tables.
 * @param {string} sqlDump
 * @param {readonly string[]} requiredTables
 * @returns {{ ok: boolean; missingTables: string[] }}
 */
export function verifyBackupSqlDump(sqlDump, requiredTables) {
  const missingTables = requiredTables.filter((table) => {
    const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const createRe = new RegExp(
      `CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+["'\`]?${escaped}["'\`]?\\b`,
      'i',
    );
    return !createRe.test(sqlDump);
  });
  return { ok: missingTables.length === 0, missingTables };
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const migrationsDir = resolve(process.cwd(), 'migrations');
  const result = checkMigrationsDir(migrationsDir);
  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`Migration check failed: ${err}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(`Migration check passed (${result.files.length} file(s), expand-safe).\n`);
}
