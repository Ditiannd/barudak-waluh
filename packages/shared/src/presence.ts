import { z } from './zod-setup';
import { normalizeMemberName } from './widget';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const ICON_HASH_RE = /^[A-Za-z0-9_]{2,128}$/;
const ALLOWED_ICON_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const RELATIVE_ICON_PATH_RE = /^\/[A-Za-z0-9/_-]+\.(?:png|webp|svg|jpg|jpeg)$/;

/** Zod schema for an entry in Discord's public detectable applications list (B1). */
export const DetectableAppSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  name: z.string().min(1),
  aliases: z.array(z.string()).optional(),
  icon: z.string().nullable().optional(),
});

export const DetectableAppListSchema = z.array(DetectableAppSchema);
export type DetectableApp = z.infer<typeof DetectableAppSchema>;

/** Zod schema for the Spotify subset of Lanyard's REST v1 user response (B2). */
export const LanyardResponseSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      listening_to_spotify: z.boolean().optional(),
      spotify: z
        .object({
          song: z.string().min(1),
          artist: z.string().min(1),
          album: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
});

export interface LanyardSong {
  title: string;
  artist: string;
}

/** Normalizes a game title for case- and punctuation-insensitive icon lookup. */
export function normalizeGameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Validates an icon URL override (relative asset path or official Discord CDN HTTPS URL). */
export function sanitizeGameIconUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.includes('..') || trimmed.includes('\\')) {
    return null;
  }
  if (RELATIVE_ICON_PATH_RE.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !ALLOWED_ICON_HOSTS.has(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Builds a normalized lookup map from Discord's detectable applications list. */
export function buildDetectableIconMap(apps: readonly DetectableApp[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const app of apps) {
    if (!app.icon || !ICON_HASH_RE.test(app.icon)) {
      continue;
    }
    const url = `https://cdn.discordapp.com/app-icons/${app.id}/${app.icon}.png?size=64`;
    const primaryKey = normalizeGameKey(app.name);
    if (primaryKey && !map.has(primaryKey)) {
      map.set(primaryKey, url);
    }
    if (app.aliases) {
      for (const alias of app.aliases) {
        const aliasKey = normalizeGameKey(alias);
        if (aliasKey && !map.has(aliasKey)) {
          map.set(aliasKey, url);
        }
      }
    }
  }
  return map;
}

export interface ResolveGameIconOptions {
  detectableMap?: ReadonlyMap<string, string> | undefined;
  manualOverrides?: Readonly<Record<string, string>> | undefined;
}

/**
 * Resolves a game name to a safe icon URL: manual overrides take priority over Discord's
 * detectable list; returns null so callers render a fallback gamepad glyph.
 */
export function resolveGameIconUrl(
  gameName: string,
  options: ResolveGameIconOptions = {},
): string | null {
  const key = normalizeGameKey(gameName);
  if (!key) {
    return null;
  }

  if (options.manualOverrides) {
    for (const [overrideName, overrideUrl] of Object.entries(options.manualOverrides)) {
      if (normalizeGameKey(overrideName) === key) {
        const safeOverride = sanitizeGameIconUrl(overrideUrl);
        if (safeOverride) {
          return safeOverride;
        }
      }
    }
  }

  const fromDetectable = options.detectableMap?.get(key);
  return sanitizeGameIconUrl(fromDetectable);
}

/** Extracts active Spotify song title and artist from a Lanyard REST v1 response. */
export function parseLanyardSong(raw: unknown): LanyardSong | null {
  const parsed = LanyardResponseSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.success) {
    return null;
  }
  const data = parsed.data.data;
  if (!data?.listening_to_spotify || !data.spotify) {
    return null;
  }
  const title = data.spotify.song.trim();
  const artist = data.spotify.artist.trim();
  if (!title || !artist) {
    return null;
  }
  return { title, artist };
}

/** Matches a Discord widget display name against the opt-in `presence.lanyardUsers` map. */
export function matchLanyardUserId(
  memberName: string,
  lanyardUsers: Readonly<Record<string, string>>,
): string | null {
  const normalizedTarget = normalizeMemberName(memberName);
  if (!normalizedTarget) {
    return null;
  }
  for (const [configuredName, userId] of Object.entries(lanyardUsers)) {
    if (normalizeMemberName(configuredName) === normalizedTarget && SNOWFLAKE_RE.test(userId)) {
      return userId;
    }
  }
  return null;
}
