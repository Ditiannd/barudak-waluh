import { redactSensitiveText } from '../discord/client';

export type LogLevel = 'info' | 'warn' | 'error';

const SENSITIVE_KEY_RE =
  /(?:authorization|cookie|token|secret|password|webhook|pepper|messagecontent|content|body|email|^ip$|ipaddress|remoteip)/i;

/** Recursively redacts sensitive keys, Discord tokens, and webhook URLs from structured objects. */
export function sanitizeStructuredFields(fields: Record<string, unknown>): Record<string, unknown> {
  return sanitizeValue(fields) as Record<string, unknown>;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) {
    return '[TRUNCATED]';
  }
  if (typeof value === 'string') {
    return redactSensitiveText(value);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : sanitizeValue(entry, depth + 1);
    }
    return out;
  }
  return '[UNSERIALIZABLE]';
}

function defaultSink(line: string, level: LogLevel): void {
  if (level === 'error') {
    // eslint-disable-next-line no-console -- Structured logger output sink (AGENTS.md §6)
    console.error(line);
    return;
  }
  if (level === 'warn') {
    // eslint-disable-next-line no-console -- Structured logger output sink (AGENTS.md §6)
    console.warn(line);
    return;
  }
  // eslint-disable-next-line no-console -- Structured logger output sink (AGENTS.md §6)
  console.info(line);
}

export interface LoggerOptions {
  requestId?: string | undefined;
  sink?: ((line: string, level: LogLevel) => void) | undefined;
  now?: (() => Date) | undefined;
}

export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

/** Creates a structured JSON logger that redacts secrets, cookies, and message content. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const sink = options.sink ?? defaultSink;
  const now = options.now ?? (() => new Date());

  const write = (level: LogLevel, event: string, fields?: Record<string, unknown>) => {
    const record: Record<string, unknown> = {
      level,
      event,
      time: now().toISOString(),
    };
    if (options.requestId) {
      record.requestId = options.requestId;
    }
    if (fields && Object.keys(fields).length > 0) {
      record.fields = sanitizeValue(fields);
    }
    sink(JSON.stringify(record), level);
  };

  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  };
}
