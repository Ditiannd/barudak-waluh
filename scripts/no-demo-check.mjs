import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', '.astro', '.wrangler', '.git']);
const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.pdf',
  '.zip',
  '.wasm',
]);

const CONTENT_RULES = [
  {
    id: 'forbidden-word',
    pattern:
      /\b(?:contoh balasan|data contoh|preview desain|placeholder text|contoh|sample|demo|preview|lorem)\b/gi,
    message: 'Demo/sample/placeholder wording is forbidden in runtime code and build output',
  },
  {
    id: 'bracket-placeholder',
    pattern: /\[[A-Z][A-Z0-9 ]{2,}\]/g,
    message: 'Bracketed placeholder (e.g. [NAMA EVENT]) is forbidden',
  },
  {
    id: 'unfinished-marker',
    pattern: /\b(?:TODO|FIXME|XXX|debugger)\b|\bconsole\.log\b|\.only\(/g,
    message:
      'Unfinished/debug marker (TODO, FIXME, XXX, console.log, debugger, .only() is forbidden',
  },
  {
    id: 'fake-snowflake',
    pattern: /\b(?:0{17,20}|123456789012345678)\b/g,
    message: 'All-zero or known fake Discord snowflake ID is forbidden',
  },
  {
    id: 'mock-import',
    pattern:
      /\b(?:import\s+[^;'"\n]+\s+from\s+|require\s*\(\s*)['"][^'"]*(?:mock|fixture|stub)[^'"]*['"]/gi,
    message: 'Importing mock, fixture, or stub modules from runtime code is forbidden',
  },
];

/**
 * Loads and validates human-reviewed exceptions from scripts/no-demo-exceptions.json.
 * @param {string} exceptionsPath
 * @returns {Array<{ path: string; rule: string; match: string; reason: string }>}
 */
export function loadExceptions(exceptionsPath) {
  if (!existsSync(exceptionsPath)) {
    return [];
  }
  const parsed = JSON.parse(readFileSync(exceptionsPath, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error('no-demo-exceptions.json must be a JSON array');
  }
  for (const entry of parsed) {
    if (
      typeof entry?.path !== 'string' ||
      typeof entry?.rule !== 'string' ||
      typeof entry?.match !== 'string' ||
      typeof entry?.reason !== 'string' ||
      entry.reason.trim().length < 5
    ) {
      throw new Error(
        'Every no-demo exception must specify path, rule, match, and a human-reviewed reason.',
      );
    }
  }
  return parsed;
}

/**
 * Recursively collects files under rootDir, skipping build caches and binary files.
 * @param {string} dir
 * @param {string[]} out
 */
function walkFiles(dir, out) {
  if (!existsSync(dir)) {
    return;
  }
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkFiles(full, out);
    } else if (stat.isFile()) {
      out.push(full);
    }
  }
}

/**
 * Runs the docs/PRODUCTION.md §11 no-demo guard over target directories.
 * @param {{ rootDir: string; scanDirs?: readonly string[]; exceptionsPath?: string }} options
 * @returns {{ ok: boolean; filesChecked: number; findings: Array<{ file: string; line: number; rule: string; match: string; message: string }> }}
 */
export function runNoDemoCheck(options) {
  const rootDir = resolve(options.rootDir);
  const scanDirs = options.scanDirs ?? ['apps', 'packages'];
  const exceptionsPath =
    options.exceptionsPath ?? resolve(rootDir, 'scripts', 'no-demo-exceptions.json');
  const exceptions = loadExceptions(exceptionsPath);

  /** @type {string[]} */
  const files = [];
  for (const relDir of scanDirs) {
    walkFiles(resolve(rootDir, relDir), files);
  }

  /** @type {Array<{ file: string; line: number; rule: string; match: string; message: string }>} */
  const findings = [];
  let filesChecked = 0;

  for (const filePath of files) {
    const relPath = relative(rootDir, filePath).replaceAll('\\', '/');
    const lowerName = relPath.toLowerCase();

    if (lowerName.endsWith('.dc.html')) {
      findings.push({
        file: relPath,
        line: 1,
        rule: 'forbidden-filename',
        match: relPath,
        message: 'Design preview *.dc.html files must never ship in runtime directories',
      });
      filesChecked += 1;
      continue;
    }

    if (BINARY_EXTS.has(extname(lowerName))) {
      continue;
    }

    filesChecked += 1;
    const content = readFileSync(filePath, 'utf8');
    const lines = content.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx] ?? '';
      for (const rule of CONTENT_RULES) {
        rule.pattern.lastIndex = 0;
        let m;
        while ((m = rule.pattern.exec(lineText)) !== null) {
          const matchedText = m[0];
          const exempted = exceptions.some(
            (ex) =>
              (ex.path === relPath || (ex.path.endsWith('/') && relPath.startsWith(ex.path))) &&
              ex.rule === rule.id &&
              ex.match.toLowerCase() === matchedText.toLowerCase(),
          );
          if (!exempted) {
            findings.push({
              file: relPath,
              line: idx + 1,
              rule: rule.id,
              match: matchedText,
              message: rule.message,
            });
          }
        }
      }
    }
  }

  return { ok: findings.length === 0, filesChecked, findings };
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const result = runNoDemoCheck({ rootDir: process.cwd() });
  if (!result.ok) {
    for (const f of result.findings) {
      process.stderr.write(
        `[no-demo] ${f.file}:${f.line} (${f.rule}) matched "${f.match}": ${f.message}\n`,
      );
    }
    process.exit(1);
  }
  process.stdout.write(`No-demo guard passed (${result.filesChecked} file(s) checked).\n`);
}
