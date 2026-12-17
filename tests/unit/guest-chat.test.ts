import { describe, expect, it } from 'vitest';
import {
  GUEST_COOLDOWN_SECONDS,
  GUEST_DAILY_LIMIT_DEFAULT,
  GUEST_IP_PER_MINUTE_LIMIT,
  GUEST_POLL_MAX_PER_SESSION,
  computeGuestPollDelayMs,
  formatGuestBubbleAuthor,
  transformGuestThreadMessages,
  validateGuestMessage,
  validateGuestNickname,
} from '@barudak-waluh/shared';

describe('Tanya dulu shared validation, filters, and polling schedule (TB-004 / BW-04)', () => {
  it('exposes documented production guest-chat rate limits (3 s cooldown, 20/day default, 5/min/IP)', () => {
    expect(GUEST_COOLDOWN_SECONDS).toBe(3);
    expect(GUEST_DAILY_LIMIT_DEFAULT).toBe(20);
    expect(GUEST_IP_PER_MINUTE_LIMIT).toBe(5);
  });

  it('validates guest nicknames (3-20 chars) and blocks reserved words even obfuscated or spaced', () => {
    expect(validateGuestNickname('Raka 01')).toEqual({ ok: true, nickname: 'Raka 01' });
    expect(validateGuestNickname('ab')).toEqual({ ok: false, reason: 'too_short' });
    expect(validateGuestNickname('NamaYangTerlaluPanjangSekali')).toEqual({
      ok: false,
      reason: 'too_long',
    });
    expect(validateGuestNickname('Raka!')).toEqual({ ok: false, reason: 'invalid_chars' });

    for (const reserved of [
      'Owner',
      'O w n e r',
      'sTaFf',
      '0wner',
      'Admin2',
      'm o d',
      'b0t',
      'server',
    ]) {
      expect(validateGuestNickname(reserved), reserved).toEqual({
        ok: false,
        reason: 'reserved_word',
      });
    }

    expect(validateGuestNickname('Raka anjing')).toEqual({
      ok: false,
      reason: 'profanity_blocked',
    });
  });

  it('rejects links, mentions, profanity, and messages over 200 chars', () => {
    expect(validateGuestMessage('Halo, lagi mabar apa malam ini?')).toEqual({
      ok: true,
      content: 'Halo, lagi mabar apa malam ini?',
    });
    expect(validateGuestMessage(' '.repeat(5))).toEqual({ ok: false, reason: 'empty' });
    expect(validateGuestMessage('a'.repeat(201))).toEqual({ ok: false, reason: 'too_long' });

    expect(validateGuestMessage('cek https://discord.gg/abc')).toEqual({
      ok: false,
      reason: 'link_blocked',
    });
    expect(validateGuestMessage('buka example.com ya')).toEqual({
      ok: false,
      reason: 'link_blocked',
    });

    expect(validateGuestMessage('halo @everyone')).toEqual({
      ok: false,
      reason: 'mention_blocked',
    });
    expect(validateGuestMessage('ping <@100000000000000001>')).toEqual({
      ok: false,
      reason: 'mention_blocked',
    });

    expect(validateGuestMessage('dasar goblok')).toEqual({
      ok: false,
      reason: 'profanity_blocked',
    });
  });

  it('computes adaptive poll delays (4s typed, 10s active, 30s idle, null when hidden/capped/15m)', () => {
    expect(
      computeGuestPollDelayMs({
        hidden: false,
        pollsUsed: 5,
        msSinceTyped: 10_000,
        msSinceInteraction: 10_000,
      }),
    ).toBe(4_000);

    expect(
      computeGuestPollDelayMs({
        hidden: false,
        pollsUsed: 5,
        msSinceTyped: 90_000,
        msSinceInteraction: 90_000,
      }),
    ).toBe(10_000);

    expect(
      computeGuestPollDelayMs({
        hidden: false,
        pollsUsed: 5,
        msSinceTyped: 240_000,
        msSinceInteraction: 240_000,
      }),
    ).toBe(30_000);

    expect(
      computeGuestPollDelayMs({
        hidden: true,
        pollsUsed: 0,
        msSinceTyped: 0,
        msSinceInteraction: 0,
      }),
    ).toBeNull();

    expect(
      computeGuestPollDelayMs({
        hidden: false,
        pollsUsed: GUEST_POLL_MAX_PER_SESSION,
        msSinceTyped: 0,
        msSinceInteraction: 0,
      }),
    ).toBeNull();

    expect(
      computeGuestPollDelayMs({
        hidden: false,
        pollsUsed: 1,
        msSinceTyped: 900_000,
        msSinceInteraction: 900_000,
      }),
    ).toBeNull();
  });

  it('hides server bots, preserves Tamu webhooks, anonymizes opted-out members, and strips mentions', () => {
    const raw = [
      {
        id: '100000000000000203',
        content: 'Ada kok, mampir ke voice <@100000000000000101> https://spam.invalid',
        timestamp: '2026-12-03T04:02:00.000Z',
        webhook_id: null,
        author: { id: '100000000000000102', username: 'member_one', global_name: 'Member Satu' },
      },
      {
        id: '100000000000000202',
        content: 'Bot automated message',
        timestamp: '2026-12-03T04:01:30.000Z',
        webhook_id: null,
        author: { id: '100000000000000199', username: 'Arcane', bot: true },
      },
      {
        id: '100000000000000201',
        content: 'Halo, lagi rame?',
        timestamp: '2026-12-03T04:01:00.000Z',
        webhook_id: '100000000000000777',
        author: { id: '100000000000000777', username: 'Tamu · Raka', bot: true },
      },
    ];

    const msgs = transformGuestThreadMessages(raw, {
      hiddenMembers: ['Arcane'],
      anonUserIds: new Set(['100000000000000102']),
    });

    expect(msgs).toHaveLength(2);
    expect(msgs[0]?.authorKind).toBe('guest');
    expect(msgs[0]?.authorName).toBe('Tamu · Raka');
    expect(msgs[1]?.authorKind).toBe('member');
    expect(msgs[1]?.authorName).toMatch(/^Penghuni · /);
    expect(msgs[1]?.content).toBe('Ada kok, mampir ke voice');
  });

  it('formats bubble author labels without duplicating Tamu or Penghuni prefixes in id and en', () => {
    const idLabels = { guest: 'Tamu', owner: 'Owner', staff: 'Staff', member: 'Penghuni' };
    const enLabels = { guest: 'Guest', owner: 'Owner', staff: 'Staff', member: 'Member' };

    expect(
      formatGuestBubbleAuthor({ authorKind: 'guest', authorName: 'Tamu · hola' }, idLabels),
    ).toBe('Tamu · hola');
    expect(
      formatGuestBubbleAuthor({ authorKind: 'guest', authorName: 'Tamu · hola' }, enLabels),
    ).toBe('Guest · hola');
    expect(
      formatGuestBubbleAuthor({ authorKind: 'guest', authorName: 'Tamu · Tamu · hola' }, idLabels),
    ).toBe('Tamu · hola');
    expect(formatGuestBubbleAuthor({ authorKind: 'guest', authorName: 'Raka' }, idLabels)).toBe(
      'Tamu · Raka',
    );
    expect(formatGuestBubbleAuthor({ authorKind: 'guest', authorName: 'Tamu · ' }, idLabels)).toBe(
      'Tamu',
    );

    expect(
      formatGuestBubbleAuthor({ authorKind: 'member', authorName: 'Penghuni · Merah' }, idLabels),
    ).toBe('Penghuni · Merah');
    expect(
      formatGuestBubbleAuthor({ authorKind: 'member', authorName: 'Penghuni · Merah' }, enLabels),
    ).toBe('Member · Merah');
    expect(
      formatGuestBubbleAuthor({ authorKind: 'member', authorName: 'dekawafer' }, idLabels),
    ).toBe('Penghuni · dekawafer');
    expect(formatGuestBubbleAuthor({ authorKind: 'owner', authorName: 'Owner' }, idLabels)).toBe(
      'Penghuni · Owner',
    );
    expect(formatGuestBubbleAuthor({ authorKind: 'staff', authorName: 'Staff' }, enLabels)).toBe(
      'Member · Staff',
    );
  });
});
