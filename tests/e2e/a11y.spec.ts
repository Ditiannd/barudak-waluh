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

const ROUTES = ['/', '/en', '/tokens'] as const;
const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'mobile-360', width: 360, height: 780 },
] as const;

async function revealAllAndSettle(page: Page): Promise<void> {
  await expect(page.locator('body')).toHaveClass(/rvon/);
  const revealCount = await page.locator('[data-reveal]').count();
  for (let i = 0; i < revealCount; i += 1) {
    const target = page.locator('[data-reveal]').nth(i);
    await target.scrollIntoViewIfNeeded();
    await expect(target).toHaveClass(/is-revealed/);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => {
    const heroEls = Array.from(document.querySelectorAll('.hero-copy > *'));
    const reveals = Array.from(document.querySelectorAll('[data-reveal]'));
    return [...heroEls, ...reveals].every((el) => Number(getComputedStyle(el).opacity) === 1);
  });
}

test.describe('WCAG 2.2 AA accessibility and responsive checks (T-014 / TB-014 / N7)', () => {
  for (const route of ROUTES) {
    for (const viewport of VIEWPORTS) {
      test(`${route} has zero serious/critical axe violations, valid landmarks, and no overflow at ${viewport.name}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await mockDiscordWidget(page);
        await page.goto(route, { waitUntil: 'networkidle' });

        if (route === '/' || route === '/en') {
          await expect(page.locator('#live')).toBeVisible();
          await revealAllAndSettle(page);

          // Verify semantic landmark & heading hierarchy (single h1, main, header, footer).
          const structure = await page.evaluate(() => {
            const h1Count = document.querySelectorAll('h1').length;
            const mainCount = document.querySelectorAll('main').length;
            const headerCount = document.querySelectorAll('header').length;
            const footerCount = document.querySelectorAll('footer').length;
            return { h1Count, mainCount, headerCount, footerCount };
          });
          expect(structure).toEqual({ h1Count: 1, mainCount: 1, headerCount: 1, footerCount: 1 });

          // Verify mobile touch targets meet 44 px minimum height (docs/DESIGN.md §11.6).
          if (viewport.width === 360) {
            const undersized = await page.evaluate(() => {
              const selectors = [
                'a.btn',
                '.nav-locale-pill',
                '.nav-mobile-summary',
                '.inside-chip',
                '.live-tab',
                '.faq-trigger',
                '.join-copy-btn',
                '.join-cta-btn',
              ];
              const bad: Array<{ selector: string; text: string; height: number }> = [];
              for (const selector of selectors) {
                for (const el of document.querySelectorAll<HTMLElement>(selector)) {
                  const style = getComputedStyle(el);
                  if (style.display === 'none' || style.visibility === 'hidden') continue;
                  const rect = el.getBoundingClientRect();
                  if (rect.width === 0 && rect.height === 0) continue;
                  if (rect.height < 43.5) {
                    bad.push({
                      selector,
                      text: (el.textContent ?? '').trim().slice(0, 30),
                      height: Math.round(rect.height * 10) / 10,
                    });
                  }
                }
              }
              return bad;
            });
            expect(
              undersized,
              `${route} has mobile touch targets below 44px: ${JSON.stringify(undersized)}`,
            ).toEqual([]);
          }
        }

        const hasOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(hasOverflow, `${route} overflows horizontally at ${viewport.name}`).toBe(false);

        await assertZeroSeriousOrCriticalA11yViolations(page, `${route} (${viewport.name})`);
      });
    }
  }

  test('supports full keyboard navigation across skip link, chips, tabs, FAQ, and Join copy (TB-014)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => {} },
      });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockDiscordWidget(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    // 1. Skip-to-content link.
    await page.keyboard.press('Tab');
    const skipLink = page.locator('a.skip-link');
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toHaveAttribute('href', '#main-content');

    // 2. Keyboard activation on #isi category chip.
    const voiceChip = page.locator('#isi button.inside-chip', { hasText: 'Voice' });
    await voiceChip.focus();
    await page.keyboard.press('Enter');
    await expect(voiceChip).toHaveAttribute('aria-pressed', 'true');

    // 3. ArrowRight keyboard navigation on #live WAI-ARIA tabs.
    const voiceTab = page.locator('#live [role="tab"]').first();
    await voiceTab.focus();
    await page.keyboard.press('ArrowRight');
    const gameTab = page.locator('#live [role="tab"]').nth(1);
    await expect(gameTab).toBeFocused();
    await expect(gameTab).toHaveAttribute('aria-selected', 'true');

    // 4. Keyboard toggle on #faq accordion.
    const firstFaq = page.locator('#faq button.faq-trigger').first();
    await firstFaq.focus();
    await page.keyboard.press('Space');
    await expect(firstFaq).toHaveAttribute('aria-expanded', 'true');

    // 5. Keyboard activation on #join copy button.
    const copyBtn = page.locator('#join .join-copy-btn');
    await copyBtn.focus();
    await page.keyboard.press('Enter');
    await expect(copyBtn).toHaveText('Tersalin');

    await assertZeroSeriousOrCriticalA11yViolations(page, '/ (keyboard + reduced-motion)');
  });
});
