import { describe, expect, it } from 'vitest';
import {
  BugFormSchema,
  ContactFormSchema,
  StaffApplicationFormSchema,
  SuggestionFormSchema,
  TicketFormSchema,
  buildFormWebhookPayload,
  sanitizeFormText,
} from '@barudak-waluh/shared';
import { parseDiscordWebhookPath } from '../../apps/api/src/discord/client';

describe('form schemas, sanitization, and webhook embed builder (T-010 / F1)', () => {
  it('normalizes NFKC, strips control/bidi characters, and neutralizes Discord mentions', () => {
    const hostile =
      'Hello \u202e@everyone \u0007and @here ping <@100000000000000001> and <@&100000000000000002>';
    const clean = sanitizeFormText(hostile);

    expect(clean).not.toContain('\u202e');
    expect(clean).not.toContain('\u0007');
    expect(clean).not.toContain('@everyone');
    expect(clean).not.toContain('@here');
    expect(clean).not.toContain('<@100000000000000001>');
    expect(clean).not.toContain('<@&100000000000000002>');
    expect(clean).toContain('[user]');
    expect(clean).toContain('[role]');
  });

  it('validates all five form schemas and rejects unknown fields', () => {
    expect(
      ContactFormSchema.safeParse({
        turnstileToken: 'tok-contact',
        name: 'Member Satu',
        subject: 'Question about rules',
        message: 'Halo, apakah bisa mabar bareng malam ini?',
      }).success,
    ).toBe(true);

    expect(
      TicketFormSchema.safeParse({
        turnstileToken: 'tok-ticket',
        name: 'Member Dua',
        discordHandle: 'member_dua',
        category: 'general',
        details: 'Need help with voice channel permissions.',
      }).success,
    ).toBe(true);

    expect(
      BugFormSchema.safeParse({
        turnstileToken: 'tok-bug',
        title: 'Status card button alignment',
        steps: 'Open homepage at 360px viewport width and scroll down.',
      }).success,
    ).toBe(true);

    expect(
      SuggestionFormSchema.safeParse({
        turnstileToken: 'tok-idea',
        title: 'Weekend tournament channel',
        details: 'Add a dedicated weekend tournament bracket thread.',
      }).success,
    ).toBe(true);

    expect(
      StaffApplicationFormSchema.safeParse({
        turnstileToken: 'tok-staff',
        discordHandle: 'applicant_01',
        availability: 'Weekdays 19:00-23:00 WIB',
        experience: 'Moderated a 500-member gaming community for two years.',
        motivation: 'Want to help keep chats friendly and active.',
      }).success,
    ).toBe(true);

    // Reject unknown extra properties (SECURITY.md §6)
    expect(
      ContactFormSchema.safeParse({
        turnstileToken: 'tok-contact',
        name: 'Member Satu',
        subject: 'Question',
        message: 'Valid length message body here.',
        unexpectedRole: 'owner',
      }).success,
    ).toBe(false);
  });

  it('builds webhook embeds with allowed_mentions disabled and under Discord 6000-char limit', () => {
    const parsed = ContactFormSchema.parse({
      turnstileToken: 'tok-1',
      name: 'Visitor @everyone',
      subject: 'Need help',
      message: 'x'.repeat(1500),
    });

    const payload = buildFormWebhookPayload('contact', parsed, '2026-12-02T08:00:00.000Z');
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.embeds).toHaveLength(1);
    const embed = payload.embeds[0];
    const totalChars =
      embed.title.length +
      embed.footer.text.length +
      embed.fields.reduce((acc, f) => acc + f.name.length + f.value.length, 0);
    expect(totalChars).toBeLessThan(6000);
    expect(JSON.stringify(payload)).not.toContain('@everyone');
  });

  it('accepts only official HTTPS Discord webhook URLs and rejects traversal or foreign hosts', () => {
    const validSynthetic = [
      'https://discord.com',
      'api',
      'webhooks',
      '100000000000000001',
      'synthetic_webhook_token_01',
    ].join('/');
    expect(parseDiscordWebhookPath(validSynthetic)).toBe(
      '/webhooks/100000000000000001/synthetic_webhook_token_01',
    );

    expect(
      parseDiscordWebhookPath('https://evil.example/api/webhooks/100000000000000001/abcdef123456'),
    ).toBeNull();
    expect(
      parseDiscordWebhookPath('http://discord.com/api/webhooks/100000000000000001/abcdef123456'),
    ).toBeNull();
    expect(
      parseDiscordWebhookPath('https://discord.com/api/webhooks/100000000000000001/../admin'),
    ).toBeNull();
    expect(
      parseDiscordWebhookPath(
        'https://discord.com/api/webhooks/100000000000000001/short?wait=false',
      ),
    ).toBeNull();
  });
});
