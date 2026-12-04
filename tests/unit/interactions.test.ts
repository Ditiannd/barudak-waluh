import { describe, expect, it } from 'vitest';
import {
  DISCORD_CALLBACK_TYPES,
  DISCORD_MESSAGE_FLAG_EPHEMERAL,
  buildInteractionMessageResponse,
  buildPongResponse,
} from '@barudak-waluh/shared';
import { verifyDiscordSignature } from '../../apps/api/src/interactions/verify';

const encoder = new TextEncoder();

function bytesToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function generateTestEd25519Pair() {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const rawPub = await crypto.subtle.exportKey('raw', keyPair.publicKey);
  return {
    privateKey: keyPair.privateKey,
    publicKeyHex: bytesToHex(rawPub),
  };
}

async function signPayload(privateKey: CryptoKey, timestamp: string, rawBody: string) {
  const sig = await crypto.subtle.sign(
    { name: 'Ed25519' },
    privateKey,
    encoder.encode(`${timestamp}${rawBody}`),
  );
  return bytesToHex(sig);
}

describe('Discord Interactions Ed25519 signature verifier & builders (T-040 / J1)', () => {
  const now = 1_765_900_000;

  it('verifies a valid Ed25519 signature over raw timestamp + body', async () => {
    const { privateKey, publicKeyHex } = await generateTestEd25519Pair();
    const rawBody = JSON.stringify({ id: '900000000000000001', type: 1 });
    const timestamp = String(now - 5);
    const signatureHex = await signPayload(privateKey, timestamp, rawBody);

    const result = await verifyDiscordSignature({
      publicKeyHex,
      signatureHex,
      timestamp,
      rawBody,
      nowSeconds: now,
    });
    expect(result).toEqual({ ok: true, timestampSeconds: now - 5 });
  });

  it('rejects tampered body, wrong timestamp, expired timestamp (>5m), future timestamp, and malformed headers', async () => {
    const { privateKey, publicKeyHex } = await generateTestEd25519Pair();
    const rawBody = JSON.stringify({ id: '900000000000000002', type: 1 });
    const freshTs = String(now);
    const sig = await signPayload(privateKey, freshTs, rawBody);

    // Tampered body
    expect(
      (
        await verifyDiscordSignature({
          publicKeyHex,
          signatureHex: sig,
          timestamp: freshTs,
          rawBody: `${rawBody} `,
          nowSeconds: now,
        })
      ).ok,
    ).toBe(false);

    // Expired (> 300 s old)
    const oldTs = String(now - 301);
    const oldSig = await signPayload(privateKey, oldTs, rawBody);
    expect(
      await verifyDiscordSignature({
        publicKeyHex,
        signatureHex: oldSig,
        timestamp: oldTs,
        rawBody,
        nowSeconds: now,
      }),
    ).toEqual({ ok: false, reason: 'timestamp_expired' });

    // Future (> 60 s ahead)
    const futureTs = String(now + 120);
    const futureSig = await signPayload(privateKey, futureTs, rawBody);
    expect(
      await verifyDiscordSignature({
        publicKeyHex,
        signatureHex: futureSig,
        timestamp: futureTs,
        rawBody,
        nowSeconds: now,
      }),
    ).toEqual({ ok: false, reason: 'timestamp_future' });

    // Missing headers
    expect(
      await verifyDiscordSignature({
        publicKeyHex,
        signatureHex: null,
        timestamp: freshTs,
        rawBody,
        nowSeconds: now,
      }),
    ).toEqual({ ok: false, reason: 'missing_headers' });

    // Invalid hex signature format
    expect(
      await verifyDiscordSignature({
        publicKeyHex,
        signatureHex: 'not-hex',
        timestamp: freshTs,
        rawBody,
        nowSeconds: now,
      }),
    ).toEqual({ ok: false, reason: 'invalid_signature_format' });
  });

  it('always enforces allowed_mentions: { parse: [] } and ephemeral flags on message builders', () => {
    expect(buildPongResponse()).toEqual({ type: DISCORD_CALLBACK_TYPES.PONG });

    const msg = buildInteractionMessageResponse('Halo @everyone', { ephemeral: true });
    expect(msg.type).toBe(DISCORD_CALLBACK_TYPES.CHANNEL_MESSAGE_WITH_SOURCE);
    expect(msg.data.flags).toBe(DISCORD_MESSAGE_FLAG_EPHEMERAL);
    expect(msg.data.allowed_mentions).toEqual({ parse: [] });
  });
});
