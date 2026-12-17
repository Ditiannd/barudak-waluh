import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const LEGAL_ROUTES = [
  { path: '/privacy', lang: 'id', expectedText: 'Kebijakan Privasi' },
  { path: '/en/privacy', lang: 'en', expectedText: 'Privacy Policy' },
  { path: '/terms', lang: 'id', expectedText: 'Ketentuan dan Aturan Komunitas' },
  { path: '/en/terms', lang: 'en', expectedText: 'Terms and Community Rules' },
  { path: '/cookies', lang: 'id', expectedText: '__Host-session' },
  { path: '/en/cookies', lang: 'en', expectedText: '__Host-guest' },
  { path: '/accessibility', lang: 'id', expectedText: 'WCAG 2.2' },
  { path: '/en/accessibility', lang: 'en', expectedText: 'WCAG 2.2' },
  { path: '/contact', lang: 'id', expectedText: '/.well-known/security.txt' },
  { path: '/en/contact', lang: 'en', expectedText: '/.well-known/security.txt' },
] as const;

const STATUS_ROUTES = [
  { path: '/403', lang: 'id', code: '403' },
  { path: '/404', lang: 'id', code: '404' },
  { path: '/500', lang: 'id', code: '500' },
  { path: '/maintenance', lang: 'id', code: '503' },
  { path: '/en/403', lang: 'en', code: '403' },
  { path: '/en/404', lang: 'en', code: '404' },
  { path: '/en/500', lang: 'en', code: '500' },
  { path: '/en/maintenance', lang: 'en', code: '503' },
] as const;

test.describe('Legal, trust, security.txt, and error pages (T-085 / PRODUCTION.md §6)', () => {
  test('serves /.well-known/security.txt, /robots.txt, and /sitemap.xml with legal pages', async ({
    request,
  }) => {
    const securityRes = await request.get('/.well-known/security.txt');
    expect(securityRes.status()).toBe(200);
    const securityBody = await securityRes.text();
    expect(securityBody).toContain('Contact:');
    expect(securityBody).toContain('Expires:');
    expect(securityBody).toContain('Preferred-Languages: id, en');
    expect(securityBody).toContain('Canonical:');

    const robotsRes = await request.get('/robots.txt');
    expect(robotsRes.status()).toBe(200);
    const robotsBody = await robotsRes.text();
    expect(robotsBody).toContain('Disallow: /api/');
    expect(robotsBody).toContain('Disallow: /maintenance');

    const sitemapRes = await request.get('/sitemap.xml');
    expect(sitemapRes.status()).toBe(200);
    const sitemapBody = await sitemapRes.text();
    expect(sitemapBody).toContain('/privacy');
    expect(sitemapBody).toContain('/en/privacy');
    expect(sitemapBody).toContain('/terms');
    expect(sitemapBody).not.toContain('/403');
    expect(sitemapBody).not.toContain('/maintenance');
  });

  test('renders all legal and trust pages in id and en with zero axe violations and no overflow', async ({
    page,
  }) => {
    await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'window.turnstile={render:function(){return "stub";},reset:function(){},remove:function(){}};',
      });
    });

    for (const item of LEGAL_ROUTES) {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 360, height: 780 },
      ]) {
        await page.setViewportSize(viewport);
        const res = await page.goto(item.path, { waitUntil: 'networkidle' });
        expect(res?.status(), `${item.path} HTTP status`).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', item.lang);
        await expect(page.locator('#main-content')).toContainText(item.expectedText);

        const hasOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(hasOverflow, `${item.path} overflows at ${viewport.width}px`).toBe(false);
      }

      const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      const blocking = axe.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(blocking, `${item.path} axe violations`).toEqual([]);
    }
  });

  test('renders 403, 404, 500, and maintenance pages in id and en with noindex and zero axe violations', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    for (const item of STATUS_ROUTES) {
      await page.goto(item.path, { waitUntil: 'networkidle' });
      await expect(page.locator('html')).toHaveAttribute('lang', item.lang);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        'content',
        'noindex, nofollow',
      );
      await expect(page.locator('.status-code')).toHaveText(item.code);

      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow, `${item.path} overflows at 360px`).toBe(false);

      const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      const blocking = axe.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(blocking, `${item.path} axe violations`).toEqual([]);
    }
  });
});
