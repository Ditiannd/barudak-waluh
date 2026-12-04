const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const HEX_128_RE = /^[0-9a-fA-F]{128}$/;
const UNIX_SECONDS_RE = /^\d{1,12}$/;
const textEncoder = new TextEncoder();

/** Maximum allowed age for `X-Signature-Timestamp` (5 minutes, docs/SECURITY.md §9). */
export const MAX_INTERACTION_TIMESTAMP_AGE_SECONDS = 300;
/** Maximum allowed future clock skew for `X-Signature-Timestamp` (60 seconds). */
export const MAX_INTERACTION_FUTURE_SKEW_SECONDS = 60;
/** Replay cache TTL for seen interaction IDs (10 minutes). */
export const INTERACTION_REPLAY_TTL_SECONDS = 600;

export interface VerifyDiscordSignatureOptions {
  publicKeyHex: string;
  signatureHex: string | null | undefined;
  timestamp: string | null | undefined;
  rawBody: string;
  nowSeconds?: number | undefined;
}

export type SignatureVerificationResult =
  | { ok: true; timestampSeconds: number }
  | {
      ok: false;
      reason:
        | 'invalid_public_key'
        | 'missing_headers'
        | 'invalid_signature_format'
        | 'invalid_timestamp_format'
        | 'timestamp_expired'
        | 'timestamp_future'
        | 'signature_mismatch';
    };

function hexToUint8Array(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Verifies a Discord HTTP Interaction Ed25519 signature over the exact raw request body
 * (`timestamp + rawBody`) using native Web Crypto (`docs/SECURITY.md` §9, `docs/FACTS.md` #52).
 * Rejects timestamps older than 5 minutes or > 60 s in the future.
 */
export async function verifyDiscordSignature(
  options: VerifyDiscordSignatureOptions,
): Promise<SignatureVerificationResult> {
  const publicKeyHex = options.publicKeyHex.trim();
  if (!HEX_64_RE.test(publicKeyHex)) {
    return { ok: false, reason: 'invalid_public_key' };
  }

  const signatureHex = options.signatureHex?.trim();
  const timestamp = options.timestamp?.trim();
  if (!signatureHex || !timestamp) {
    return { ok: false, reason: 'missing_headers' };
  }
  if (!HEX_128_RE.test(signatureHex)) {
    return { ok: false, reason: 'invalid_signature_format' };
  }
  if (!UNIX_SECONDS_RE.test(timestamp)) {
    return { ok: false, reason: 'invalid_timestamp_format' };
  }

  const tsSeconds = Number.parseInt(timestamp, 10);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (now - tsSeconds > MAX_INTERACTION_TIMESTAMP_AGE_SECONDS) {
    return { ok: false, reason: 'timestamp_expired' };
  }
  if (tsSeconds - now > MAX_INTERACTION_FUTURE_SKEW_SECONDS) {
    return { ok: false, reason: 'timestamp_future' };
  }

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      hexToUint8Array(publicKeyHex),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const message = textEncoder.encode(`${timestamp}${options.rawBody}`);
    const valid = await crypto.subtle.verify(
      { name: 'Ed25519' },
      key,
      hexToUint8Array(signatureHex),
      message,
    );
    if (!valid) {
      return { ok: false, reason: 'signature_mismatch' };
    }
    return { ok: true, timestampSeconds: tsSeconds };
  } catch {
    return { ok: false, reason: 'signature_mismatch' };
  }
}

/**
 * Atomically records an interaction ID in D1 `cache_entries` to block replay attacks
 * (`docs/SECURITY.md` §9, §15 #13). Returns `true` if newly claimed, `false` if replayed.
 */
export async function claimInteractionId(
  db: D1Database | undefined,
  interactionId: string,
  nowSeconds: number,
): Promise<boolean> {
  if (!db) {
    return true;
  }
  const key = `interaction:seen:${interactionId}`;
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO cache_entries (key, value, fetched_at, ttl_seconds)
       VALUES (?1, '1', ?2, ?3)`,
    )
    .bind(key, nowSeconds, INTERACTION_REPLAY_TTL_SECONDS)
    .run();
  return (result.meta.changes ?? 0) === 1;
}
