import {
  DetectableAppListSchema,
  buildDetectableIconMap,
  parseLanyardSong,
  type LanyardSong,
} from '@barudak-waluh/shared';

const DETECTABLE_APPS_URL = 'https://discord.com/api/v10/applications/detectable';
const LANYARD_API_BASE = 'https://api.lanyard.rest/v1/users';
export const DETECTABLE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_LANYARD_USERS = 20;
const SNOWFLAKE_RE = /^\d{17,20}$/;

interface DetectableCacheState {
  expiresAt: number;
  icons: Map<string, string>;
}

let detectableCache: DetectableCacheState | null = null;

/** Clears the 24 h in-memory detectable game icons cache (used in unit tests). */
export function resetDetectableIconCache(): void {
  detectableCache = null;
}

export interface FetchDetectableIconsOptions {
  fetchFn?: typeof fetch | undefined;
  nowMs?: (() => number) | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * Fetches Discord's public detectable-applications list and caches the icon map in memory for 24 h.
 * Degrades gracefully to an empty map if the unofficial endpoint fails or changes shape (B1).
 */
export async function fetchDetectableGameIcons(
  options: FetchDetectableIconsOptions = {},
): Promise<Map<string, string>> {
  const now = options.nowMs ? options.nowMs() : Date.now();
  if (detectableCache && now < detectableCache.expiresAt) {
    return detectableCache.icons;
  }

  const fetchFn = options.fetchFn ?? fetch;
  try {
    const response = await fetchFn(DETECTABLE_APPS_URL, {
      headers: { Accept: 'application/json' },
      signal: options.signal ?? null,
    });
    if (!response.ok) {
      return detectableCache?.icons ?? new Map();
    }
    const raw: unknown = await response.json();
    const parsed = DetectableAppListSchema.safeParse(raw);
    if (!parsed.success) {
      return detectableCache?.icons ?? new Map();
    }
    const icons = buildDetectableIconMap(parsed.data);
    detectableCache = {
      icons,
      expiresAt: now + DETECTABLE_CACHE_TTL_MS,
    };
    return icons;
  } catch {
    return detectableCache?.icons ?? new Map();
  }
}

export interface FetchLanyardSongsOptions {
  fetchFn?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * Fetches active Spotify listening status for opted-in users in `presence.lanyardUsers` (B2).
 * Makes zero network requests when the opt-in map is empty, and degrades gracefully per user.
 */
export async function fetchLanyardSongs(
  lanyardUsers: Readonly<Record<string, string>>,
  options: FetchLanyardSongsOptions = {},
): Promise<Map<string, LanyardSong>> {
  const uniqueUserIds = Array.from(
    new Set(Object.values(lanyardUsers).filter((id) => SNOWFLAKE_RE.test(id))),
  ).slice(0, MAX_LANYARD_USERS);

  const songs = new Map<string, LanyardSong>();
  if (uniqueUserIds.length === 0) {
    return songs;
  }

  const fetchFn = options.fetchFn ?? fetch;
  const results = await Promise.allSettled(
    uniqueUserIds.map(async (userId) => {
      const response = await fetchFn(`${LANYARD_API_BASE}/${userId}`, {
        headers: { Accept: 'application/json' },
        signal: options.signal ?? null,
      });
      if (!response.ok) {
        return { userId, song: null as LanyardSong | null };
      }
      const raw: unknown = await response.json();
      return { userId, song: parseLanyardSong(raw) };
    }),
  );

  for (const outcome of results) {
    if (outcome.status === 'fulfilled' && outcome.value.song) {
      songs.set(outcome.value.userId, outcome.value.song);
    }
  }
  return songs;
}
