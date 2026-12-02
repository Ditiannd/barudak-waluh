import { z } from '@barudak-waluh/shared';
import { AppError } from './errors';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_TURNSTILE_TIMEOUT_MS = 5_000;

const TurnstileVerifyResponseSchema = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
  challenge_ts: z.string().optional(),
  'error-codes': z.array(z.string()).optional(),
});

export interface VerifyTurnstileOptions {
  secret: string | undefined;
  token: string;
  remoteIp?: string | undefined;
  expectedHostname?: string | undefined;
  expectedAction?: string | undefined;
  enforceHostname?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

/**
 * Verifies a Cloudflare Turnstile response token server-side (docs/SECURITY.md §8).
 * Fails closed: returns 503 if secret is missing or Turnstile is unreachable, 403 on rejection.
 */
export async function verifyTurnstileToken(options: VerifyTurnstileOptions): Promise<void> {
  const secret = options.secret?.trim();
  if (!secret) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Verification service is not configured',
    });
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TURNSTILE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const formBody = new URLSearchParams({
    secret,
    response: options.token,
  });
  if (options.remoteIp && options.remoteIp.trim().length > 0) {
    formBody.set('remoteip', options.remoteIp.trim());
  }

  let response: Response;
  try {
    response = await fetchFn(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: formBody.toString(),
      signal: controller.signal,
    });
  } catch {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Verification service is temporarily unavailable',
      retryAfter: 10,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Verification service is temporarily unavailable',
      retryAfter: 10,
    });
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Verification service returned an invalid response',
      retryAfter: 10,
    });
  }

  const parsed = TurnstileVerifyResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Verification service returned an invalid response',
      retryAfter: 10,
    });
  }

  const data = parsed.data;
  if (!data.success) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Human verification failed',
    });
  }

  if (options.enforceHostname && options.expectedHostname) {
    if (!data.hostname || data.hostname.toLowerCase() !== options.expectedHostname.toLowerCase()) {
      throw new AppError({
        status: 403,
        code: 'FORBIDDEN',
        message: 'Human verification failed',
      });
    }
  }

  if (options.expectedAction && data.action && data.action !== options.expectedAction) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Human verification failed',
    });
  }
}
