import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  scanBuiltDist,
  scanGitDiffText,
  scanGitHistory,
  scanTextForSecrets,
  scanWebPublicEnv,
} from '../../scripts/secret-scan.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

/** Dynamically constructs synthetic secret-shaped fixtures so the test file itself stays scan-clean. */
function makePlantedFixtures() {
  const webhook = [
    'https://discord.com',
    'api/webhooks/100000000000000001',
    'AaBbCcDdEeFfGgHh1234',
  ].join('/');
  const botToken = ['M' + 'A'.repeat(23), 'B'.repeat(6), 'C'.repeat(27)].join('.');
  const privateKey = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
  const highEntropyKey = [
    'SESSION_PEPPER',
    '="',
    '9fK2mQp8xR4vL7nB1cW5zT0yH6jD3sG8qE2uN4wA9pX1kV7m',
    '"',
  ].join('');
  return { webhook, botToken, privateKey, highEntropyKey };
}

describe('4-point secret scanning hygiene (T-081 / SECURITY.md §3.2)', () => {
  it('1 & 2: catches planted fake secrets in staged pre-commit and CI git diffs', () => {
    const { webhook, botToken, privateKey, highEntropyKey } = makePlantedFixtures();

    const stagedDiff = [
      '+++ b/apps/api/src/leaked.ts',
      `+const url = "${webhook}";`,
      `+const tok = "${botToken}";`,
      `+const pem = "${privateKey}";`,
      `+const ${highEntropyKey};`,
    ].join('\n');

    const findings = scanGitDiffText(stagedDiff, 'staged-diff');
    expect(findings.some((f) => f.includes('Discord webhook URL'))).toBe(true);
    expect(findings.some((f) => f.includes('Discord bot token shape'))).toBe(true);
    expect(findings.some((f) => f.includes('Private key block'))).toBe(true);
    expect(findings.some((f) => f.includes('High-entropy secret assignment'))).toBe(true);

    // Context or removed lines (not starting with '+') do not trigger false positives
    const cleanDiff = ['+++ b/apps/api/src/clean.ts', '+export const ok = true;'].join('\n');
    expect(scanGitDiffText(cleanDiff, 'ci-diff')).toEqual([]);
  });

  it('3: catches a planted secret in git history even after a later commit deletes it', () => {
    const repo = mkdtempSync(join(tmpdir(), 'bw-history-scan-'));
    tempDirs.push(repo);
    const { webhook } = makePlantedFixtures();

    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        stdio: 'pipe',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      });

    git(['init']);
    writeFileSync(join(repo, 'leak.txt'), `hook=${webhook}\n`);
    git(['add', 'leak.txt']);
    git(['commit', '-m', 'accidentally commit secret']);

    // Delete secret in a subsequent commit (history must still catch it!)
    writeFileSync(join(repo, 'leak.txt'), 'cleaned\n');
    git(['add', 'leak.txt']);
    git(['commit', '-m', 'remove secret']);

    const historyFindings = scanGitHistory(repo);
    expect(historyFindings.length).toBeGreaterThan(0);
    expect(historyFindings.some((f) => f.includes('Discord webhook URL'))).toBe(true);
  });

  it('4: catches planted secrets and forbidden server secret names in built dist/ output', () => {
    const distDir = mkdtempSync(join(tmpdir(), 'bw-dist-scan-'));
    tempDirs.push(distDir);
    const { botToken } = makePlantedFixtures();

    writeFileSync(join(distDir, 'index.html'), `<html><body>${botToken}</body></html>`);
    writeFileSync(join(distDir, 'bundle.js'), 'const x = "DISCORD_BOT_TOKEN";');

    const badDist = scanBuiltDist(distDir);
    expect(badDist.findings.some((f) => f.includes('Discord bot token shape'))).toBe(true);
    expect(badDist.findings.some((f) => f.includes('DISCORD_BOT_TOKEN'))).toBe(true);

    // Real workspace apps/web public-only env policy passes cleanly
    const realWebEnv = scanWebPublicEnv(join(process.cwd(), 'apps/web'));
    expect(realWebEnv.findings).toEqual([]);
  });

  it('blocks secret client env vars in apps/web astro.config.mjs and process.env in apps/web/src', () => {
    const fakeWeb = mkdtempSync(join(tmpdir(), 'bw-web-env-'));
    tempDirs.push(fakeWeb);
    mkdirSync(join(fakeWeb, 'src'), { recursive: true });

    writeFileSync(
      join(fakeWeb, 'astro.config.mjs'),
      [
        'export default defineConfig({ env: { schema: {',
        "  DISCORD_BOT_TOKEN: envField.string({ context: 'server', access: 'secret' }),",
        '} } });',
      ].join('\n'),
    );
    writeFileSync(join(fakeWeb, 'src', 'bad.ts'), 'export const k = process.env.SESSION_PEPPER;');

    const report = scanWebPublicEnv(fakeWeb);
    expect(report.findings.some((f) => f.includes('secret env variables are forbidden'))).toBe(
      true,
    );
    expect(report.findings.some((f) => f.includes('must use PUBLIC_ prefix'))).toBe(true);
    expect(report.findings.some((f) => f.includes('process.env access is forbidden'))).toBe(true);
    expect(report.findings.some((f) => f.includes('SESSION_PEPPER'))).toBe(true);
  });

  it('ships .gitleaks.toml, .githooks/pre-commit, hardened .gitignore, clean .dev.vars.example, and pinned weekly workflow', () => {
    const root = process.cwd();
    expect(existsSync(join(root, '.gitleaks.toml'))).toBe(true);
    expect(existsSync(join(root, '.githooks/pre-commit'))).toBe(true);

    const gitignore = readFileSync(join(root, '.gitignore'), 'utf8');
    expect(gitignore).toContain('.dev.vars');
    expect(gitignore).toContain('*.pem');
    expect(gitignore).toContain('*.key');

    const devVarsExample = readFileSync(join(root, '.dev.vars.example'), 'utf8');
    expect(scanTextForSecrets(devVarsExample, '.dev.vars.example')).toEqual([]);

    const weeklyYml = readFileSync(join(root, '.github/workflows/secret-scan-weekly.yml'), 'utf8');
    expect(weeklyYml).toContain('cron:');
    expect(weeklyYml).toMatch(/^permissions:\s*\n\s+contents:\s*read\b/m);
    expect(weeklyYml).toContain('fetch-depth: 0');
    expect(weeklyYml).toContain('secret-scan.mjs --history');
    const usesRefs = [...weeklyYml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    expect(usesRefs.length).toBeGreaterThanOrEqual(2);
    for (const ref of usesRefs) {
      expect(ref).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
  });
});
