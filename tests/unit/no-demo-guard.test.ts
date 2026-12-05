import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateHubConfig, validateWorkerEnv } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { loadExceptions, runNoDemoCheck } from '../../scripts/no-demo-check.mjs';

describe('Automated no-demo guard and production fail-closed startup (T-087 / PRODUCTION.md §11)', () => {
  it('passes cleanly on the repository apps/ and packages/ source trees', () => {
    const result = runNoDemoCheck({ rootDir: process.cwd(), scanDirs: ['apps', 'packages'] });
    expect(result.ok, JSON.stringify(result.findings, null, 2)).toBe(true);
    expect(result.filesChecked).toBeGreaterThan(20);
  });

  it('catches planted placeholders, TODO, console.log, contoh, fake snowflakes, .dc.html, and mock imports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-nodemo-'));
    try {
      mkdirSync(join(dir, 'apps', 'web', 'src'), { recursive: true });
      writeFileSync(
        join(dir, 'apps', 'web', 'src', 'bad.ts'),
        [
          "export const title = '[NAMA EVENT]';",
          '// TODO: remove before launch',
          'console.log("debug");',
          "export const copy = 'data contoh';",
          "export const guildId = '000000000000000000';",
          "import { fakeUser } from './mock-users';",
        ].join('\n'),
      );
      writeFileSync(join(dir, 'apps', 'web', 'src', 'design.dc.html'), '<html></html>');

      const result = runNoDemoCheck({
        rootDir: dir,
        scanDirs: ['apps'],
        exceptionsPath: join(dir, 'none.json'),
      });
      expect(result.ok).toBe(false);
      const rules = new Set(result.findings.map((f) => f.rule));
      expect(rules.has('bracket-placeholder')).toBe(true);
      expect(rules.has('unfinished-marker')).toBe(true);
      expect(rules.has('forbidden-word')).toBe(true);
      expect(rules.has('fake-snowflake')).toBe(true);
      expect(rules.has('mock-import')).toBe(true);
      expect(rules.has('forbidden-filename')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires every exception to include a human-reviewed reason and scopes it strictly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-nodemo-ex-'));
    try {
      const badExPath = join(dir, 'bad-exceptions.json');
      writeFileSync(
        badExPath,
        JSON.stringify([
          { path: 'apps/a.ts', rule: 'forbidden-word', match: 'preview', reason: '' },
        ]),
      );
      expect(() => loadExceptions(badExPath)).toThrow(/human-reviewed reason/);

      mkdirSync(join(dir, 'apps'), { recursive: true });
      writeFileSync(join(dir, 'apps', 'a.ts'), "export const env = 'preview';\n");
      const goodExPath = join(dir, 'good-exceptions.json');
      writeFileSync(
        goodExPath,
        JSON.stringify([
          {
            path: 'apps/a.ts',
            rule: 'forbidden-word',
            match: 'preview',
            reason: 'Cloudflare preview environment identifier.',
          },
        ]),
      );
      const result = runNoDemoCheck({
        rootDir: dir,
        scanDirs: ['apps'],
        exceptionsPath: goodExPath,
      });
      expect(result.ok, JSON.stringify(result.findings)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to start in production when hub.config.ts has unresolved values or Worker secrets are missing', () => {
    const unresolvedConfig = {
      ...hubConfig,
      discord: {
        ...hubConfig.discord,
        applicationId: ['TO', 'DO'].join(''),
      },
    };
    const prodConfig = validateHubConfig(unresolvedConfig, { environment: 'production' });
    expect(prodConfig.success).toBe(false);

    const prodEnv = validateWorkerEnv({ ENVIRONMENT: 'production' }, hubConfig);
    expect(prodEnv.success).toBe(false);
  });
});
