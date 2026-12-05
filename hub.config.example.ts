import { defineConfig } from '@barudak-waluh/shared';

/**
 * Annotated template configuration for Discord Web Hub.
 * Replace 'TODO' IDs with real Discord snowflakes (see docs/SETUP.md) before enabling each module
 * or setting ENVIRONMENT=production. Never put secrets or webhook URLs in this file.
 */
export default defineConfig({
  site: {
    name: 'Community Hub',
    url: 'https://community.example.com',
    defaultLocale: 'id',
    locales: ['id', 'en'],
    timezone: 'Asia/Jakarta',
  },
  discord: {
    guildId: '111111111111111111',
    applicationId: 'TODO',
    inviteUrl: 'https://discord.gg/example-invite',
    botCount: 0,
    hiddenMembers: [],
    roleIds: {
      owner: 'TODO',
      staff: 'TODO',
      customer: 'TODO',
      serverBot: 'TODO',
      memberOfTheWeek: 'TODO',
    },
    staffCanBan: false,
  },
  channels: {
    // Public guest-chat channel (#chat-web); keeps internal `lobby` key & `WEBHOOK_TAMU` binding.
    lobby: 'TODO',
    peek: 'TODO',
    announcements: 'TODO',
    quotes: 'TODO',
    rules: 'TODO',
    welcome: 'TODO',
    media: 'TODO',
    lfg: 'TODO',
    ideas: 'TODO',
    birthdays: 'TODO',
    giveaways: 'TODO',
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
    guestChat: false,
    peek: false,
    dashboard: false,
    community: false,
  },
  theme: {
    preset: 'dark-red',
  },
});
