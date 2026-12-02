import type { ApiError, ErrorCode } from '@barudak-waluh/shared';
import { CacheUnavailableError } from '../cache/d1-cache';
import { DiscordApiError } from '../discord/client';

export interface AppErrorOptions {
  status: number;
  code: ErrorCode;
  message: string;
  retryAfter?: number | undefined;
}

/** Typed application error mapped centrally to the standard ApiError envelope. */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly retryAfter: number | undefined;

  constructor(options: AppErrorOptions) {
    super(options.message);
    this.name = 'AppError';
    this.status = options.status;
    this.code = options.code;
    this.retryAfter = options.retryAfter;
  }
}

export interface MappedErrorResponse {
  status: number;
  body: ApiError;
  retryAfter: number | undefined;
}

function buildEnvelope(
  status: number,
  code: ErrorCode,
  message: string,
  retryAfter?: number | undefined,
): MappedErrorResponse {
  const errorBody: ApiError['error'] =
    retryAfter !== undefined ? { code, message, retryAfter } : { code, message };
  return { status, body: { error: errorBody }, retryAfter };
}

/** Maps any thrown error into a safe public ApiError payload without leaking internals. */
export function mapErrorToEnvelope(error: unknown): MappedErrorResponse {
  if (error instanceof AppError) {
    return buildEnvelope(error.status, error.code, error.message, error.retryAfter);
  }
  if (error instanceof CacheUnavailableError) {
    return buildEnvelope(503, 'UNAVAILABLE', 'Service temporarily unavailable', error.retryAfter);
  }
  if (error instanceof DiscordApiError) {
    const publicMessage =
      error.code === 'RATE_LIMITED'
        ? 'Upstream rate limit reached'
        : error.code === 'UNAVAILABLE'
          ? 'Upstream service unavailable'
          : 'Upstream request failed';
    const safeStatus =
      error.status === 429 || error.status === 503 || error.status === 504 ? error.status : 502;
    return buildEnvelope(safeStatus, error.code, publicMessage, error.retryAfter);
  }
  return buildEnvelope(500, 'INTERNAL', 'Internal server error');
}
