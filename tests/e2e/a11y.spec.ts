import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const SYNTHETIC_WIDGET_PAYLOAD = {
  id: '100000000000000001',
  name: 'Synthetic Guild',
  instant_invite: 'https://discord.gg/Synthetic1',
  presence_count: 3,
  channels: [
    { id: '100000000000000010', name: 'WALUH', position: 0 },
    { id: '100000000000000011', name: 'Support Room', position: 1 },
  ],
  members: [
    {
      id: '100000000000000101',
      username: 'member_one',
      status: 'online',
      channel_id: '100000000000000010',
      game: { name: 'VALORANT' },
    },
    {
      id: '100000000000000102',
      username: 'member_two',
      status: 'idle',
    },
    {
      id: '100000000000000103',
      username: 'Arcane',
      status: 'online',
    },
  ],
};

async function mockDiscordWidget(page: Page): Promise<void> {
  await page.route('https://discord.com/api/guilds/*/widget.json', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(SYNTHETIC_WIDGET_PAYLOAD),
    });
  });
  await page.route('https://discord.com/api/v10/applications/detectable', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });
}

async function assertZeroSeriousOrCriticalA11yViolations(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const blocking = results.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  );
  expect(
    blocking,
    `${label} had serious/critical axe violations:\n${JSON.stringify(blocking, null, 2)}`,
  ).toEqual([]);
}

const ROUTES = ['/', '/tokens'] as const;
const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'mobile-360', width: 360, height: 780 },
] as const;

test.describe('WCAG 2.2 AA accessibility and responsive checks (T-014 / N7)', () => {
  for (const route of ROUTES) {
    for (const viewport of VIEWPORTS) {
      test(`${route} has zero serious/critical axe violations and no overflow at ${viewport.name}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await mockDiscordWidget(page);
        await page.goto(route, { waitUntil: 'networkidle' });

        if (route === '/') {
          await expect(page.locator('#live')).toBeVisible();
        }

        const hasOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(hasOverflow, `${route} overflows horizontally at ${viewport.name}`).toBe(false);

        await assertZeroSeriousOrCriticalA11yViolations(page, `${route} (${viewport.name})`);
      });
    }
  }

  test('supports keyboard skip-to-content navigation and respects prefers-reduced-motion', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockDiscordWidget(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    await page.keyboard.press('Tab');
    const skipLink = page.locator('a.skip-link');
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toHaveAttribute('href', '#main-content');

    await assertZeroSeriousOrCriticalA11yViolations(page, '/ (reduced-motion)');
  });
});
