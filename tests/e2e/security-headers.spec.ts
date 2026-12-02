import { expect, test } from '@playwright/test';

const SYNTHETIC_WIDGET_PAYLOAD = {
  id: '100000000000000001',
  name: 'Synthetic Guild',
  instant_invite: 'https://discord.gg/Synthetic1',
  presence_count: 3,
  channels: [{ id: '100000000000000010', name: 'WALUH', position: 0 }],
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

test.describe('Strict CSP, Astro SHA-256 hydration, and security headers (T-080)', () => {
  test('hydrates StatusPanel on / with zero CSP violations and enforces all SECURITY.md §7 headers', async ({
    page,
  }) => {
    const cspViolations: string[] = [];
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        (window as unknown as { __cspViolations?: string[] }).__cspViolations ??= [];
        (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
          `${event.violatedDirective}:${event.blockedURI}`,
        );
      });
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
        cspViolations.push(msg.text());
      }
    });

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

    const response = await page.goto('/', { waitUntil: 'networkidle' });
    expect(response).not.toBeNull();
    if (!response) {
      throw new Error('Expected HTTP response for /');
    }
    const headers = response.headers();

    expect(headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['permissions-policy']).toContain('camera=()');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(headers['access-control-allow-origin']).toBeUndefined();

    const csp = headers['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('sha256-');
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');

    // Prove the Preact island actually hydrated under strict hash-based CSP (2 humans, Arcane hidden)
    await expect(page.getByText('2 orang online sekarang')).toBeVisible();

    const domViolations = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
    );
    expect([...cspViolations, ...domViolations]).toEqual([]);
  });

  test('serves /tokens with strict headers and X-Robots-Tag: noindex', async ({ page }) => {
    const response = await page.goto('/tokens', { waitUntil: 'networkidle' });
    expect(response).not.toBeNull();
    if (!response) {
      throw new Error('Expected HTTP response for /tokens');
    }
    const headers = response.headers();
    expect(headers['x-robots-tag']).toBe('noindex');
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(headers['access-control-allow-origin']).toBeUndefined();
  });
});
