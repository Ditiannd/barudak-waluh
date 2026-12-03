import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function mockPublicApis(page: Page): Promise<void> {
  await page.route('https://discord.com/api/guilds/*/widget.json', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: '100000000000000001',
        name: 'Synthetic Guild',
        instant_invite: 'https://discord.gg/Synthetic1',
        presence_count: 1,
        channels: [{ id: '100000000000000010', name: 'WALUH', position: 0 }],
        members: [{ id: '100000000000000101', username: 'member_one', status: 'online' }],
      }),
    });
  });
  await page.route('https://discord.com/api/v10/applications/detectable', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
}

test.describe('Home shell responsive layout, i18n, and reduced motion (TB-001 / BW-01)', () => {
  test('renders two-column hero, desktop nav, red marquee, and dark-band footer at 1440px', async ({
    page,
  }) => {
    const cspViolations: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
        cspViolations.push(msg.text());
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await mockPublicApis(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    await expect(page.locator('html')).toHaveAttribute('lang', 'id');
    await expect(page.locator('.site-nav-desktop')).toBeVisible();
    await expect(page.locator('.nav-mobile')).toBeHidden();
    await expect(page.locator('.hero-headline')).toContainText(
      'Tempat nongkrong online buat barudak.',
    );
    await expect(page.locator('.marquee-band')).toBeVisible();
    await expect(page.locator('.marquee-band')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.site-footer')).toBeVisible();

    const copyBox = await page.locator('.hero-copy').boundingBox();
    const visualBox = await page.locator('.hero-visual').boundingBox();
    expect(copyBox).not.toBeNull();
    expect(visualBox).not.toBeNull();
    expect((visualBox?.x ?? 0) > (copyBox?.x ?? 0)).toBe(true);

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);
    expect(cspViolations).toEqual([]);

    const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    const blocking = axe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking).toEqual([]);
  });

  test('stacks hero cleanly at 360px, opens mobile menu, and switches to /en without overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await mockPublicApis(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    await expect(page.locator('.site-nav-desktop')).toBeHidden();
    await expect(page.locator('.nav-mobile')).toBeVisible();

    const copyBox = await page.locator('.hero-copy').boundingBox();
    const visualBox = await page.locator('.hero-visual').boundingBox();
    expect(copyBox).not.toBeNull();
    expect(visualBox).not.toBeNull();
    expect((visualBox?.y ?? 0) >= (copyBox?.y ?? 0) + (copyBox?.height ?? 0) - 2).toBe(true);

    await page.locator('.nav-mobile-summary').click();
    await expect(page.locator('.nav-mobile-panel')).toBeVisible();

    const hasOverflowId = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflowId).toBe(false);

    await page.locator('.site-header .nav-locale-pill').click();
    await page.waitForURL('**/en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('.hero-headline')).toContainText('The online hangout for the crew.');

    const hasOverflowEn = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflowEn).toBe(false);

    const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    const blocking = axe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking).toEqual([]);
  });

  test('disables hero and marquee motion cleanly under prefers-reduced-motion: reduce', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockPublicApis(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    const marqueeAnim = await page
      .locator('.marquee-track')
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(marqueeAnim).toBe('none');

    const circleAnim = await page
      .locator('.hero-circle')
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(circleAnim).toBe('none');
  });

  test('filters the six Isi server cards by category chip with aria-pressed state (TB-002 / BW-02)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockPublicApis(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    const cards = page.locator('#isi .inside-card');
    await expect(cards).toHaveCount(6);

    const voiceChip = page.locator('#isi button.inside-chip', { hasText: 'Voice' });
    await voiceChip.click();
    await expect(voiceChip).toHaveAttribute('aria-pressed', 'true');
    await expect(cards).toHaveCount(2);

    const gameChip = page.locator('#isi button.inside-chip', { hasText: 'Game' });
    await gameChip.click();
    await expect(gameChip).toHaveAttribute('aria-pressed', 'true');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('#arcade');

    const allChip = page.locator('#isi button.inside-chip', { hasText: 'Semua' });
    await allChip.click();
    await expect(allChip).toHaveAttribute('aria-pressed', 'true');
    await expect(cards).toHaveCount(6);
  });
});
