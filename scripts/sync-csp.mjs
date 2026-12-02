import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST_DIR = resolve(process.cwd(), 'apps/web/dist');
const DIST_HEADERS_PATH = join(DIST_DIR, '_headers');

const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const STYLE_TAG_RE = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
const HTML_OPEN_TAG_RE = /<[a-zA-Z][^>]*>/g;
const INLINE_STYLE_ATTR_RE = /\sstyle\s*=/i;
const INLINE_EVENT_ATTR_RE = /\son[a-z]+\s*=/i;

const ASTRO_STYLE_ALLOWLIST = new Set([
  'astro-island,astro-slot,astro-static-slot{display:contents}',
]);

const ASTRO_EVENT_RE = /new Event\((['"`])astro:(?:visible|load|idle|media|only)\1\)/;
const ASTRO_CUSTOM_ELEMENT_RE = /customElements\.define\((['"`])astro-island\1/;

/**
 * Checks whether an inline script body is one of Astro's built-in island hydration
 * bootstrap blocks (never author-written inline JavaScript).
 * @param {string} body
 * @returns {boolean}
 */
function isKnownAstroHydrationScript(body) {
  if (!body.startsWith('(function(){')) {
    return false;
  }
  return (
    (body.includes('self.Astro') && ASTRO_EVENT_RE.test(body)) || ASTRO_CUSTOM_ELEMENT_RE.test(body)
  );
}

/**
 * Computes a CSP-ready `sha256-<base64>` digest for an inline block.
 * @param {string} content
 * @returns {string}
 */
export function computeSha256Hash(content) {
  return `sha256-${createHash('sha256').update(content, 'utf8').digest('base64')}`;
}

/**
 * Inspects a built HTML document for forbidden inline styles/events/scripts and
 * extracts SHA-256 hashes for verified Astro hydration bootstrap blocks only.
 * @param {string} html
 * @param {string} relPath
 * @returns {{ scriptHashes: string[]; styleHashes: string[]; violations: string[] }}
 */
export function inspectBuiltHtmlForCsp(html, relPath) {
  /** @type {string[]} */
  const scriptHashes = [];
  /** @type {string[]} */
  const styleHashes = [];
  /** @type {string[]} */
  const violations = [];

  for (const match of html.matchAll(SCRIPT_TAG_RE)) {
    const body = match[2] ?? '';
    if (body.trim().length === 0) {
      continue;
    }
    if (!isKnownAstroHydrationScript(body)) {
      violations.push(
        `${relPath}: unexpected inline <script> block (only Astro hydration scripts are allowed)`,
      );
      continue;
    }
    scriptHashes.push(computeSha256Hash(body));
  }

  for (const match of html.matchAll(STYLE_TAG_RE)) {
    const body = match[2] ?? '';
    if (body.trim().length === 0) {
      continue;
    }
    if (!ASTRO_STYLE_ALLOWLIST.has(body.trim())) {
      violations.push(`${relPath}: unexpected inline <style> block (external stylesheets only)`);
      continue;
    }
    styleHashes.push(computeSha256Hash(body));
  }

  const withoutScriptsAndStyles = html.replace(SCRIPT_TAG_RE, '').replace(STYLE_TAG_RE, '');

  for (const tagMatch of withoutScriptsAndStyles.matchAll(HTML_OPEN_TAG_RE)) {
    const tag = tagMatch[0];
    if (INLINE_STYLE_ATTR_RE.test(tag)) {
      violations.push(`${relPath}: forbidden inline style="..." attribute found`);
    }
    if (INLINE_EVENT_ATTR_RE.test(tag)) {
      violations.push(`${relPath}: forbidden inline event handler attribute (on*=) found`);
    }
  }

  return { scriptHashes, styleHashes, violations };
}

/**
 * Builds the strict CSP directive string with sorted Astro SHA-256 hashes.
 * @param {readonly string[]} scriptHashes
 * @param {readonly string[]} styleHashes
 * @returns {string}
 */
export function buildHashedCspHeader(scriptHashes, styleHashes) {
  const sortedScripts = Array.from(new Set(scriptHashes))
    .sort()
    .map((h) => `'${h}'`);
  const sortedStyles = Array.from(new Set(styleHashes))
    .sort()
    .map((h) => `'${h}'`);

  const scriptSrc = ["'self'", 'https://challenges.cloudflare.com', ...sortedScripts].join(' ');
  const styleSrc = ["'self'", ...sortedStyles].join(' ');

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    "img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net",
    "font-src 'self'",
    "connect-src 'self' https://discord.com https://api.lanyard.rest",
    'frame-src https://challenges.cloudflare.com',
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/**
 * @param {string} dir
 * @param {string[]} out
 */
function collectHtmlFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      collectHtmlFiles(full, out);
    } else if (entry.endsWith('.html')) {
      out.push(full);
    }
  }
}

export function syncBuiltDistCsp() {
  if (!existsSync(DIST_DIR) || !existsSync(DIST_HEADERS_PATH)) {
    throw new Error('apps/web/dist or apps/web/dist/_headers missing; run astro build first');
  }

  /** @type {string[]} */
  const htmlFiles = [];
  collectHtmlFiles(DIST_DIR, htmlFiles);

  /** @type {Set<string>} */
  const allScriptHashes = new Set();
  /** @type {Set<string>} */
  const allStyleHashes = new Set();
  /** @type {string[]} */
  const allViolations = [];

  for (const filePath of htmlFiles) {
    const rel = relative(DIST_DIR, filePath).replaceAll('\\', '/');
    const html = readFileSync(filePath, 'utf8');
    const report = inspectBuiltHtmlForCsp(html, rel);
    for (const hash of report.scriptHashes) {
      allScriptHashes.add(hash);
    }
    for (const hash of report.styleHashes) {
      allStyleHashes.add(hash);
    }
    allViolations.push(...report.violations);
  }

  if (allViolations.length > 0) {
    console.error('CSP inline check failed:');
    for (const violation of allViolations) {
      console.error(`  - ${violation}`);
    }
    process.exit(1);
  }

  const csp = buildHashedCspHeader(Array.from(allScriptHashes), Array.from(allStyleHashes));
  const rawHeaders = readFileSync(DIST_HEADERS_PATH, 'utf8');
  if (!/^\s*Content-Security-Policy:/m.test(rawHeaders)) {
    throw new Error('Content-Security-Policy header line missing from apps/web/dist/_headers');
  }

  const updatedHeaders = rawHeaders.replace(/^(\s*Content-Security-Policy:).*$/m, `$1 ${csp}`);
  writeFileSync(DIST_HEADERS_PATH, updatedHeaders, 'utf8');

  console.log(
    `CSP synced in apps/web/dist/_headers (${htmlFiles.length} HTML file(s), ${allScriptHashes.size} script hash(es), ${allStyleHashes.size} style hash(es)).`,
  );
}

const isDirectEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectEntry) {
  syncBuiltDistCsp();
}
