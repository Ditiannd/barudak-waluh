import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const MAX_PAGE_JS_GZIP_BYTES = 60 * 1024;

/**
 * @param {string} dir
 * @param {string[]} [out]
 * @returns {string[]}
 */
function collectHtmlFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectHtmlFiles(full, out);
    } else if (entry.endsWith('.html')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * @param {string} rootDir
 * @param {string} candidate
 * @returns {boolean}
 */
function isInsideDir(rootDir, candidate) {
  const prefix = rootDir.endsWith(sep) ? rootDir : `${rootDir}${sep}`;
  return candidate.startsWith(prefix);
}

/**
 * Extracts local script entrypoints from script tags, astro-island attributes, and modulepreload links.
 * @param {string} html
 * @returns {string[]}
 */
function extractScriptRefs(html) {
  /** @type {string[]} */
  const refs = [];
  const patterns = [
    /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi,
    /<astro-island\b[^>]*\bcomponent-url=["']([^"']+)["'][^>]*>/gi,
    /<astro-island\b[^>]*\brenderer-url=["']([^"']+)["'][^>]*>/gi,
    /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi,
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']modulepreload["'][^>]*>/gi,
  ];
  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(html)) !== null) {
      if (match[1]) {
        refs.push(match[1]);
      }
    }
  }
  return refs;
}

/**
 * Extracts static and dynamic relative JS/MJS module specifiers from a bundle chunk.
 * @param {string} jsContent
 * @returns {string[]}
 */
function extractJsImports(jsContent) {
  /** @type {string[]} */
  const imports = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.[^"']+\.m?js)["']/g,
    /\bimport\s*\(\s*["'](\.[^"']+\.m?js)["']\s*\)/g,
  ];
  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(jsContent)) !== null) {
      if (match[1]) {
        imports.push(match[1]);
      }
    }
  }
  return imports;
}

/**
 * @param {string} distDir
 * @param {string} htmlRelDir
 * @param {string} src
 * @returns {string | null}
 */
function resolveLocalAsset(distDir, htmlRelDir, src) {
  if (/^(?:https?:)?\/\//i.test(src) || src.startsWith('data:')) {
    return null;
  }
  const cleanSrc = src.split('?')[0]?.split('#')[0] ?? '';
  if (!cleanSrc.endsWith('.js') && !cleanSrc.endsWith('.mjs')) {
    return null;
  }
  const relPosix = cleanSrc.startsWith('/')
    ? cleanSrc.slice(1)
    : posix.normalize(posix.join(htmlRelDir, cleanSrc));
  const candidate = resolve(distDir, relPosix);
  return isInsideDir(distDir, candidate) ? candidate : null;
}

/**
 * Measures total gzipped JS bytes referenced by each built HTML page.
 * @param {string} distDir
 * @param {number} [maxBytes]
 * @returns {{
 *   ok: boolean;
 *   maxBytes: number;
 *   pages: Array<{ page: string; gzipBytes: number; scripts: number }>;
 *   violations: Array<{ page: string; gzipBytes: number; scripts: number }>;
 * }}
 */
export function checkBundleBudget(distDir, maxBytes = MAX_PAGE_JS_GZIP_BYTES) {
  if (!existsSync(distDir)) {
    throw new Error(`Build output directory not found: ${distDir}`);
  }
  const resolvedDist = resolve(distDir);
  const htmlFiles = collectHtmlFiles(resolvedDist);
  /** @type {Array<{ page: string; gzipBytes: number; scripts: number }>} */
  const pages = [];
  /** @type {Array<{ page: string; gzipBytes: number; scripts: number }>} */
  const violations = [];

  for (const htmlPath of htmlFiles) {
    const html = readFileSync(htmlPath, 'utf8');
    const htmlRel = relative(resolvedDist, htmlPath).replaceAll('\\', '/');
    const htmlRelDir = posix.dirname(htmlRel) === '.' ? '' : posix.dirname(htmlRel);
    /** @type {Set<string>} */
    const visited = new Set();
    /** @type {string[]} */
    const queue = [];

    for (const src of extractScriptRefs(html)) {
      const assetPath = resolveLocalAsset(resolvedDist, htmlRelDir, src);
      if (assetPath && existsSync(assetPath)) {
        queue.push(assetPath);
      }
    }

    let gzipBytes = 0;
    while (queue.length > 0) {
      const filePath = queue.shift();
      if (!filePath || visited.has(filePath) || !existsSync(filePath)) {
        continue;
      }
      visited.add(filePath);
      const jsBuf = readFileSync(filePath);
      gzipBytes += gzipSync(jsBuf).length;

      const fileDir = dirname(filePath);
      for (const spec of extractJsImports(jsBuf.toString('utf8'))) {
        const depPath = resolve(fileDir, spec);
        if (isInsideDir(resolvedDist, depPath) && existsSync(depPath)) {
          queue.push(depPath);
        }
      }
    }

    const entry = { page: htmlRel, gzipBytes, scripts: visited.size };
    pages.push(entry);
    if (gzipBytes > maxBytes) {
      violations.push(entry);
    }
  }

  return { ok: violations.length === 0, maxBytes, pages, violations };
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const distDir = resolve(process.cwd(), 'apps/web/dist');
  const result = checkBundleBudget(distDir);
  for (const page of result.pages) {
    console.log(`${page.page}: ${page.gzipBytes} B gzip JS (${page.scripts} script(s))`);
  }
  if (!result.ok) {
    console.error(`Bundle budget exceeded (max ${result.maxBytes} B gzip JS per page).`);
    process.exit(1);
  }
  console.log(`Bundle budget passed (${result.pages.length} page(s), max ${result.maxBytes} B).`);
}
