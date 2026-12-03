import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkBundleBudget, MAX_PAGE_JS_GZIP_BYTES } from '../../scripts/bundle-budget.mjs';
import { generateSbom } from '../../scripts/generate-sbom.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('CI workflow security and gates', () => {
  it('enforces pinned SHAs, read-only default permissions, and no pull_request_target', () => {
    const yml = readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    expect(yml).not.toContain('pull_request_target');
    expect(yml).toMatch(/^permissions:\s*\n\s+contents:\s*read\b/m);
    expect(yml).toContain('pnpm install --frozen-lockfile');
    expect(yml).toContain('pnpm verify');
    expect(yml).toContain('pnpm audit');
    expect(yml).toContain('github.event.pull_request.head.repo.fork == false');

    const usesMatches = [...yml.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    expect(usesMatches.length).toBeGreaterThanOrEqual(3);
    for (const ref of usesMatches) {
      expect(ref).toMatch(/^[^@]+@[0-9a-f]{40}$/);
    }
  });

  it('enforces pinned SHAs and read-only default permissions across all workflows, 14-day Dependabot cooldown, CODEOWNERS, and SBOM (T-083)', () => {
    const workflowsDir = join(process.cwd(), '.github/workflows');
    const workflowFiles = readdirSync(workflowsDir).filter((f) => f.endsWith('.yml'));
    expect(workflowFiles.length).toBeGreaterThanOrEqual(2);

    for (const file of workflowFiles) {
      const content = readFileSync(join(workflowsDir, file), 'utf8');
      expect(content, `${file} must not use pull_request_target`).not.toContain(
        'pull_request_target',
      );
      expect(content, `${file} must declare read-only default permissions`).toMatch(
        /^permissions:\s*\n\s+contents:\s*read\b/m,
      );
      const uses = [...content.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
      for (const ref of uses) {
        expect(ref, `${file} action must be pinned to 40-char SHA`).toMatch(/^[^@]+@[0-9a-f]{40}$/);
      }
    }

    const dependabot = readFileSync(join(process.cwd(), '.github/dependabot.yml'), 'utf8');
    expect(dependabot).toMatch(/package-ecosystem:\s*['"]npm['"]/);
    expect(dependabot).toMatch(/package-ecosystem:\s*['"]github-actions['"]/);
    expect(dependabot.match(/default-days:\s*14/g)?.length).toBeGreaterThanOrEqual(2);

    const codeowners = readFileSync(join(process.cwd(), '.github/CODEOWNERS'), 'utf8');
    for (const requiredPath of [
      '/apps/api/src/auth/',
      '/apps/api/src/interactions/',
      '/.github/',
      '/migrations/',
      '/docs/SECURITY.md',
    ]) {
      expect(codeowners).toContain(requiredPath);
    }

    const sbom = generateSbom(process.cwd());
    expect(sbom.bomFormat).toBe('CycloneDX');
    expect(sbom.specVersion).toBe('1.5');
    expect(sbom.components.length).toBeGreaterThan(20);
    expect(sbom.components.some((c) => c.name === 'zod' && c.purl.startsWith('pkg:npm/zod@'))).toBe(
      true,
    );
  });
});

describe('bundle budget check', () => {
  it('passes when page JS gzip size is within the 60 KB budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-budget-ok-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, '_astro'), { recursive: true });
    writeFileSync(join(dir, '_astro', 'app.js'), 'export const ok = 1;\n');
    writeFileSync(
      join(dir, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/_astro/app.js"></script></head><body></body></html>',
    );

    const result = checkBundleBudget(dir, MAX_PAGE_JS_GZIP_BYTES);
    expect(result.ok).toBe(true);
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]?.gzipBytes).toBeLessThanOrEqual(MAX_PAGE_JS_GZIP_BYTES);
  });

  it('fails when page JS gzip size exceeds the 60 KB budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-budget-over-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, '_astro'), { recursive: true });
    // Non-periodic pseudo-random payload so gzip size exceeds the 512 B limit in test
    let big = '';
    let seed = 123456789;
    for (let i = 0; i < 2000; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      big += String.fromCharCode(65 + (seed % 26));
    }
    writeFileSync(join(dir, '_astro', 'heavy.js'), `const x = ${JSON.stringify(big)};`);
    writeFileSync(
      join(dir, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/_astro/heavy.js"></script></head><body></body></html>',
    );

    const result = checkBundleBudget(dir, 512);
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
  });

  it('counts Astro island component-url, renderer-url, modulepreload, and dynamic imports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-budget-island-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, '_astro'), { recursive: true });

    let big = '';
    let seed = 987654321;
    for (let i = 0; i < 1600; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      big += String.fromCharCode(65 + (seed % 26));
    }

    writeFileSync(
      join(dir, '_astro', 'StatusPanel.js'),
      `import { x } from './chunk.js'; export const load = () => import('./lazy.js'); console.log(x);`,
    );
    writeFileSync(join(dir, '_astro', 'client.js'), 'export function hydrate() { return 1; }\n');
    writeFileSync(join(dir, '_astro', 'chunk.js'), `export const x = ${JSON.stringify(big)};`);
    writeFileSync(join(dir, '_astro', 'lazy.js'), 'export const lazy = true;\n');
    writeFileSync(join(dir, '_astro', 'preload.js'), 'export const p = 1;\n');
    writeFileSync(
      join(dir, 'index.html'),
      [
        '<!doctype html><html><head>',
        '<link rel="modulepreload" href="/_astro/preload.js">',
        '</head><body>',
        '<astro-island component-url="/_astro/StatusPanel.js" renderer-url="/_astro/client.js"></astro-island>',
        '</body></html>',
      ].join(''),
    );

    const result = checkBundleBudget(dir, 512);
    expect(result.ok).toBe(false);
    expect(result.pages[0]?.scripts).toBe(5);
    expect(result.violations).toHaveLength(1);
  });
});
