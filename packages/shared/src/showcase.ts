import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
const DISCORD_MENTION_RE = /@(everyone|here)|<@!?\d+>|<@&\d+>/gi;

/** Maximum raw image upload size (5 MB, docs/SECURITY.md §6 & docs/BARUDAK-WALUH.md §7). */
export const SHOWCASE_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Maximum allowed input image dimension per side (4000 px). */
export const SHOWCASE_MAX_INPUT_DIMENSION = 4000;
/** Maximum resized output dimension stored in R2 (1600 px). */
export const SHOWCASE_MAX_OUTPUT_DIMENSION = 1600;
/** Daily showcase submissions allowed per member (BW-31). */
export const SHOWCASE_DAILY_UPLOAD_LIMIT = 3;
/** Maximum caption length in characters (BW-31). */
export const SHOWCASE_CAPTION_MAX_CHARS = 120;
/** Storage warning threshold (70% of 10 GB R2 free tier). */
export const R2_STORAGE_WARNING_BYTES = 7 * 1024 * 1024 * 1024;

export const SHOWCASE_KINDS = ['image', 'clip'] as const;
export const ShowcaseKindSchema = z.enum(SHOWCASE_KINDS);
export type ShowcaseKind = z.infer<typeof ShowcaseKindSchema>;

export const SHOWCASE_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const ShowcaseStatusSchema = z.enum(SHOWCASE_STATUSES);
export type ShowcaseStatus = z.infer<typeof ShowcaseStatusSchema>;

export const ALLOWED_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

/** Safe R2 media key format (random 32-char hex ID; never contains user filenames). */
export const MEDIA_KEY_RE = /^(showcase|mirror)\/[a-f0-9]{32}\.(webp|png|jpg)$/;

const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'clips.youtube.com',
]);

const ALLOWED_TWITCH_HOSTS = new Set([
  'twitch.tv',
  'www.twitch.tv',
  'm.twitch.tv',
  'clips.twitch.tv',
]);

const ALLOWED_DISCORD_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

export type ImageInspectionResult =
  | {
      ok: true;
      mimeType: AllowedImageMimeType;
      width: number;
      height: number;
      sizeBytes: number;
    }
  | {
      ok: false;
      reason:
        'empty' | 'too_large' | 'unsupported_signature' | 'corrupt_header' | 'dimensions_exceeded';
    };

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) {
    return null;
  }
  // Verify IHDR chunk tag at bytes 12..15
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  return {
    width: readUint32BE(bytes, 16),
    height: readUint32BE(bytes, 20),
  };
}

function isJpegSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let offset = 2;
  const len = bytes.byteLength;
  while (offset + 4 <= len) {
    if (bytes[offset] !== 0xff) {
      return null;
    }
    while (offset < len && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= len) {
      return null;
    }
    const marker = bytes[offset] ?? 0;
    offset += 1;
    // Start of Scan (SOS) reached before any SOF frame header
    if (marker === 0xda) {
      return null;
    }
    // Standalone markers without length (TEM, RST0-RST7, SOI, EOI)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      continue;
    }
    if (offset + 2 > len) {
      return null;
    }
    const segmentLen = readUint16BE(bytes, offset);
    if (segmentLen < 2 || offset + segmentLen > len) {
      return null;
    }
    // ITU T.81 Start-Of-Frame markers (SOF0..SOF15, excluding DHT 0xC4, JPG 0xC8, DAC 0xCC)
    if (isJpegSofMarker(marker)) {
      if (offset + 7 > len) {
        return null;
      }
      return {
        height: readUint16BE(bytes, offset + 3),
        width: readUint16BE(bytes, offset + 5),
      };
    }
    offset += segmentLen;
  }
  return null;
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 30) {
    return null;
  }
  const c0 = bytes[12];
  const c1 = bytes[13];
  const c2 = bytes[14];
  const c3 = bytes[15];
  // 'VP8X' extended header
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    return {
      width: readUint24LE(bytes, 24) + 1,
      height: readUint24LE(bytes, 27) + 1,
    };
  }
  // 'VP8 ' lossy bitstream
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return null;
    }
    return {
      width: readUint16LE(bytes, 26) & 0x3fff,
      height: readUint16LE(bytes, 28) & 0x3fff,
    };
  }
  // 'VP8L' lossless bitstream
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes[20] !== 0x2f) {
      return null;
    }
    const bits =
      (bytes[21] ?? 0) |
      ((bytes[22] ?? 0) << 8) |
      ((bytes[23] ?? 0) << 16) |
      ((bytes[24] ?? 0) << 24);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
    };
  }
  return null;
}

/**
 * Verifies image magic bytes and pixel dimensions directly from raw binary bytes
 * (`docs/SECURITY.md` §6). Strictly accepts PNG, JPEG, and WebP only — rejects SVG,
 * HTML, GIF, polyglots, oversized files (> 5 MB), and dimensions > `maxDimension`.
 */
export function inspectImageBytes(
  bytes: Uint8Array,
  maxDimension: number = SHOWCASE_MAX_INPUT_DIMENSION,
  maxBytes: number = SHOWCASE_MAX_IMAGE_BYTES,
): ImageInspectionResult {
  if (bytes.byteLength === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, reason: 'too_large' };
  }
  if (bytes.byteLength < 12) {
    return { ok: false, reason: 'unsupported_signature' };
  }

  let mimeType: AllowedImageMimeType;
  let dims: { width: number; height: number } | null;

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    mimeType = 'image/png';
    dims = parsePngDimensions(bytes);
  } else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    mimeType = 'image/jpeg';
    dims = parseJpegDimensions(bytes);
  } else if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    mimeType = 'image/webp';
    dims = parseWebpDimensions(bytes);
  } else {
    return { ok: false, reason: 'unsupported_signature' };
  }

  if (!dims || dims.width < 1 || dims.height < 1) {
    return { ok: false, reason: 'corrupt_header' };
  }
  if (dims.width > maxDimension || dims.height > maxDimension) {
    return { ok: false, reason: 'dimensions_exceeded' };
  }

  return {
    ok: true,
    mimeType,
    width: dims.width,
    height: dims.height,
    sizeBytes: bytes.byteLength,
  };
}

/**
 * Validates a member-submitted clip URL against the strict YouTube/Twitch HTTPS allow-list
 * (`docs/SECURITY.md` §6, `docs/BARUDAK-WALUH.md` §7). Never fetched by the server.
 */
export function parseAllowedClipUrl(
  raw: string,
): { url: string; provider: 'youtube' | 'twitch' } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 300) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return { url: parsed.toString(), provider: 'youtube' };
  }
  if (ALLOWED_TWITCH_HOSTS.has(host)) {
    return { url: parsed.toString(), provider: 'twitch' };
  }
  return null;
}

/** Validates an official Discord CDN attachment URL before mirroring to R2 (`T-050` SSRF guard). */
export function isAllowedDiscordMediaUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    ALLOWED_DISCORD_CDN_HOSTS.has(parsed.hostname.toLowerCase())
  );
}

/** Normalizes and sanitizes a showcase caption (NFKC, strips control/bidi & Discord mentions). */
export function sanitizeShowcaseCaption(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(DISCORD_MENTION_RE, '[mention]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SHOWCASE_CAPTION_MAX_CHARS);
}

/** Generates a random, collision-resistant R2 object key without user-supplied filenames. */
export function buildRandomMediaKey(
  prefix: 'showcase' | 'mirror',
  ext: 'webp' | 'png' | 'jpg' = 'webp',
): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}/${hex}.${ext}`;
}

export const CreateShowcaseClipRequestSchema = z
  .object({
    kind: z.literal('clip'),
    url: z.string().trim().min(10).max(300),
    caption: z.string().max(SHOWCASE_CAPTION_MAX_CHARS).optional(),
  })
  .strict();
export type CreateShowcaseClipRequest = z.infer<typeof CreateShowcaseClipRequestSchema>;

export const StaffReviewShowcaseRequestSchema = z
  .object({
    status: z.enum(['approved', 'rejected']),
  })
  .strict();
export type StaffReviewShowcaseRequest = z.infer<typeof StaffReviewShowcaseRequestSchema>;

export const ShowcaseItemSchema = z.object({
  id: z.number().int().positive(),
  authorId: z.string().regex(SNOWFLAKE_RE),
  kind: ShowcaseKindSchema,
  imageUrl: z.string().min(1).nullable(),
  clipUrl: z.string().url().nullable(),
  clipProvider: z.enum(['youtube', 'twitch']).nullable(),
  caption: z.string().max(SHOWCASE_CAPTION_MAX_CHARS),
  status: ShowcaseStatusSchema,
  createdAt: z.number().int().nonnegative(),
});
export type ShowcaseItem = z.infer<typeof ShowcaseItemSchema>;

export const ShowcaseListResponseSchema = z.object({
  items: z.array(ShowcaseItemSchema),
});
export type ShowcaseListResponse = z.infer<typeof ShowcaseListResponseSchema>;

export const ShowcaseMutationResponseSchema = z.object({
  ok: z.literal(true),
  item: ShowcaseItemSchema,
});
export type ShowcaseMutationResponse = z.infer<typeof ShowcaseMutationResponseSchema>;
