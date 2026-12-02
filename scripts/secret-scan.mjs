import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.cwd();
const SCAN_ROOTS = ['apps', 'packages', 'tests', 'scripts', 'wrangler.jsonc', '.dev.vars.example'];
const SKIP_DIRS = new Set(['node_modules', '.astro', '.wrangler', 'coverage', '.git', 'dist']);
const TEXT_EXTENSIONS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.astro',
  '.css',
  '.json',
  '.jsonc',
  '.txt',
  '.xml',
  '.toml',
  '.yml',
  '.yaml',
  '',
]);

const FORBIDDEN_WEB_SECRET_NAMES = [
  'DISCORD_BOT_TOKEN',
  'DISCORD_CLIENT_SECRET',
  'SESSION_PEPPER',
  'TOKEN_ENC_KEY',
  'TURNSTILE_SECRET',
  'INGEST_SECRET',
  'CLOUDFLARE_API_TOKEN',
  'WEBHOOK_TAMU',
  'WEBHOOK_STAFFALERT',
  'WEBHOOK_STAFF',
  'WEBHOOK_BUGS',
];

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

const HIGH_ENTROPY_ASSIGNMENT_RE =
  /\b(?:DISCORD_BOT_TOKEN|DISCORD_CLIENT_SECRET|SESSION_PEPPER|TOKEN_ENC_KEY|TURNSTILE_SECRET|INGEST_SECRET|CLOUDFLARE_API_TOKEN|API_SECRET|PRIVATE_KEY)\s*[:=]\s*["']([A-Za-z0-9+/_=-]{32,})["']/g;
const SYNTHETIC_MARKER_RE = /(?:synthetic|redacted|example|placeholder|test_only|dummy)/i;
const ENTROPY_THRESHOLD = 4.2;

/**
 * Computes Shannon entropy in bits per character.
 * @param {string} value
 * @returns {number}
 */
export function shannonEntropy(value) {
  if (value.length === 0) {
    return 0;
  }
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Scans a text blob for known secret patterns and high-entropy secret assignments.
 * @param {string} content
 * @param {string} label
 * @returns {string[]}
 */
export function scanTextForSecrets(content, label) {
  /** @type {string[]} */
  const findings = [];
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.regex.test(content)) {
      findings.push(`${label}: matched ${pattern.name}`);
    }
  }
  for (const match of content.matchAll(HIGH_ENTROPY_ASSIGNMENT_RE)) {
    const candidate = match[1] ?? '';
    if (!SYNTHETIC_MARKER_RE.test(candidate) && shannonEntropy(candidate) >= ENTROPY_THRESHOLD) {
      findings.push(`${label}: matched High-entropy secret assignment`);
      break;
    }
  }
  return findings;
}

/**
 * Scans unified git diff text (added lines only) for leaked secrets.
 * @param {string} diffText
 * @param {string} sourceLabel
 * @returns {string[]}
 */
export function scanGitDiffText(diffText, sourceLabel) {
  /** @type {string[]} */
  const findings = [];
  let currentFile = sourceLabel;
  /** @type {string[]} */
  const addedBuffer = [];

  const flushBuffer = () => {
    if (addedBuffer.length === 0) {
      return;
    }
    findings.push(...scanTextForSecrets(addedBuffer.join('\n'), currentFile));
    addedBuffer.length = 0;
  };

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      flushBuffer();
      currentFile = line.slice('+++ b/'.length);
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      addedBuffer.push(line.slice(1));
    }
  }
  flushBuffer();
  return findings;
}

/**
 * @param {string} targetPath
 * @param {string[]} out
 * @param {Set<string>} skipDirs
 */
function collectFiles(targetPath, out, skipDirs) {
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
    if (skipDirs.has(entry)) {
      continue;
    }
    collectFiles(join(targetPath, entry), out, skipDirs);
  }
}

/**
 * Scans built static output (`apps/web/dist`) for secrets and forbidden server secret names (R19).
 * @param {string} distDir
 * @returns {{ filesChecked: number; findings: string[] }}
 */
export function scanBuiltDist(distDir) {
  if (!existsSync(distDir)) {
    return { filesChecked: 0, findings: [] };
  }
  /** @type {string[]} */
  const files = [];
  collectFiles(distDir, files, new Set(['node_modules', '.git']));

  /** @type {string[]} */
  const findings = [];
  let filesChecked = 0;

  for (const filePath of files) {
    const ext = extname(filePath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) {
      continue;
    }
    filesChecked += 1;
    const rel = `dist/${relative(distDir, filePath).replaceAll('\\', '/')}`;
    const content = readFileSync(filePath, 'utf8');
    findings.push(...scanTextForSecrets(content, rel));

    for (const secretName of FORBIDDEN_WEB_SECRET_NAMES) {
      if (content.includes(secretName)) {
        findings.push(`${rel}: forbidden server secret identifier "${secretName}" in built output`);
      }
    }
  }
  return { filesChecked, findings };
}

/**
 * Enforces AGENTS.md R19 / docs/SECURITY.md §3.2: apps/web holds zero secrets and declares
 * only PUBLIC_ client variables with access: 'public' in astro.config.mjs.
 * @param {string} webDir
 * @returns {{ filesChecked: number; findings: string[] }}
 */
export function scanWebPublicEnv(webDir) {
  /** @type {string[]} */
  const findings = [];
  let filesChecked = 0;

  const astroConfigPath = join(webDir, 'astro.config.mjs');
  if (existsSync(astroConfigPath)) {
    filesChecked += 1;
    const configText = readFileSync(astroConfigPath, 'utf8');
    if (/access\s*:\s*['"]secret['"]/.test(configText)) {
      findings.push(
        'apps/web/astro.config.mjs: secret env variables are forbidden in apps/web (R19)',
      );
    }
    const schemaMatch = /schema\s*:\s*\{([\s\S]*?)\}\s*,?\s*\}/m.exec(configText);
    if (schemaMatch) {
      const schemaBody = schemaMatch[1] ?? '';
      for (const keyMatch of schemaBody.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*:\s*envField\./gm)) {
        const varName = keyMatch[1] ?? '';
        if (!varName.startsWith('PUBLIC_')) {
          findings.push(
            `apps/web/astro.config.mjs: env schema variable "${varName}" must use PUBLIC_ prefix (R19)`,
          );
        }
      }
    }
  }

  const srcDir = join(webDir, 'src');
  if (existsSync(srcDir)) {
    /** @type {string[]} */
    const srcFiles = [];
    collectFiles(srcDir, srcFiles, SKIP_DIRS);
    for (const filePath of srcFiles) {
      const ext = extname(filePath).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext)) {
        continue;
      }
      filesChecked += 1;
      const rel = `apps/web/src/${relative(srcDir, filePath).replaceAll('\\', '/')}`;
      const content = readFileSync(filePath, 'utf8');
      if (/\bprocess\.env\b/.test(content)) {
        findings.push(`${rel}: process.env access is forbidden in apps/web/src (R19)`);
      }
      for (const secretName of FORBIDDEN_WEB_SECRET_NAMES) {
        if (content.includes(secretName)) {
          findings.push(
            `${rel}: forbidden secret identifier "${secretName}" in apps/web/src (R19)`,
          );
        }
      }
    }
  }

  return { filesChecked, findings };
}

/**
 * Scans git history patches across all commits in a repository directory.
 * @param {string} repoDir
 * @returns {string[]}
 */
export function scanGitHistory(repoDir) {
  const patchOutput = execFileSync('git', ['log', '--all', '-p', '-U0', '--no-color'], {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  return scanGitDiffText(patchOutput, 'git-history');
}

/**
 * Scans repository workspace source files, apps/web public-only env policy, and built dist/.
 * @param {string} rootDir
 * @returns {{ filesChecked: number; findings: string[] }}
 */
export function scanWorkspace(rootDir = ROOT) {
  /** @type {string[]} */
  const files = [];
  for (const rootEntry of SCAN_ROOTS) {
    collectFiles(join(rootDir, rootEntry), files, SKIP_DIRS);
  }

  /** @type {string[]} */
  const findings = [];
  for (const filePath of files) {
    const ext = extname(filePath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) {
      continue;
    }
    const rel = relative(rootDir, filePath).replaceAll('\\', '/');
    const content = readFileSync(filePath, 'utf8');
    findings.push(...scanTextForSecrets(content, rel));
  }

  const webEnvReport = scanWebPublicEnv(join(rootDir, 'apps/web'));
  const distReport = scanBuiltDist(join(rootDir, 'apps/web/dist'));
  findings.push(...webEnvReport.findings, ...distReport.findings);

  return {
    filesChecked: files.length + distReport.filesChecked,
    findings,
  };
}

function runCli() {
  const args = process.argv.slice(2);

  if (args.includes('--staged')) {
    const stagedDiff = execFileSync('git', ['diff', '--cached', '-U0', '--no-color'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });
    const findings = scanGitDiffText(stagedDiff, 'staged-diff');
    if (findings.length > 0) {
      console.error('Pre-commit secret scan failed:');
      for (const finding of findings) {
        console.error(`  - ${finding}`);
      }
      process.exit(1);
    }
    console.log('Pre-commit secret scan passed.');
    return;
  }

  const diffIdx = args.indexOf('--diff');
  if (diffIdx !== -1) {
    const range = args[diffIdx + 1];
    if (!range) {
      console.error('Usage: node scripts/secret-scan.mjs --diff <base>..<head>');
      process.exit(1);
    }
    const diffText = execFileSync('git', ['diff', range, '-U0', '--no-color'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });
    const findings = scanGitDiffText(diffText, `diff(${range})`);
    if (findings.length > 0) {
      console.error(`CI diff secret scan failed (${range}):`);
      for (const finding of findings) {
        console.error(`  - ${finding}`);
      }
      process.exit(1);
    }
    console.log(`CI diff secret scan passed (${range}).`);
    return;
  }

  if (args.includes('--history')) {
    const findings = scanGitHistory(ROOT);
    if (findings.length > 0) {
      console.error('Full git history secret scan failed:');
      for (const finding of findings) {
        console.error(`  - ${finding}`);
      }
      process.exit(1);
    }
    console.log('Full git history secret scan passed.');
    return;
  }

  if (args.includes('--dist')) {
    const distReport = scanBuiltDist(join(ROOT, 'apps/web/dist'));
    if (distReport.findings.length > 0) {
      console.error('Built dist secret scan failed:');
      for (const finding of distReport.findings) {
        console.error(`  - ${finding}`);
      }
      process.exit(1);
    }
    console.log(`Built dist secret scan passed (${distReport.filesChecked} file(s) checked).`);
    return;
  }

  const report = scanWorkspace(ROOT);
  if (report.findings.length > 0) {
    console.error('Secret scan failed:');
    for (const finding of report.findings) {
      console.error(`  - ${finding}`);
    }
    process.exit(1);
  }
  console.log(`Secret scan passed (${report.filesChecked} files checked).`);
}

const isDirectEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectEntry) {
  runCli();
}
