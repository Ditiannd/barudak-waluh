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

  it('configures Lighthouse CI and OWASP ZAP baseline gates with pinned SHAs and strict rules', () => {
    const yml = readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    expect(yml).toMatch(/preview_url:\s*\$\{\{\s*steps\.deploy\.outputs\.deployment-url\s*\}\}/);
    expect(yml).toMatch(/uses:\s*treosh\/lighthouse-ci-action@[0-9a-f]{40}\b/);
    expect(yml).toContain('configPath: ./lighthouserc.json');
    expect(yml).toMatch(/uses:\s*zaproxy\/action-baseline@[0-9a-f]{40}\b/);
    expect(yml).toContain("rules_file_name: '.zap/rules.tsv'");
    expect(yml).toContain('fail_action: true');
    expect(yml).toContain('allow_issue_writing: false');
    expect(yml).toContain('http://127.0.0.1:4321');
    expect(yml).toContain('needs.preview.outputs.preview_url');

    const lhciRaw = readFileSync(join(process.cwd(), 'lighthouserc.json'), 'utf8');
    const lhci = JSON.parse(lhciRaw) as {
      ci: {
        collect: {
          startServerCommand: string;
          url: string[];
          numberOfRuns: number;
        };
        assert: {
          assertionMatrix: Array<{
            matchingUrlPattern: string;
            assertions: Record<string, [string, { minScore?: number; maxNumericValue?: number }]>;
          }>;
        };
      };
    };

    expect(lhci.ci.collect.startServerCommand).toContain('scripts/serve-dist.mjs');
    expect(lhci.ci.collect.numberOfRuns).toBeGreaterThanOrEqual(1);
    const auditedPaths = lhci.ci.collect.url.map((u) => new URL(u).pathname);
    expect(auditedPaths).toEqual(expect.arrayContaining(['/', '/en', '/privacy', '/contact']));

    const matrix = lhci.ci.assert.assertionMatrix;
    expect(matrix).toHaveLength(2);
    const homeMatrix = matrix.find((entry) =>
      new RegExp(entry.matchingUrlPattern).test('http://127.0.0.1:4321/'),
    );
    const contentMatrix = matrix.find((entry) =>
      new RegExp(entry.matchingUrlPattern).test('http://127.0.0.1:4321/privacy'),
    );
    expect(homeMatrix).toBeDefined();
    expect(contentMatrix).toBeDefined();
    if (!homeMatrix || !contentMatrix) {
      throw new Error('Expected home and content assertionMatrix entries');
    }

    expect(new RegExp(homeMatrix.matchingUrlPattern).test('http://127.0.0.1:4321/en')).toBe(true);
    expect(new RegExp(contentMatrix.matchingUrlPattern).test('http://127.0.0.1:4321/contact')).toBe(
      true,
    );

    expect(homeMatrix.assertions['categories:performance']?.[0]).toBe('error');
    expect(homeMatrix.assertions['categories:performance']?.[1].minScore).toBeGreaterThanOrEqual(
      0.8,
    );
    expect(homeMatrix.assertions['categories:accessibility']?.[1].minScore).toBeGreaterThanOrEqual(
      0.95,
    );
    expect(homeMatrix.assertions['categories:best-practices']?.[1].minScore).toBeGreaterThanOrEqual(
      0.9,
    );
    expect(homeMatrix.assertions['categories:seo']?.[1].minScore).toBeGreaterThanOrEqual(0.95);

    expect(contentMatrix.assertions['categories:performance']?.[0]).toBe('error');
    expect(contentMatrix.assertions['categories:performance']?.[1].minScore).toBeGreaterThanOrEqual(
      0.9,
    );
    expect(
      contentMatrix.assertions['categories:accessibility']?.[1].minScore,
    ).toBeGreaterThanOrEqual(0.95);
    expect(
      contentMatrix.assertions['categories:best-practices']?.[1].minScore,
    ).toBeGreaterThanOrEqual(0.9);
    expect(contentMatrix.assertions['categories:seo']?.[1].minScore).toBeGreaterThanOrEqual(0.95);

    const zapRulesRaw = readFileSync(join(process.cwd(), '.zap/rules.tsv'), 'utf8');
    const ruleLines = zapRulesRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    const ruleMap = new Map<string, string>();
    for (const line of ruleLines) {
      const parts = line.split('\t');
      expect(parts.length, `Invalid ZAP rule line: ${line}`).toBeGreaterThanOrEqual(2);
      const id = parts[0] ?? '';
      const action = parts[1] ?? '';
      expect(id).toMatch(/^\d+$/);
      expect(['FAIL', 'WARN', 'IGNORE']).toContain(action);
      // Never silently ignore any security rule (AGENTS.md R12)
      expect(action, `ZAP rule ${id} must not use IGNORE`).not.toBe('IGNORE');
      ruleMap.set(id, action);
    }

    for (const enforcedRuleId of [
      '10010',
      '10011',
      '10017',
      '10020',
      '10021',
      '10023',
      '10036',
      '10037',
      '10038',
      '10040',
      '10054',
      '10055',
      '10063',
      '10098',
      '90022',
    ]) {
      expect(ruleMap.get(enforcedRuleId), `ZAP rule ${enforcedRuleId} must be FAIL`).toBe('FAIL');
    }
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
