import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const TURNSTILE_STUB_JS = `
window.__turnstileCalls = [];
window.__turnstileResets = 0;
window.turnstile = {
  render: function (_container, options) {
    window.__turnstileCalls.push({
      theme: options.theme,
      size: options.size,
      appearance: options.appearance,
      language: options.language,
      hasSitekey: Boolean(options.sitekey),
    });
    setTimeout(function () {
      options.callback('synthetic-turnstile-token');
    }, 0);
    return 'widget-1';
  },
  reset: function () {
    window.__turnstileResets += 1;
  },
  remove: function () {},
};
`;

async function stubTurnstile(page: Page): Promise<void> {
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: TURNSTILE_STUB_JS,
    });
  });
}

test.describe('Contact form island (T-010 / F1)', () => {
  for (const localeCase of [
    {
      path: '/contact',
      lang: 'id',
      readyText: 'Verifikasi anti-bot siap',
      submitLabel: 'Kirim pesan',
      successHeading: 'Pesan terkirim',
      sendAnotherLabel: 'Kirim pesan lain',
      rateLimitText: 'Terlalu banyak pengiriman dalam waktu singkat.',
      unavailableText: 'Layanan formulir sedang tidak tersedia atau dalam mode baca-saja.',
    },
    {
      path: '/en/contact',
      lang: 'en',
      readyText: 'Anti-bot check ready',
      submitLabel: 'Send message',
      successHeading: 'Message sent',
      sendAnotherLabel: 'Send another message',
      rateLimitText: 'Too many submissions in a short time.',
      unavailableText: 'The form service is temporarily unavailable or in read-only mode.',
    },
  ] as const) {
    test(`renders ${localeCase.path} with zero overflow, zero axe violations, and handles 202 success`, async ({
      page,
    }) => {
      await stubTurnstile(page);

      let capturedBody: Record<string, unknown> | null = null;
      await page.route('**/api/forms/contact', async (route) => {
        capturedBody = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 202,
          contentType: 'application/json',
          body: JSON.stringify({ accepted: true, delivered: true, queued: false }),
        });
      });

      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 360, height: 780 },
      ]) {
        await page.setViewportSize(viewport);
        const res = await page.goto(localeCase.path, { waitUntil: 'networkidle' });
        expect(res?.status()).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', localeCase.lang);
        await expect(page.getByText(localeCase.readyText)).toBeVisible();

        const hasOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(hasOverflow, `${localeCase.path} overflows at ${viewport.width}px`).toBe(false);

        const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
        const blocking = axe.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(blocking, `${localeCase.path} axe violations at ${viewport.width}px`).toEqual([]);
      }

      const turnstileCalls = await page.evaluate(
        () =>
          (
            window as unknown as {
              __turnstileCalls?: Array<Record<string, unknown>>;
            }
          ).__turnstileCalls ?? [],
      );
      expect(turnstileCalls.length).toBeGreaterThan(0);
      expect(turnstileCalls[0]).toEqual({
        theme: 'dark',
        size: 'flexible',
        appearance: 'interaction-only',
        language: localeCase.lang,
        hasSitekey: true,
      });

      await page.locator('#contact-name').fill('Raka');
      await page.locator('#contact-discord').fill('raka_bw');
      await page.locator('#contact-subject').fill('Pertanyaan event mingguan');
      await page
        .locator('#contact-message')
        .fill('Halo staff, mau tanya jadwal event mabar minggu ini jam berapa?');

      await page.getByRole('button', { name: localeCase.submitLabel }).click();

      await expect(page.getByText(localeCase.successHeading)).toBeVisible();
      expect(capturedBody).toEqual({
        name: 'Raka',
        discordHandle: 'raka_bw',
        subject: 'Pertanyaan event mingguan',
        message: 'Halo staff, mau tanya jadwal event mabar minggu ini jam berapa?',
        turnstileToken: 'synthetic-turnstile-token',
      });

      await page.getByRole('button', { name: localeCase.sendAnotherLabel }).click();
      await expect(page.locator('#contact-name')).toBeVisible();
    });

    test(`handles 429 rate-limited and 503 unavailable states on ${localeCase.path}`, async ({
      page,
    }) => {
      await stubTurnstile(page);

      let nextStatus = 429;
      await page.route('**/api/forms/contact', async (route) => {
        await route.fulfill({
          status: nextStatus,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: nextStatus === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE',
              message: nextStatus === 429 ? 'Too many submissions' : 'Read-only mode',
            },
          }),
        });
      });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(localeCase.path, { waitUntil: 'networkidle' });
      await expect(page.getByText(localeCase.readyText)).toBeVisible();

      await page.locator('#contact-name').fill('Bima');
      await page.locator('#contact-subject').fill('Bantuan akses');
      await page
        .locator('#contact-message')
        .fill('Saya mengalami kendala saat membuka halaman dashboard member.');

      await page.getByRole('button', { name: localeCase.submitLabel }).click();
      await expect(page.getByRole('alert')).toContainText(localeCase.rateLimitText);

      const resetsAfter429 = await page.evaluate(
        () => (window as unknown as { __turnstileResets?: number }).__turnstileResets ?? 0,
      );
      expect(resetsAfter429).toBeGreaterThanOrEqual(1);

      // Re-arm synthetic token via a fresh load for 503 check
      nextStatus = 503;
      await page.goto(localeCase.path, { waitUntil: 'networkidle' });
      await expect(page.getByText(localeCase.readyText)).toBeVisible();

      await page.locator('#contact-name').fill('Bima');
      await page.locator('#contact-subject').fill('Bantuan akses');
      await page
        .locator('#contact-message')
        .fill('Saya mengalami kendala saat membuka halaman dashboard member.');

      await page.getByRole('button', { name: localeCase.submitLabel }).click();
      await expect(page.getByRole('alert')).toContainText(localeCase.unavailableText);
    });
  }
});
