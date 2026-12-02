import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const TOKENS_CSS_PATH = join(ROOT, 'apps/web/src/styles/tokens.css');
const FONTS_CSS_PATH = join(ROOT, 'apps/web/src/styles/fonts.css');
const BASE_CSS_PATH = join(ROOT, 'apps/web/src/styles/base.css');
const TOKENS_PAGE_PATH = join(ROOT, 'apps/web/src/pages/tokens.astro');

function parseHexColor(hex: string): [number, number, number] {
  const normalized = hex.replace('#', '');
  const r = Number.parseInt(normalized.slice(0, 2), 16) / 255;
  const g = Number.parseInt(normalized.slice(2, 4), 16) / 255;
  const b = Number.parseInt(normalized.slice(4, 6), 16) / 255;
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex).map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVars(css: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const key = match[1];
    const value = match[2];
    if (key && value) {
      vars[key] = value.trim();
    }
  }
  return vars;
}

describe('Dark Red design tokens, fonts, base CSS, and contrast (T-004)', () => {
  it('defines all fixed Dark Red tokens without light theme overrides', () => {
    expect(existsSync(TOKENS_CSS_PATH)).toBe(true);
    const css = readFileSync(TOKENS_CSS_PATH, 'utf8');
    const vars = extractCssVars(css);

    const expected: Record<string, string> = {
      '--bg': '#1C0809',
      '--alt': '#240C0E',
      '--card': '#301216',
      '--tx': '#FFEFE8',
      '--mu': '#D2AEA8',
      '--ln': '#4A1D22',
      '--rd': '#C81E27',
      '--rt': '#FF5A61',
      '--dp': '#E03640',
      '--tn': '#4A1A20',
      '--tt': '#FFC2C6',
      '--bd': '#0E0304',
      '--b2': '#25090C',
      '--bt': '#FFEFE8',
      '--bm': '#D2AEA8',
      '--cb': '#3F1A1F',
      '--tr': '#5B2A30',
      '--gb': '#123D26',
      '--gt': '#9BE8B8',
    };

    for (const [token, hex] of Object.entries(expected)) {
      expect(vars[token]?.toUpperCase()).toBe(hex);
    }

    expect(css).toContain('color-scheme: dark');
    expect(css).not.toMatch(/prefers-color-scheme:\s*light/i);
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast across all Dark Red token pairs', () => {
    const css = readFileSync(TOKENS_CSS_PATH, 'utf8');
    const vars = extractCssVars(css);

    const pairs: Array<[string, string, number]> = [
      [vars['--tx'] ?? '', vars['--bg'] ?? '', 4.5],
      [vars['--tx'] ?? '', vars['--alt'] ?? '', 4.5],
      [vars['--tx'] ?? '', vars['--card'] ?? '', 4.5],
      [vars['--mu'] ?? '', vars['--bg'] ?? '', 4.5],
      [vars['--mu'] ?? '', vars['--card'] ?? '', 4.5],
      [vars['--rt'] ?? '', vars['--bg'] ?? '', 4.5],
      ['#FFFFFF', vars['--rd'] ?? '', 4.5],
      [vars['--tt'] ?? '', vars['--tn'] ?? '', 4.5],
      [vars['--bt'] ?? '', vars['--bd'] ?? '', 4.5],
      [vars['--bm'] ?? '', vars['--b2'] ?? '', 4.5],
      [vars['--gt'] ?? '', vars['--gb'] ?? '', 4.5],
    ];

    for (const [fg, bg, minRatio] of pairs) {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(minRatio);
    }
  });

  it('self-hosts all Bricolage Grotesque and DM Sans Latin WOFF2 files locally', () => {
    expect(existsSync(FONTS_CSS_PATH)).toBe(true);
    const css = readFileSync(FONTS_CSS_PATH, 'utf8');

    expect(css).not.toMatch(/https?:\/\//i);
    const urls = [...css.matchAll(/url\((['"]?)([^)'"]+)\1\)/g)].map((m) => m[2] ?? '');
    expect(urls.length).toBe(6);

    for (const url of urls) {
      expect(url.startsWith('/fonts/')).toBe(true);
      expect(url.endsWith('.woff2')).toBe(true);
      expect(existsSync(join(ROOT, 'apps/web/public', url))).toBe(true);
    }
  });

  it('provides accessible base CSS rules and a token showcase route without inline styles', () => {
    expect(existsSync(BASE_CSS_PATH)).toBe(true);
    expect(existsSync(TOKENS_PAGE_PATH)).toBe(true);

    const baseCss = readFileSync(BASE_CSS_PATH, 'utf8');
    expect(baseCss).toContain(':focus-visible');
    expect(baseCss).toContain('prefers-reduced-motion: reduce');
    expect(baseCss).toContain('min-height: 44px');

    const tokensAstro = readFileSync(TOKENS_PAGE_PATH, 'utf8');
    expect(tokensAstro).not.toMatch(/\sstyle=/i);
    expect(tokensAstro).not.toMatch(/<script/i);
  });
});
