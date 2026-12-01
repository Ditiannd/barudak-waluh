import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const SCAN_ROOTS = ['apps', 'packages', 'tests', 'scripts', 'wrangler.jsonc', '.dev.vars.example'];
const SKIP_DIRS = new Set(['node_modules', '.astro', '.wrangler', 'coverage', '.git']);

const SECRET_PATTERNS = [
  { name: 'Private key block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    name: 'Discord webhook URL',
    regex:
      /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{10,}/,
  },
  {
    name: 'Discord bot token shape',
    regex: /[MN][A-Za-z\d]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,}/,
  },
  {
    name: 'Cloudflare API token assignment',
    regex: /CLOUDFLARE_API_TOKEN\s*[:=]\s*["']?[A-Za-z0-9_-]{20,}/,
  },
  {
    name: 'Non-empty .dev.vars secret',
    regex:
      /^(?:DISCORD_BOT_TOKEN|DISCORD_CLIENT_SECRET|SESSION_PEPPER|TOKEN_ENC_KEY|TURNSTILE_SECRET|INGEST_SECRET|WEBHOOK_[A-Z0-9_]+)=.+$/m,
  },
];

/**
 * @param {string} targetPath
 * @param {string[]} out
 * @returns {void}
 */
function collectFiles(targetPath, out) {
  let stats;
  try {
    stats = statSync(targetPath);
  } catch {
    return;
  }
  if (stats.isFile()) {
    out.push(targetPath);
    return;
  }
  if (!stats.isDirectory()) {
    return;
  }
  for (const entry of readdirSync(targetPath)) {
    if (SKIP_DIRS.has(entry)) {
      continue;
    }
    collectFiles(join(targetPath, entry), out);
  }
}

/** @type {string[]} */
const files = [];
for (const rootEntry of SCAN_ROOTS) {
  collectFiles(join(ROOT, rootEntry), files);
}

/** @type {string[]} */
const findings = [];
for (const filePath of files) {
  const rel = relative(ROOT, filePath).replaceAll('\\', '/');
  const content = readFileSync(filePath, 'utf8');
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.regex.test(content)) {
      findings.push(`${rel}: matched ${pattern.name}`);
    }
  }
}

if (findings.length > 0) {
  console.error('Secret scan failed:');
  for (const finding of findings) {
    console.error(`  - ${finding}`);
  }
  process.exit(1);
}

console.log(`Secret scan passed (${files.length} files checked).`);
