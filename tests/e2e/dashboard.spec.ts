import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const SYNTHETIC_ME = {
  user: {
    id: '200000000000000901',
    username: 'nanda',
    displayName: 'Nanda Waluh',
    avatarUrl: null,
    role: 'member',
    roles: ['100000000000000101'],
    isMember: true,
    joinedAt: '2026-01-15T10:00:00.000Z',
    boostingSince: null,
  },
  csrfToken: 'synthetic_csrf_token_for_dashboard_e2e',
  sessionCreatedAt: '2026-12-04T03:00:00.000Z',
};

const SYNTHETIC_PROFILE = {
  accent: 'red',
  consents: {
    guest_chat_anon: false,
    peek_messages: true,
    song_and_game: false,
    booster_wall: false,
    live_badge: false,
  },
  updatedAt: '2026-12-04T03:00:00.000Z',
};

const SYNTHETIC_EVENTS = {
  events: [
    {
      id: '100000000000000501',
      name: 'Mabar Malam Minggu',
      description: 'Nongkrong bareng di voice.',
      scheduledStartTime: '2026-12-06T13:00:00.000Z',
      scheduledEndTime: null,
      status: 'scheduled',
      location: 'Voice WALUH',
      userCount: 5,
    },
  ],
  updatedAt: '2026-12-04T03:00:00.000Z',
  stale: false,
};

const SYNTHETIC_RSVPS = {
  rsvps: [
    {
      eventId: '100000000000000501',
      status: 'going',
      updatedAt: '2026-12-04T03:00:00.000Z',
    },
  ],
};

test.describe('Member Dashboard (TB-009 / BW-10)', () => {
  test('shows login CTA when unauthenticated and passes axe at 1440px and 360px', async ({
    page,
  }) => {
    await page.route('**/api/me', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Auth required' } }),
      });
    });

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 360, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto('/dashboard');
      const loginLink = page.getByRole('link', { name: 'Masuk dengan Discord' });
      await expect(loginLink).toBeVisible();
      await expect(loginLink).toHaveAttribute('href', '/auth/login?return_to=%2Fdashboard');

      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow).toBe(false);

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const serious = results.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(serious).toEqual([]);
    }
  });

  test('renders P1 sections, saves profile accent & privacy switches with CSRF, cancels RSVP, and passes axe', async ({
    page,
  }) => {
    let lastProfileCsrf = '';
    let lastConsentCsrf = '';
    let lastDeleteRsvpCsrf = '';

    await page.route('**/api/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_ME),
      });
    });
    await page.route('**/api/profile', async (route) => {
      if (route.request().method() === 'PUT') {
        lastProfileCsrf = route.request().headers()['x-csrf-token'] ?? '';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...SYNTHETIC_PROFILE, accent: 'amber' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_PROFILE),
      });
    });
    await page.route('**/api/consent', async (route) => {
      lastConsentCsrf = route.request().headers()['x-csrf-token'] ?? '';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    });
    await page.route('**/api/events/rsvps', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_RSVPS),
      });
    });
    await page.route('**/api/events', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_EVENTS),
      });
    });
    await page.route('**/api/my/reports', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [
            {
              id: 7,
              kind: 'report',
              status: 'working',
              publicNote: 'Sedang ditinjau oleh tim staff.',
              createdAt: '2026-12-04T02:00:00.000Z',
              updatedAt: '2026-12-04T03:00:00.000Z',
            },
          ],
        }),
      });
    });
    await page.route('**/api/events/*/rsvp', async (route) => {
      lastDeleteRsvpCsrf = route.request().headers()['x-csrf-token'] ?? '';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          eventId: '100000000000000501',
          joined: false,
          rsvpCount: 0,
          updatedAt: '2026-12-04T03:05:00.000Z',
        }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard');

    await expect(page.getByRole('heading', { name: 'Nanda Waluh' })).toBeVisible();
    await expect(page.getByText('Customer')).toBeVisible();
    await expect(page.getByText('Mabar Malam Minggu')).toBeVisible();

    // Update profile colour -> sends CSRF header and flashes Tersimpan
    await page.getByRole('button', { name: 'Kuning' }).click();
    expect(lastProfileCsrf).toBe(SYNTHETIC_ME.csrfToken);
    await expect(page.getByText('Tersimpan', { exact: true })).toBeVisible();

    // Toggle first privacy switch -> sends CSRF header and flips aria-checked
    const firstSwitch = page.getByRole('switch').first();
    await expect(firstSwitch).toHaveAttribute('aria-checked', 'false');
    await firstSwitch.click();
    expect(lastConsentCsrf).toBe(SYNTHETIC_ME.csrfToken);
    await expect(firstSwitch).toHaveAttribute('aria-checked', 'true');

    // Cancel RSVP -> sends CSRF header and shows empty state
    await page.getByRole('button', { name: 'Batal ikut' }).click();
    expect(lastDeleteRsvpCsrf).toBe(SYNTHETIC_ME.csrfToken);
    await expect(page.getByText('Kamu belum mendaftar ke event mana pun.')).toBeVisible();

    // Shareable member card (TB-029 / BW-29): 1080x1350 canvas + client-side PNG download
    const cardCanvas = page.locator('canvas.dash-card-canvas');
    await expect(cardCanvas).toBeVisible();
    await expect(cardCanvas).toHaveAttribute('width', '1080');
    await expect(cardCanvas).toHaveAttribute('height', '1350');
    await page.getByLabel('Game favorit (opsional)').fill('VALORANT');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Unduh PNG' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('barudak-waluh-nanda-waluh.png');
    await expect(page.getByText('Kartu PNG berhasil diunduh.')).toBeVisible();

    // Member report status (TB-022 / BW-34) renders status badge & public staff note
    await expect(page.getByText('Dikerjakan')).toBeVisible();
    await expect(page.getByText('Sedang ditinjau oleh tim staff.')).toBeVisible();

    // Reworked sidebar + 2-column card grid at 1440px (Profil | Privasi side-by-side)
    await expect(page.locator('.dash-sidebar')).toBeVisible();
    const profilBox = await page.locator('#profil').boundingBox();
    const privasiBox = await page.locator('#privasi').boundingBox();
    expect(profilBox).not.toBeNull();
    expect(privasiBox).not.toBeNull();
    expect((privasiBox?.x ?? 0) > (profilBox?.x ?? 0)).toBe(true);
    await expect(page.locator('#aktivitas-saya')).toBeVisible();

    // Axe WCAG 2.2 AA check at 1440px and 360px
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 360, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow).toBe(false);

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const serious = results.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(serious).toEqual([]);
    }
  });

  test('renders English /en/dashboard cleanly', async ({ page }) => {
    await page.route('**/api/me', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Auth required' } }),
      });
    });
    await page.goto('/en/dashboard');
    await expect(page.getByRole('heading', { name: 'Hello, member' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Log in with Discord' })).toBeVisible();
  });

  test('renders Staff Dashboard panel for staff role, handles queue & guest chat controls, and passes axe (TB-010)', async ({
    page,
  }) => {
    const staffMe = {
      ...SYNTHETIC_ME,
      user: { ...SYNTHETIC_ME.user, displayName: 'Staff Waluh', role: 'staff' },
    };
    await page.route('**/api/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(staffMe),
      });
    });
    await page.route('**/api/profile', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_PROFILE),
      });
    });
    await page.route('**/api/events/rsvps', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ rsvps: [] }),
      });
    });
    await page.route('**/api/events', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_EVENTS),
      });
    });
    await page.route('**/api/my/reports', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [] }),
      });
    });
    await page.route('**/api/staff/queue', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [
            {
              id: 1,
              kind: 'report',
              reporterId: '200000000000000901',
              targetId: null,
              status: 'new',
              assigneeId: null,
              body: 'Ada akun spam di ruang tamu.',
              publicNote: null,
              createdAt: '2026-12-04T02:00:00.000Z',
              updatedAt: '2026-12-04T02:00:00.000Z',
            },
          ],
        }),
      });
    });
    await page.route('**/api/staff/queue/1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    });
    await page.route('**/api/staff/guest-chat', async (route) => {
      if (route.request().method() === 'PUT') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, closed: true, updatedAt: '2026-12-04T03:00:00.000Z' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ closed: false, messages: [] }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Dashboard Staff' })).toBeVisible();
    await page.getByRole('button', { name: 'Tandai dikerjakan' }).click();
    await expect(page.getByText('Dikerjakan')).toBeVisible();
    await page.getByRole('button', { name: 'Tutup chat tamu' }).click();
    await expect(page.getByText('Chat tamu ditutup')).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(
      results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });

  test('renders Owner Website Text Editor with live preview, saves override with CSRF, and passes axe at 1440px and 360px (TB-012 / BW-14)', async ({
    page,
  }) => {
    const ownerMe = {
      ...SYNTHETIC_ME,
      user: { ...SYNTHETIC_ME.user, displayName: 'Owner Waluh', role: 'owner' },
    };
    let savedValue = '';
    let lastCsrf = '';

    await page.route('**/api/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(ownerMe),
      });
    });
    await page.route('**/api/profile', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_PROFILE),
      });
    });
    await page.route('**/api/events/rsvps', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ rsvps: [] }),
      });
    });
    await page.route('**/api/events', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SYNTHETIC_EVENTS),
      });
    });
    await page.route('**/api/my/reports', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [] }),
      });
    });
    await page.route('**/api/staff/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('/queue')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
        return;
      }
      if (url.endsWith('/guest-chat')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '{"closed":false,"messages":[]}',
        });
        return;
      }
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/owner/health', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          d1: 'ok',
          discordBotConfigured: true,
          staffAlertWebhookConfigured: true,
          flags: {
            guest_chat_closed: false,
            read_only_mode: false,
            welcome_auto_role: false,
            raid_lockdown_verify: false,
          },
          quota: {
            workerRequestsLimit: 100000,
            warningRatio: 0.7,
            activeSessions: 2,
            securityEvents24h: 0,
            auditLogs24h: 1,
          },
          checkedAt: '2026-12-05T09:00:00.000Z',
        }),
      });
    });
    await page.route('**/api/owner/bots', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ bots: [] }),
      });
    });
    await page.route('**/api/owner/links', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ totals: [] }),
      });
    });
    await page.route('**/api/owner/content', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          entries: savedValue
            ? [
                {
                  key: 'hero.pitch',
                  locale: 'id',
                  value: savedValue,
                  updatedBy: '200000000000000901',
                  updatedAt: '2026-12-05T09:05:00.000Z',
                },
              ]
            : [],
          history: savedValue
            ? [
                {
                  id: 1,
                  key: 'hero.pitch',
                  locale: 'id',
                  value: savedValue,
                  previousValue: null,
                  updatedBy: '200000000000000901',
                  updatedAt: '2026-12-05T09:05:00.000Z',
                },
              ]
            : [],
        }),
      });
    });
    await page.route('**/api/owner/content/*', async (route) => {
      lastCsrf = route.request().headers()['x-csrf-token'] ?? '';
      const payload = JSON.parse(route.request().postData() ?? '{}') as {
        locale: string;
        value: string;
      };
      savedValue = payload.value.trim();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          key: 'hero.pitch',
          locale: payload.locale,
          value: savedValue,
          reset: savedValue.length === 0,
          updatedAt: '2026-12-05T09:05:00.000Z',
        }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard');

    await expect(page.getByRole('heading', { name: 'Teks website' })).toBeVisible();
    const textarea = page.locator('#owner-content-value');
    await textarea.fill('Mabar santai dan dengerin musik tiap malam.');
    await expect(page.locator('.dash-live-view-box')).toContainText(
      'Mabar santai dan dengerin musik tiap malam.',
    );

    await page.getByRole('button', { name: 'Simpan teks' }).click();
    expect(lastCsrf).toBe(SYNTHETIC_ME.csrfToken);
    await expect(page.getByText('Teks website tersimpan.')).toBeVisible();
    await expect(page.getByText('hero.pitch (id)')).toBeVisible();

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 360, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow).toBe(false);

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
      ).toEqual([]);
    }
  });
});
