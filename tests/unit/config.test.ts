import { describe, expect, it } from 'vitest';
import { assertValidHubConfig, validateHubConfig, validateWorkerEnv } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import exampleConfig from '../../hub.config.example';

function createFullyConfiguredHubConfig() {
  return {
    site: {
      name: 'Barudak Waluh',
      url: 'https://barudakwaluh.example.com',
      defaultLocale: 'id' as const,
      locales: ['id', 'en'] as Array<'id' | 'en'>,
      timezone: 'Asia/Jakarta',
    },
    discord: {
      guildId: '1542413934403915876',
      applicationId: '1542413934403915877',
      inviteUrl: 'https://discord.gg/HnkvEJ7T9c',
      botCount: 13,
      hiddenMembers: [
        'Arcane',
        'CIEL',
        'Discortics',
        'Dyno',
        'FlaviBot',
        'Jockie Music',
        'Jockie Music (1)',
        'Jockie Music (2)',
        'Jockie Music (3)',
        'Koya',
        'Make it a Quote',
        'OwO',
        'ProBot',
      ],
      roleIds: {
        owner: '1542413934403915881',
        staff: '1542413934403915882',
        customer: '1542413934403915883',
        serverBot: '1542413934403915884',
        memberOfTheWeek: '1542413934403915885',
      },
      staffCanBan: false,
    },
    channels: {
      lobby: '1542413934403915891',
      peek: '1542413934403915892',
      announcements: '1542413934403915893',
      quotes: '1542413934403915894',
      rules: '1542413934403915895',
      welcome: '1542413934403915896',
      media: '1542413934403915897',
      lfg: '1542413934403915898',
      ideas: '1542413934403915899',
      birthdays: '1542413934403915900',
      giveaways: '1542413934403915901',
    },
    webhooks: {
      tamu: 'WEBHOOK_TAMU',
      staffAlert: 'WEBHOOK_STAFFALERT',
      staff: 'WEBHOOK_STAFF',
      bugs: 'WEBHOOK_BUGS',
    },
    forms: {
      contact: { webhook: 'staff' },
      bug: { webhook: 'bugs', forumThread: true },
    },
    presence: {
      lanyardUsers: {},
    },
    welcome: {
      autoRole: false,
    },
    raid: {
      joinsInWindow: 5,
      windowMinutes: 10,
      youngAccountDays: 3,
      youngAccountCount: 3,
      allowVerificationLevelChange: false,
    },
    limits: {
      feedItems: 10,
      formsPerWindow: 5,
      formsWindowMinutes: 10,
      guestMessagesPerDay: 20,
      guestChars: 200,
    },
    modules: {
      home: true,
      live: true,
      guestChat: true,
      peek: true,
      dashboard: true,
      community: true,
    },
    theme: {
      preset: 'dark-red' as const,
    },
  };
}

describe('hub config schema and validator (T-003)', () => {
  it('accepts the repository hub.config.ts and hub.config.example.ts in local mode', () => {
    expect(validateHubConfig(hubConfig, { environment: 'local' }).success).toBe(true);
    expect(validateHubConfig(exampleConfig, { environment: 'local' }).success).toBe(true);
  });

  it('allows TODO values only for disabled modules in non-production environments', () => {
    const partial = createFullyConfiguredHubConfig();
    partial.modules.guestChat = false;
    partial.modules.peek = false;
    partial.modules.dashboard = false;
    partial.modules.community = false;
    partial.channels.lobby = 'TODO';
    partial.channels.peek = 'TODO';
    partial.discord.applicationId = 'TODO';
    partial.discord.roleIds.owner = 'TODO';
    partial.channels.lfg = 'TODO';

    const result = validateHubConfig(partial, { environment: 'preview' });
    expect(result.success).toBe(true);
  });

  it('rejects TODO and placeholder values for enabled modules with a clear message', () => {
    const badGuestChat = createFullyConfiguredHubConfig();
    badGuestChat.channels.lobby = 'TODO';

    const result = validateHubConfig(badGuestChat, { environment: 'local' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.message).toContain('channels.lobby');
      expect(result.message).toContain('guestChat');
    }

    const bracketPlaceholder = createFullyConfiguredHubConfig();
    bracketPlaceholder.site.name = '[SERVER NAME]';
    expect(() => assertValidHubConfig(bracketPlaceholder, { environment: 'local' })).toThrow(
      /site\.name/,
    );
  });

  it('rejects any TODO value in production even when its module is disabled', () => {
    const partial = createFullyConfiguredHubConfig();
    partial.modules.peek = false;
    partial.channels.peek = 'TODO';

    const result = validateHubConfig(partial, { environment: 'production' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.message).toContain('channels.peek');
      expect(result.message).toContain('production');
    }
  });

  it('rejects numeric Discord IDs, webhook URLs, non-dark-red themes, unknown keys, and zero limits', () => {
    const numericId = createFullyConfiguredHubConfig();
    (numericId.discord as Record<string, unknown>).guildId = 123456789012345;
    expect(validateHubConfig(numericId, { environment: 'local' }).success).toBe(false);

    const rawWebhookUrl = createFullyConfiguredHubConfig();
    rawWebhookUrl.webhooks.tamu = 'https://discord.com/api/webhooks/123456789012345678/fake';
    const webhookRes = validateHubConfig(rawWebhookUrl, { environment: 'local' });
    expect(webhookRes.success).toBe(false);

    const lightTheme = createFullyConfiguredHubConfig();
    (lightTheme.theme as Record<string, unknown>).preset = 'light';
    expect(validateHubConfig(lightTheme, { environment: 'local' }).success).toBe(false);

    const unknownField = createFullyConfiguredHubConfig();
    (unknownField.site as Record<string, unknown>).extraField = 'unexpected';
    expect(validateHubConfig(unknownField, { environment: 'local' }).success).toBe(false);

    const zeroLimit = createFullyConfiguredHubConfig();
    zeroLimit.limits.guestMessagesPerDay = 0;
    expect(validateHubConfig(zeroLimit, { environment: 'local' }).success).toBe(false);
  });

  it('validates worker environment bindings and refuses incomplete production env', () => {
    const config = createFullyConfiguredHubConfig();
    const invalidProd = validateWorkerEnv({ ENVIRONMENT: 'production' }, config);
    expect(invalidProd.success).toBe(false);

    const validProd = validateWorkerEnv(
      {
        ENVIRONMENT: 'production',
        DISCORD_BOT_TOKEN: 'synthetic-bot-token-value',
        DISCORD_CLIENT_ID: '1542413934403915877',
        DISCORD_CLIENT_SECRET: 'synthetic-client-secret-value',
        DISCORD_PUBLIC_KEY: 'a'.repeat(64),
        SESSION_PEPPER: 'b'.repeat(32),
        OAUTH_REDIRECT_URI: 'https://barudakwaluh.example.com/auth/callback',
        TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
        TURNSTILE_SECRET: 'synthetic-turnstile-secret',
        WEBHOOK_TAMU: 'https://discord.com/api/webhooks/1542413934403915891/synthetic',
        WEBHOOK_STAFFALERT: 'https://discord.com/api/webhooks/1542413934403915892/synthetic',
        WEBHOOK_STAFF: 'https://discord.com/api/webhooks/1542413934403915893/synthetic',
        WEBHOOK_BUGS: 'https://discord.com/api/webhooks/1542413934403915894/synthetic',
      },
      config,
    );
    expect(validProd.success).toBe(true);
  });

  it('rejects embedded bracket placeholders, localhost site.url in production, non-Discord webhook URLs, and unknown form webhooks', () => {
    const embeddedPlaceholder = createFullyConfiguredHubConfig();
    embeddedPlaceholder.site.name = 'Welcome to [SERVER NAME]';
    expect(validateHubConfig(embeddedPlaceholder, { environment: 'local' }).success).toBe(false);

    const localhostSite = createFullyConfiguredHubConfig();
    localhostSite.site.url = 'http://localhost:4321';
    expect(validateHubConfig(localhostSite, { environment: 'local' }).success).toBe(true);
    const localhostProd = validateHubConfig(localhostSite, { environment: 'production' });
    expect(localhostProd.success).toBe(false);
    if (!localhostProd.success) {
      expect(localhostProd.message).toContain('site.url');
    }

    const unknownFormWebhook = createFullyConfiguredHubConfig();
    unknownFormWebhook.forms.contact.webhook = 'nonexistent';
    expect(validateHubConfig(unknownFormWebhook, { environment: 'local' }).success).toBe(false);

    const nonDiscordWebhookEnv = validateWorkerEnv(
      {
        ENVIRONMENT: 'local',
        WEBHOOK_TAMU: 'https://evil.example/steal-messages',
      },
      createFullyConfiguredHubConfig(),
    );
    expect(nonDiscordWebhookEnv.success).toBe(false);
    if (!nonDiscordWebhookEnv.success) {
      expect(nonDiscordWebhookEnv.message).toContain('WEBHOOK_TAMU');
    }
  });
});
