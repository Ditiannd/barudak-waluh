import { z } from './zod-setup';

export const DEFAULT_SHORT_LINK_SOURCE = 'direct';
export const SHORT_LINK_SOURCE_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Validates and normalizes a `/join/:source` campaign slug (lowercase, 1-32 safe chars). */
export const ShortLinkSourceSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    SHORT_LINK_SOURCE_REGEX,
    'Source must be 1-32 characters using a-z, 0-9, underscore, or hyphen',
  );

export const LinkClickRowSchema = z.object({
  source: ShortLinkSourceSchema,
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  count: z.number().int().nonnegative(),
});

export type LinkClickRow = z.infer<typeof LinkClickRowSchema>;

export const LinkClickSourceTotalSchema = z.object({
  source: ShortLinkSourceSchema,
  total: z.number().int().nonnegative(),
});

export type LinkClickSourceTotal = z.infer<typeof LinkClickSourceTotalSchema>;

/**
 * Parses an optional `:source` path parameter for `/join` and `/join/:source`.
 * Empty or missing values map to `'direct'`; invalid characters return `null`.
 */
export function parseShortLinkSource(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_SHORT_LINK_SOURCE;
  }
  const parsed = ShortLinkSourceSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Formats a Unix timestamp (seconds) as `YYYY-MM-DD` in the configured IANA timezone.
 */
export function formatLinkClickDay(nowSeconds: number, timezone: string): string {
  const date = new Date(nowSeconds * 1000);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
