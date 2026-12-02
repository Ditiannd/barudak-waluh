import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

const DIST_ROOT = resolve(process.cwd(), 'apps/web/dist');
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
};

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
      : [join(DIST_ROOT, trimmed), join(DIST_ROOT, trimmed, 'index.html')];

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

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const filePath = resolveDistFile(req.url ?? '/');
  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const body = readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(body.byteLength),
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
});

server.listen(PORT, HOST, () => {
  console.log(`Serving apps/web/dist on http://${HOST}:${PORT}`);
});
