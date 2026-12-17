import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

const DIST_ROOT = resolve(process.cwd(), 'apps/web/dist');
const DIST_HEADERS_FILE = join(DIST_ROOT, '_headers');
const PORT = Number(process.env.E2E_PORT ?? '4321');
const HOST = '127.0.0.1';

/** @type {Record<string, string>} */
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/**
 * Parses Cloudflare Static Assets `_headers` rules so local E2E serves identical security headers.
 * @returns {Array<{ pattern: string; headers: Array<[string, string]> }>}
 */
function loadHeaderRules() {
  if (!existsSync(DIST_HEADERS_FILE)) {
    return [];
  }
  const lines = readFileSync(DIST_HEADERS_FILE, 'utf8').split(/\r?\n/);
  /** @type {Array<{ pattern: string; headers: Array<[string, string]> }>} */
  const rules = [];
  /** @type {{ pattern: string; headers: Array<[string, string]> } | null} */
  let current = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) {
      continue;
    }
    if (!/^\s/.test(line)) {
      current = { pattern: line.trim(), headers: [] };
      rules.push(current);
      continue;
    }
    if (current) {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const key = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        current.headers.push([key, value]);
      }
    }
  }
  return rules;
}

/**
 * @param {string} pattern
 * @param {string} pathname
 * @returns {boolean}
 */
function matchesHeaderPattern(pattern, pathname) {
  if (pattern === '/*') {
    return true;
  }
  if (pattern.endsWith('/*')) {
    const prefix = pattern.slice(0, -1);
    return pathname.startsWith(prefix);
  }
  return pathname === pattern;
}

/**
 * Resolves a request pathname to a file inside apps/web/dist without leaving DIST_ROOT.
 * @param {string} rawPath
 * @returns {string | null}
 */
function resolveDistFile(rawPath) {
  const cleanPath = decodeURIComponent(rawPath.split('?')[0] ?? '/');
  const trimmed = cleanPath.replace(/^\/+/, '');
  const candidates =
    trimmed === ''
      ? [join(DIST_ROOT, 'index.html')]
      : [
          join(DIST_ROOT, trimmed),
          join(DIST_ROOT, `${trimmed}.html`),
          join(DIST_ROOT, trimmed, 'index.html'),
        ];

  for (const candidate of candidates) {
    const resolved = resolve(candidate);
    if (resolved !== DIST_ROOT && !resolved.startsWith(`${DIST_ROOT}${sep}`)) {
      continue;
    }
    if (existsSync(resolved) && statSync(resolved).isFile()) {
      return resolved;
    }
  }
  return null;
}

const headerRules = loadHeaderRules();

/**
 * Merges base response headers with matching Cloudflare `_headers` rules for a pathname.
 * @param {string} pathname
 * @param {Record<string, string>} baseHeaders
 * @returns {Record<string, string>}
 */
function buildResponseHeaders(pathname, baseHeaders) {
  /** @type {Record<string, string>} */
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    ...baseHeaders,
  };

  for (const rule of headerRules) {
    if (matchesHeaderPattern(rule.pattern, pathname)) {
      for (const [k, v] of rule.headers) {
        headers[k] = v;
      }
    }
  }
  return headers;
}

const server = createServer((req, res) => {
  const pathname = (req.url ?? '/').split('?')[0] ?? '/';

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(
      405,
      buildResponseHeaders(pathname, { 'Content-Type': 'text/plain; charset=utf-8' }),
    );
    res.end('Method Not Allowed');
    return;
  }

  const filePath = resolveDistFile(pathname);
  if (!filePath) {
    res.writeHead(
      404,
      buildResponseHeaders(pathname, { 'Content-Type': 'text/plain; charset=utf-8' }),
    );
    res.end('Not Found');
    return;
  }

  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const body = readFileSync(filePath);

  const headers = buildResponseHeaders(pathname, {
    'Content-Type': contentType,
    'Content-Length': String(body.byteLength),
  });

  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
});

server.listen(PORT, HOST, () => {
  console.log(`Serving apps/web/dist on http://${HOST}:${PORT}`);
});
