import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Waits for hero entrance and revealed scroll sections to reach opacity: 1 before axe contrast checks. */
async function waitForMotionSettled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const heroEls = Array.from(document.querySelectorAll('.hero-copy > *'));
    const revealedEls = Array.from(document.querySelectorAll('[data-reveal].is-revealed'));
    return [...heroEls, ...revealedEls].every((el) => Number(getComputedStyle(el).opacity) === 1);
  });
}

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
        channels: [
          { id: '100000000000000010', name: 'WALUH', position: 0 },
          { id: '100000000000000011', name: 'Join to Create', position: 1 },
        ],
        members: [
          {
            id: '100000000000000101',
            username: 'member_one',
            status: 'online',
            channel_id: '100000000000000010',
            game: { name: 'VALORANT' },
          },
        ],
      }),
    });
  });
  await page.route('https://discord.com/api/v10/applications/detectable', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.route('**/api/events', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        events: [
          {
            id: '100000000000000501',
            name: 'Mabar Malam Minggu',
            description: 'Nongkrong bareng di voice.',
            scheduledStartTime: '2026-12-06T13:00:00.000Z',
            scheduledEndTime: null,
            status: 'scheduled',
            location: 'Voice WALUH',
            userCount: 4,
          },
        ],
        updatedAt: '2026-12-03T04:00:00.000Z',
        stale: false,
      }),
    });
  });
  await page.route('**/api/feed/announcements', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        key: 'announcements',
        items: [
          {
            id: '100000000000000901',
            authorName: 'Pengelola',
            authorAvatarUrl: null,
            blocks: [
              {
                type: 'paragraph',
                inlines: [
                  { type: 'bold', text: 'Update malam minggu:' },
                  { type: 'text', text: ' Mabar santai mulai jam 20.00 WIB di ' },
                  { type: 'code', text: '#chat-su' },
                  { type: 'text', text: ' ' },
                  { type: 'link', label: 'Info lengkap', href: 'https://barudakwaluh.dpdns.org' },
                ],
              },
              {
                type: 'quote',
                inlines: [{ type: 'text', text: 'Jangan lupa cek jadwal event terbaru.' }],
              },
            ],
            createdAt: '2026-12-05T12:00:00.000Z',
            editedAt: null,
            attachments: [
              {
                id: '100000000000000902',
                url: 'https://cdn.discordapp.com/attachments/100000000000000001/100000000000000902/jadwal.png',
                filename: 'jadwal.png',
                contentType: 'image/png',
                isImage: true,
              },
            ],
          },
        ],
        updatedAt: '2026-12-05T12:05:00.000Z',
        stale: false,
      }),
    });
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

    await waitForMotionSettled(page);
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

  test('switches Live tabs (Voice, Game, Event, Jam ramai) with live data and keyboard navigation (TB-003 / BW-03)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockPublicApis(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    const voicePanel = page.locator('#live-panel-voice');
    await expect(voicePanel).toBeVisible();
    await expect(voicePanel).toContainText('Ramai');
    await expect(voicePanel).toContainText('Buka');
    await expect(voicePanel.locator('.eq-bars')).toHaveCount(1);

    const gameTab = page.locator('#live-tab-game');
    await gameTab.click();
    await expect(gameTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#live-panel-game')).toContainText('VALORANT');
    await expect(page.locator('#live-panel-game')).toContainText('1 pemain sekarang');

    await gameTab.press('ArrowRight');
    await expect(page.locator('#live-tab-event')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#live-panel-event')).toContainText('Mabar Malam Minggu');
    await expect(page.locator('#live-panel-event')).toContainText('Segera');

    await page.locator('#live-tab-hours').click();
    await expect(page.locator('#live-panel-hours')).toContainText(
      'Data belum cukup untuk menampilkan jam ramai.',
    );

    const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    const blocking = axe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking).toEqual([]);
  });

  test('hides Team until consented members are supplied and toggles bilingual FAQ accordion cleanly (TB-007 / BW-07, BW-08)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockPublicApis(page);
    await page.goto('/', { waitUntil: 'networkidle' });

    await expect(page.locator('#tim')).toHaveCount(0);
    const faqTriggers = page.locator('#faq button.faq-trigger');
    await expect(faqTriggers).toHaveCount(4);

    const firstBtn = faqTriggers.first();
    await expect(firstBtn).toHaveAttribute('aria-expanded', 'false');
    await firstBtn.click();
    await expect(firstBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#faq-panel-q1')).toContainText('Klik Join Discord');

    await firstBtn.click();
    await expect(firstBtn).toHaveAttribute('aria-expanded', 'false');

    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/en', { waitUntil: 'networkidle' });
    const enBtn = page.locator('#faq button.faq-trigger').first();
    await enBtn.click();
    await expect(enBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#faq-panel-q1')).toContainText('Click Join Discord');

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);

    await waitForMotionSettled(page);
    const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    const blocking = axe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking).toEqual([]);
  });

  test('Join section copies Discord invite link and passes WCAG 2.2 AA on desktop and mobile (TB-008)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const store: { lastCopied: string | null } = { lastCopied: null };
      (window as unknown as { __copiedInvite?: typeof store }).__copiedInvite = store;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            store.lastCopied = text;
          },
        },
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });

    const joinSection = page.locator('#join');
    await expect(joinSection).toBeVisible();
    await expect(joinSection.locator('.join-heading')).toContainText('Siap masuk?');

    const inviteUrl = (await joinSection.locator('.join-invite-url').innerText()).trim();
    expect(inviteUrl).toMatch(/^https:\/\/discord\.gg\//);

    const copyBtn = joinSection.locator('.join-copy-btn');
    await expect(copyBtn).toHaveText('Salin');
    await copyBtn.click();
    await expect(copyBtn).toHaveText('Tersalin');
    await expect(copyBtn).toHaveClass(/is-copied/);

    const copiedText = await page.evaluate(
      () =>
        (window as unknown as { __copiedInvite?: { lastCopied: string | null } }).__copiedInvite
          ?.lastCopied ?? null,
    );
    expect(copiedText).toBe(inviteUrl);

    const cta = joinSection.locator('.join-cta-btn');
    await expect(cta).toHaveAttribute('href', inviteUrl);

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/en', { waitUntil: 'networkidle' });
    const enJoin = page.locator('#join');
    await expect(enJoin.locator('.join-heading')).toContainText('Ready to join?');
    const enCopyBtn = enJoin.locator('.join-copy-btn');
    await expect(enCopyBtn).toHaveText('Copy');
    await enCopyBtn.click();
    await expect(enCopyBtn).toHaveText('Copied');

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);

    await waitForMotionSettled(page);
    const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    const blocking = axe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking).toEqual([]);
  });

  test('Motion system reveals sections on scroll, respects reduced motion, and stays visible with JS off (TB-030)', async ({
    browser,
    page,
  }) => {
    // 1. Standard JS-enabled flow: adds body.rvon and reveals scrolled sections cleanly.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('body')).toHaveClass(/rvon/);

    const joinContainer = page.locator('#join [data-reveal]');
    await joinContainer.scrollIntoViewIfNeeded();
    await expect(joinContainer).toHaveClass(/is-revealed/);

    // 2. Reduced motion: skips rvon, disables hero entrance animations, keeps every section opacity: 1.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('body')).not.toHaveClass(/rvon/);
    const reducedMotionState = await page.evaluate(() => {
      const headline = document.querySelector('.hero-headline');
      const reveals = Array.from(document.querySelectorAll('[data-reveal]'));
      return {
        headlineAnim: headline ? getComputedStyle(headline).animationName : null,
        allVisible: reveals.every((el) => Number(getComputedStyle(el).opacity) === 1),
      };
    });
    expect(reducedMotionState.headlineAnim).toBe('none');
    expect(reducedMotionState.allVisible).toBe(true);

    // 3. JavaScript disabled: body has no rvon and all [data-reveal] sections are fully visible (opacity: 1).
    const noJsContext = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width: 1440, height: 900 },
    });
    try {
      const noJsPage = await noJsContext.newPage();
      await noJsPage.goto('/', { waitUntil: 'domcontentloaded' });
      const noJsState = await noJsPage.evaluate(() => {
        const hasRvon = document.body.classList.contains('rvon');
        const reveals = Array.from(document.querySelectorAll('[data-reveal]'));
        return {
          hasRvon,
          count: reveals.length,
          allVisible: reveals.every((el) => Number(getComputedStyle(el).opacity) === 1),
        };
      });
      expect(noJsState.hasRvon).toBe(false);
      expect(noJsState.count).toBeGreaterThanOrEqual(4);
      expect(noJsState.allVisible).toBe(true);
    } finally {
      await noJsContext.close();
    }
  });

  test('renders reworked Beranda header login, Tanya/Intip tabs, Komunitas hub, and Event section cleanly at 1440px and 360px', async ({
    page,
  }) => {
    await mockPublicApis(page);
    await page.route('**/api/me', async (route) => {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/birthdays/today', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          date: { day: 6, month: 12 },
          birthdays: [{ userId: '200000000000000101', day: 6, month: 12 }],
        }),
      });
    });
    await page.route('**/api/lfg', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          posts: [
            {
              id: 11,
              authorId: '200000000000000101',
              game: 'VALORANT',
              note: 'Santai unrated bareng',
              startsAt: 1796580000,
              slots: 5,
              joinedCount: 2,
              joinedByMe: false,
              threadId: null,
              status: 'open',
              createdAt: 1796570000,
            },
          ],
        }),
      });
    });
    await page.route('**/api/ideas', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ideas: [
            {
              id: 21,
              authorId: '200000000000000101',
              title: 'Nobar film akhir pekan',
              body: 'Bikin jadwal nonton bareng tiap Sabtu malam di voice.',
              status: 'planned',
              threadId: null,
              mergedIntoId: null,
              voteCount: 9,
              votedByMe: false,
              createdAt: 1796570000,
            },
          ],
        }),
      });
    });
    await page.route('**/api/peek', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          recentCount10m: 3,
          bubbles: [
            {
              id: '200000000000000701',
              kind: 'blurred',
              lengthBucket: 'medium',
              createdAt: '2026-12-05T19:00:00.000Z',
            },
          ],
          updatedAt: '2026-12-05T19:05:00.000Z',
          stale: false,
        }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });

    // Header segmented ID | EN toggle + Masuk button to /dashboard
    await expect(page.locator('.site-header .nav-locale-active')).toHaveText('ID');
    const loginBtn = page.locator('.site-header .nav-login-desktop');
    await expect(loginBtn).toBeVisible();
    await expect(loginBtn).toHaveAttribute('href', '/dashboard');

    // Tanya dulu -> switch to Intip obrolan tab
    const peekTab = page.locator('#ask-tab-peek');
    await peekTab.scrollIntoViewIfNeeded();
    await peekTab.click();
    await expect(peekTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#ask-panel-peek')).toContainText('3 pesan dalam 10 menit terakhir');

    // Komunitas hub (#komunitas) with today's birthday pill + Mabar / Saran tabs
    const commSection = page.locator('#komunitas');
    await commSection.scrollIntoViewIfNeeded();
    await expect(commSection).toContainText('Seru-seruan bareng');
    await expect(commSection).toContainText('Ulang tahun hari ini: 1 member');
    await expect(page.locator('#comm-panel-mabar')).toContainText('VALORANT');

    await page.locator('#comm-tab-ideas').click();
    await expect(page.locator('#comm-panel-ideas')).toContainText('Nobar film akhir pekan');

    // Dedicated Event section (#event)
    const eventSection = page.locator('#event');
    await eventSection.scrollIntoViewIfNeeded();
    await expect(eventSection).toContainText('Event yang bakal datang');
    await expect(eventSection).toContainText('Mabar Malam Minggu');

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 360, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow).toBe(false);
      await waitForMotionSettled(page);
      const axe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(
        axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
      ).toEqual([]);
    }
  });

  test('renders 2-column Tanya dulu split card, contrasting bubbles, and on-demand Turnstile verification sheet cleanly at 1440px and 360px', async ({
    page,
  }) => {
    await mockPublicApis(page);

    const sentMessages: string[] = [];
    const threadMessages: Array<{
      id: string;
      authorKind: 'guest' | 'owner' | 'staff' | 'member';
      authorName: string;
      content: string;
      createdAt: string;
    }> = [
      {
        id: '300000000000000001',
        authorKind: 'guest',
        authorName: 'Tamu · Raka',
        content: 'Halo, servernya rame malam ini?',
        createdAt: '2026-12-05T19:00:00.000Z',
      },
      {
        id: '300000000000000002',
        authorKind: 'owner',
        authorName: 'Owner',
        content: 'Rame kok, langsung mampir aja ke voice.',
        createdAt: '2026-12-05T19:01:00.000Z',
      },
    ];

    await page.addInitScript(() => {
      const renderCalls: Array<Record<string, unknown>> = [];
      (
        window as unknown as { __turnstileRenderCalls?: Array<Record<string, unknown>> }
      ).__turnstileRenderCalls = renderCalls;
      (
        window as unknown as {
          turnstile?: {
            render: (el: HTMLElement, opts: Record<string, unknown>) => string;
            reset: () => void;
            remove: () => void;
          };
        }
      ).turnstile = {
        render: (_el, opts) => {
          renderCalls.push(opts);
          const cb = opts.callback as ((token: string) => void) | undefined;
          if (cb) {
            window.setTimeout(() => cb('synthetic_turnstile_token_ok'), 20);
          }
          return 'synthetic-widget-1';
        },
        reset: () => {},
        remove: () => {},
      };
    });

    await page.route('**/api/guest/thread', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          closed: false,
          messages: threadMessages,
          updatedAt: '2026-12-05T19:02:00.000Z',
          stale: false,
        }),
      });
    });

    await page.route('**/api/guest/session', async (route) => {
      const body = route.request().postDataJSON() as { nickname: string; turnstileToken: string };
      expect(body.nickname).toBe('Nadia');
      expect(body.turnstileToken).toBe('synthetic_turnstile_token_ok');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, nickname: body.nickname }),
      });
    });

    await page.route('**/api/guest/messages', async (route) => {
      const body = route.request().postDataJSON() as { content: string };
      sentMessages.push(body.content);
      threadMessages.push({
        id: '300000000000000003',
        authorKind: 'guest',
        authorName: 'Tamu · Nadia',
        content: body.content,
        createdAt: '2026-12-05T19:03:00.000Z',
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '300000000000000003',
          nickname: 'Nadia',
          content: body.content,
          createdAt: '2026-12-05T19:03:00.000Z',
        }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });

    const askSection = page.locator('#tanya');
    await askSection.scrollIntoViewIfNeeded();
    await waitForMotionSettled(page);

    // 1. Desktop 2-column split: right chat card sits to the right of left intro column.
    const introBox = await askSection.locator('.ask-intro').boundingBox();
    const windowBox = await askSection.locator('.ask-window').boundingBox();
    expect(introBox).not.toBeNull();
    expect(windowBox).not.toBeNull();
    expect((windowBox?.x ?? 0) > (introBox?.x ?? 0)).toBe(true);

    // 2. Resting state matches clean chat UI: guest/resident bubbles, quick chips, composer visible; verify sheet hidden.
    await expect(askSection.locator('.ask-bubble--guest .ask-bubble-meta')).toContainText(
      'Tamu · Raka',
    );
    await expect(askSection.locator('.ask-bubble--guest .ask-bubble-meta')).not.toContainText(
      'Tamu · Tamu',
    );
    await expect(askSection.locator('.ask-bubble--resident')).toContainText('Penghuni · Owner');
    await expect(askSection.locator('.ask-quick-chip')).toHaveCount(3);
    await expect(askSection.locator('#guest-message')).toBeVisible();
    await expect(askSection.locator('.ask-verify-sheet')).toHaveCount(0);

    // Contrast & WCAG 2.2 AA check at 1440px in resting state.
    const axeRest = await new AxeBuilder({ page }).include('#tanya').withTags(WCAG_TAGS).analyze();
    expect(
      axeRest.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    // 3. Clicking a quick chip opens the in-card verification sheet with interaction-only flexible Turnstile.
    await askSection.locator('.ask-quick-chip', { hasText: 'Ada game apa aja?' }).click();
    await expect(askSection.locator('.ask-verify-sheet')).toBeVisible();
    await expect(askSection.locator('.ask-verify-draft')).toContainText('Ada game apa aja?');
    await expect(askSection.locator('#guest-nickname')).toBeFocused();
    await expect(askSection.locator('.ask-verify-status')).toContainText(
      'Verifikasi anti-bot siap',
    );

    const turnstileOpts = await page.evaluate(
      () =>
        (window as unknown as { __turnstileRenderCalls?: Array<Record<string, unknown>> })
          .__turnstileRenderCalls?.[0] ?? null,
    );
    expect(turnstileOpts?.size).toBe('flexible');
    expect(turnstileOpts?.appearance).toBe('interaction-only');
    expect(turnstileOpts?.theme).toBe('dark');

    // WCAG 2.2 AA check with verification sheet open.
    const axeVerify = await new AxeBuilder({ page })
      .include('#tanya')
      .withTags(WCAG_TAGS)
      .analyze();
    expect(
      axeVerify.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    // 4. Submitting nickname verifies session and automatically sends the queued quick question.
    await askSection.locator('#guest-nickname').fill('Nadia');
    await askSection.locator('.ask-verify-sheet button[type="submit"]').click();
    await expect(askSection.locator('.ask-verify-sheet')).toHaveCount(0);
    await expect(askSection.locator('#guest-message')).toBeVisible();
    expect(sentMessages).toEqual(['Ada game apa aja?']);
    await expect(askSection.locator('.ask-bubble--guest').last()).toContainText(
      'Ada game apa aja?',
    );
    await expect(
      askSection.locator('.ask-bubble--guest').last().locator('.ask-bubble-meta'),
    ).toContainText('Tamu · Nadia');
    await expect(
      askSection.locator('.ask-bubble--guest').last().locator('.ask-bubble-meta'),
    ).not.toContainText('Tamu · Tamu');

    // 5. Mobile 360px stacks cleanly with zero horizontal overflow and zero axe violations.
    await page.setViewportSize({ width: 360, height: 800 });
    const mobileIntro = await askSection.locator('.ask-intro').boundingBox();
    const mobileWindow = await askSection.locator('.ask-window').boundingBox();
    expect((mobileWindow?.y ?? 0) >= (mobileIntro?.y ?? 0) + (mobileIntro?.height ?? 0) - 2).toBe(
      true,
    );
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);
    const axeMobile = await new AxeBuilder({ page })
      .include('#tanya')
      .withTags(WCAG_TAGS)
      .analyze();
    expect(
      axeMobile.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });

  test('renders sanitized #pengumuman announcements feed with stale, empty, error-retry, bilingual, and reduced-motion states (T-009 / D1)', async ({
    page,
  }) => {
    await mockPublicApis(page);

    // 1. Indonesian home page at 1440px: sanitized markdown blocks + attachment + axe WCAG 2.2 AA.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });

    const section = page.locator('#pengumuman');
    await section.scrollIntoViewIfNeeded();
    await waitForMotionSettled(page);

    await expect(section.locator('.announcements-heading')).toHaveText('Pengumuman terbaru');
    await expect(section.locator('.feed-card')).toHaveCount(1);
    await expect(section.locator('.feed-author')).toHaveText('Pengelola');
    await expect(section.locator('.feed-body strong')).toHaveText('Update malam minggu:');
    await expect(section.locator('.feed-inline-code')).toHaveText('#chat-su');
    await expect(section.locator('.feed-link')).toHaveAttribute(
      'href',
      'https://barudakwaluh.dpdns.org',
    );
    await expect(section.locator('.feed-quote')).toContainText(
      'Jangan lupa cek jadwal event terbaru.',
    );
    await expect(section.locator('.feed-attachment-link')).toContainText('Lampiran: jadwal.png');

    const overflowDesktop = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflowDesktop).toBe(false);

    const axeDesktop = await new AxeBuilder({ page })
      .include('#pengumuman')
      .withTags(WCAG_TAGS)
      .analyze();
    expect(
      axeDesktop.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    // 2. Mobile 360px on /en: English copy, stale notice, zero overflow, and axe clean.
    await page.route('**/api/feed/announcements', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          key: 'announcements',
          items: [
            {
              id: '100000000000000903',
              authorName: 'StaffTeam',
              authorAvatarUrl: null,
              blocks: [
                {
                  type: 'paragraph',
                  inlines: [{ type: 'text', text: 'Weekend voice hangout starts at 20:00 WIB.' }],
                },
              ],
              createdAt: '2026-12-05T12:00:00.000Z',
              editedAt: null,
              attachments: [],
            },
          ],
          updatedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
          stale: true,
        }),
      });
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/en', { waitUntil: 'networkidle' });
    await section.scrollIntoViewIfNeeded();
    await waitForMotionSettled(page);

    await expect(section.locator('.announcements-heading')).toHaveText('Latest announcements');
    await expect(section.locator('.feed-stale-notice')).toContainText('Last updated');
    await expect(section.locator('.feed-card')).toHaveCount(1);

    const overflowMobile = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflowMobile).toBe(false);

    const axeMobile = await new AxeBuilder({ page })
      .include('#pengumuman')
      .withTags(WCAG_TAGS)
      .analyze();
    expect(
      axeMobile.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    // 3. Error state with retry recovery -> empty state, under prefers-reduced-motion: reduce.
    let attempt = 0;
    await page.route('**/api/feed/announcements', async (route) => {
      attempt += 1;
      if (attempt === 1) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          key: 'announcements',
          items: [],
          updatedAt: '2026-12-05T12:10:00.000Z',
          stale: false,
        }),
      });
    });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });
    await section.scrollIntoViewIfNeeded();

    const opacityReduced = await section
      .locator('[data-reveal]')
      .evaluate((el) => Number(getComputedStyle(el).opacity));
    expect(opacityReduced).toBe(1);

    await expect(section.locator('.feed-state-text')).toContainText(
      'Data sementara tidak tersedia.',
    );
    await section.locator('button', { hasText: 'Coba lagi' }).click();
    await expect(section.locator('.feed-state-text')).toHaveText('Belum ada pengumuman terbaru.');

    const axeStates = await new AxeBuilder({ page })
      .include('#pengumuman')
      .withTags(WCAG_TAGS)
      .analyze();
    expect(
      axeStates.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});
