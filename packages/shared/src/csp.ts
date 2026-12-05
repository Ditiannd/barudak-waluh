const SHA256_HASH_RE = /^sha256-[A-Za-z0-9+/]{43}=$/;

export interface BuildCspOptions {
  scriptHashes?: readonly string[] | undefined;
  styleHashes?: readonly string[] | undefined;
}

function normalizeHashes(hashes: readonly string[] | undefined): string[] {
  if (!hashes || hashes.length === 0) {
    return [];
  }
  const unique = new Set<string>();
  for (const hash of hashes) {
    const trimmed = hash.trim();
    if (!SHA256_HASH_RE.test(trimmed)) {
      throw new Error(`Invalid CSP SHA-256 hash token: ${trimmed}`);
    }
    unique.add(`'${trimmed}'`);
  }
  return Array.from(unique).sort();
}

/**
 * Builds the strict docs/SECURITY.md section 7 Content-Security-Policy header.
 * Never permits 'unsafe-inline', 'unsafe-eval', or wildcard origins; optional SHA-256
 * hashes are strictly validated for Astro's hydration bootstrap blocks.
 */
export function buildCspHeader(options: BuildCspOptions = {}): string {
  const scriptTokens = [
    "'self'",
    'https://challenges.cloudflare.com',
    ...normalizeHashes(options.scriptHashes),
  ];
  const styleTokens = ["'self'", ...normalizeHashes(options.styleHashes)];

  return [
    "default-src 'self'",
    `script-src ${scriptTokens.join(' ')}`,
    `style-src ${styleTokens.join(' ')}`,
    "img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net",
    "font-src 'self'",
    "connect-src 'self' https://discord.com https://api.lanyard.rest",
    'frame-src https://challenges.cloudflare.com https://open.spotify.com https://www.youtube-nocookie.com',
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/** Strict baseline CSP without any inline hashes (used on Worker API/JSON routes). */
export const BASE_CSP = buildCspHeader();
