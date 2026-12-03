/**
 * Reads the global D1 `read_only_mode` kill switch (`docs/SECURITY.md` §8, §15 #15).
 * When `'true'` or `'1'`, all state-changing `/api/*` routes return 503 UNAVAILABLE immediately
 * without requiring a redeploy. Returns `false` if DB or flags table is unavailable in local tests.
 */
export async function isReadOnlyMode(db: D1Database | undefined): Promise<boolean> {
  if (!db) {
    return false;
  }
  try {
    const row = await db
      .prepare("SELECT value FROM flags WHERE key = 'read_only_mode'")
      .first<{ value: string }>();
    return row?.value === 'true' || row?.value === '1';
  } catch {
    return false;
  }
}
