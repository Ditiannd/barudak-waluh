/** Parses a D1 `flags.value` string into a boolean, accepting both `'true'` and `'1'`. */
export function parseFlagBoolean(value: string | null | undefined): boolean {
  return value === 'true' || value === '1';
}

/**
 * Reads a boolean flag from D1 `flags`.
 * Returns `null` when the row is absent (allowing callers to apply config defaults) or DB is unavailable.
 */
export async function readBooleanFlag(
  db: D1Database | undefined,
  key: string,
): Promise<boolean | null> {
  if (!db) {
    return null;
  }
  try {
    const row = await db
      .prepare('SELECT value FROM flags WHERE key = ?1')
      .bind(key)
      .first<{ value: string }>();
    if (!row) {
      return null;
    }
    return parseFlagBoolean(row.value);
  } catch {
    return null;
  }
}

/** Writes a canonical `'true'` / `'false'` boolean flag into D1 `flags`. */
export async function writeBooleanFlag(
  db: D1Database,
  key: string,
  enabled: boolean,
  actorId: string,
  nowSeconds: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO flags (key, value, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
    .bind(key, enabled ? 'true' : 'false', actorId, nowSeconds)
    .run();
}

/**
 * Reads the global D1 `read_only_mode` kill switch (`docs/SECURITY.md` §8, §15 #15).
 * When `'true'` or `'1'`, all state-changing `/api/*` routes (except Owner recovery of
 * `PUT /api/owner/flags/read_only_mode`) return 503 UNAVAILABLE immediately without a redeploy.
 */
export async function isReadOnlyMode(db: D1Database | undefined): Promise<boolean> {
  return (await readBooleanFlag(db, 'read_only_mode')) === true;
}
