import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BASE_CSP,
  DISCORD_CATEGORY_CHANNEL_TYPE,
  DISCORD_PERMISSION_CONNECT,
  DISCORD_PERMISSION_VIEW_CHANNEL,
  DISCORD_STAGE_CHANNEL_TYPE,
  DISCORD_WIDGET_STYLES,
  DiscordWidgetStyleSchema,
  StageInstanceSchema,
  StageStatusResponseSchema,
  WidgetImageQuerySchema,
  buildLocalWidgetImagePath,
  buildOfficialDiscordWidgetImageUrl,
  buildStageStatusFromInstance,
  buildWidgetEmbedSnippets,
  isPngMagicBytes,
  isPublicStageChannel,
  sanitizeStageTopic,
  selectPublicStageChannelIds,
} from '@barudak-waluh/shared';

const SYNTHETIC_GUILD_ID = '100000000000000900';
const PUBLIC_STAGE_A = '100000000000000901';
const PUBLIC_STAGE_B = '100000000000000902';
const PRIVATE_STAGE_VIEW = '100000000000000903';
const PRIVATE_STAGE_CONNECT = '100000000000000904';
const PRIVATE_CATEGORY_ID = '100000000000000905';
const STAGE_IN_PRIVATE_CAT = '100000000000000906';
const STAGE_OVERRIDING_PRIVATE_CAT = '100000000000000907';

describe('Stage instance schemas and privacy filtering (T-059 / D9)', () => {
  it('validates Discord stage instances and status responses with string snowflakes only', () => {
    const instance = StageInstanceSchema.parse({
      id: '100000000000000990',
      guild_id: SYNTHETIC_GUILD_ID,
      channel_id: PUBLIC_STAGE_A,
      topic: 'Ngobrol santai bareng komunitas',
      privacy_level: 2,
      discoverable_disabled: true,
      guild_scheduled_event_id: null,
    });
    expect(instance.channel_id).toBe(PUBLIC_STAGE_A);

    // Numeric snowflake IDs must be rejected (AGENTS.md R5).
    expect(() =>
      StageInstanceSchema.parse({
        id: 100000000000000990,
        guild_id: SYNTHETIC_GUILD_ID,
        channel_id: PUBLIC_STAGE_A,
        topic: 'Test',
        privacy_level: 2,
      }),
    ).toThrow();

    // Unknown privacy_level must be rejected.
    expect(() =>
      StageInstanceSchema.parse({
        id: '100000000000000990',
        guild_id: SYNTHETIC_GUILD_ID,
        channel_id: PUBLIC_STAGE_A,
        topic: 'Test',
        privacy_level: 99,
      }),
    ).toThrow();

    const response = StageStatusResponseSchema.parse({
      active: true,
      topic: 'Ngobrol santai bareng komunitas',
      channelId: PUBLIC_STAGE_A,
      updatedAt: '2026-12-17T10:00:00.000Z',
      stale: false,
    });
    expect(response.active).toBe(true);
  });

  it('excludes private stage channels by @everyone overwrites and private parent categories', () => {
    const privateCategory = {
      id: PRIVATE_CATEGORY_ID,
      type: DISCORD_CATEGORY_CHANNEL_TYPE,
      permission_overwrites: [
        {
          id: SYNTHETIC_GUILD_ID,
          type: 0,
          deny: String(DISCORD_PERMISSION_VIEW_CHANNEL),
          allow: '0',
        },
      ],
    };

    const normalVoice = { id: '100000000000000910', type: 2, position: 0 };
    const publicStageB = { id: PUBLIC_STAGE_B, type: DISCORD_STAGE_CHANNEL_TYPE, position: 2 };
    const publicStageA = { id: PUBLIC_STAGE_A, type: DISCORD_STAGE_CHANNEL_TYPE, position: 1 };
    const privateStageView = {
      id: PRIVATE_STAGE_VIEW,
      type: DISCORD_STAGE_CHANNEL_TYPE,
      position: 0,
      permission_overwrites: [
        {
          id: SYNTHETIC_GUILD_ID,
          type: 0,
          deny: String(DISCORD_PERMISSION_VIEW_CHANNEL),
        },
      ],
    };
    const privateStageConnect = {
      id: PRIVATE_STAGE_CONNECT,
      type: DISCORD_STAGE_CHANNEL_TYPE,
      position: 0,
      permission_overwrites: [
        {
          id: SYNTHETIC_GUILD_ID,
          type: 0,
          deny: String(DISCORD_PERMISSION_CONNECT),
        },
      ],
    };
    const stageInPrivateCat = {
      id: STAGE_IN_PRIVATE_CAT,
      type: DISCORD_STAGE_CHANNEL_TYPE,
      position: 0,
      parent_id: PRIVATE_CATEGORY_ID,
    };
    const stageOverridingPrivateCat = {
      id: STAGE_OVERRIDING_PRIVATE_CAT,
      type: DISCORD_STAGE_CHANNEL_TYPE,
      position: 3,
      parent_id: PRIVATE_CATEGORY_ID,
      permission_overwrites: [
        {
          id: SYNTHETIC_GUILD_ID,
          type: 0,
          allow: String(DISCORD_PERMISSION_VIEW_CHANNEL),
          deny: '0',
        },
      ],
    };

    const channels = [
      normalVoice,
      publicStageB,
      publicStageA,
      privateStageView,
      privateStageConnect,
      privateCategory,
      stageInPrivateCat,
      stageOverridingPrivateCat,
    ];

    expect(isPublicStageChannel(normalVoice, SYNTHETIC_GUILD_ID)).toBe(false);
    expect(isPublicStageChannel(privateStageView, SYNTHETIC_GUILD_ID)).toBe(false);
    expect(isPublicStageChannel(privateStageConnect, SYNTHETIC_GUILD_ID)).toBe(false);
    expect(isPublicStageChannel(stageInPrivateCat, SYNTHETIC_GUILD_ID, privateCategory)).toBe(
      false,
    );
    expect(
      isPublicStageChannel(stageOverridingPrivateCat, SYNTHETIC_GUILD_ID, privateCategory),
    ).toBe(true);

    const selected = selectPublicStageChannelIds(channels, SYNTHETIC_GUILD_ID);
    expect(selected).toEqual([PUBLIC_STAGE_A, PUBLIC_STAGE_B, STAGE_OVERRIDING_PRIVATE_CAT]);
  });

  it('sanitizes stage topics and rejects mismatched guild or channel IDs', () => {
    expect(sanitizeStageTopic('  Ngobrol\u202E\u0007  malam   ini  ')).toBe('Ngobrol malam ini');
    expect(sanitizeStageTopic('\u0000\u200B   ')).toBeNull();
    expect(sanitizeStageTopic('a'.repeat(150))?.length).toBe(120);

    const validInstance = StageInstanceSchema.parse({
      id: '100000000000000991',
      guild_id: SYNTHETIC_GUILD_ID,
      channel_id: PUBLIC_STAGE_A,
      topic: 'Podcast malam',
      privacy_level: 2,
    });
    expect(buildStageStatusFromInstance(validInstance, SYNTHETIC_GUILD_ID, PUBLIC_STAGE_A)).toEqual(
      {
        active: true,
        topic: 'Podcast malam',
        channelId: PUBLIC_STAGE_A,
      },
    );
    expect(
      buildStageStatusFromInstance(validInstance, '100000000000000999', PUBLIC_STAGE_A),
    ).toBeNull();
    expect(
      buildStageStatusFromInstance(validInstance, SYNTHETIC_GUILD_ID, PUBLIC_STAGE_B),
    ).toBeNull();
  });
});

describe('Official Discord widget PNG styles and embed snippets (T-059 / A2)', () => {
  it('allows strictly the 5 official widget styles and rejects invalid or extra query params', () => {
    expect(DISCORD_WIDGET_STYLES).toEqual(['shield', 'banner1', 'banner2', 'banner3', 'banner4']);
    for (const style of DISCORD_WIDGET_STYLES) {
      expect(DiscordWidgetStyleSchema.parse(style)).toBe(style);
      expect(buildLocalWidgetImagePath(style)).toBe(`/api/widget-image?style=${style}`);
      expect(buildOfficialDiscordWidgetImageUrl(SYNTHETIC_GUILD_ID, style)).toBe(
        `https://discord.com/api/guilds/${SYNTHETIC_GUILD_ID}/widget.png?style=${style}`,
      );
    }

    expect(WidgetImageQuerySchema.parse({})).toEqual({ style: 'shield' });
    expect(() => DiscordWidgetStyleSchema.parse('banner5')).toThrow();
    expect(() => DiscordWidgetStyleSchema.parse('../widget.json')).toThrow();
    expect(() => WidgetImageQuerySchema.parse({ style: 'shield', extra: '1' })).toThrow();
  });

  it('builds safely escaped Markdown and HTML embed snippets and rejects non-HTTPS invite URLs', () => {
    const snippets = buildWidgetEmbedSnippets({
      guildId: SYNTHETIC_GUILD_ID,
      style: 'banner2',
      siteName: 'Barudak "Waluh" <Crew> [ID]',
      inviteUrl: 'https://discord.gg/SyntheticInvite',
    });

    expect(snippets.imageUrl).toBe(
      `https://discord.com/api/guilds/${SYNTHETIC_GUILD_ID}/widget.png?style=banner2`,
    );
    expect(snippets.markdown).toBe(
      `[![Barudak "Waluh" <Crew> ID Discord](https://discord.com/api/guilds/${SYNTHETIC_GUILD_ID}/widget.png?style=banner2)](https://discord.gg/SyntheticInvite)`,
    );
    expect(snippets.html).toContain('alt="Barudak &quot;Waluh&quot; &lt;Crew&gt; [ID] Discord"');
    expect(snippets.html).toContain('rel="noopener noreferrer"');

    expect(() =>
      buildWidgetEmbedSnippets({
        guildId: SYNTHETIC_GUILD_ID,
        style: 'shield',
        siteName: 'Barudak Waluh',
        inviteUrl: 'javascript:alert(1)',
      }),
    ).toThrow();
  });

  it('verifies PNG magic bytes strictly', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const htmlBytes = new TextEncoder().encode('<html>not a png</html>');
    expect(isPngMagicBytes(pngBytes)).toBe(true);
    expect(isPngMagicBytes(htmlBytes)).toBe(false);
    expect(isPngMagicBytes(new Uint8Array([0x89, 0x50]))).toBe(false);
  });

  it('keeps WidgetHelper free of inline styles/innerHTML and keeps CSP img-src strict', () => {
    const widgetHelperPath = join(process.cwd(), 'apps/web/src/islands/WidgetHelper.tsx');
    expect(existsSync(widgetHelperPath)).toBe(true);
    const source = readFileSync(widgetHelperPath, 'utf8');
    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(source).not.toContain('innerHTML');
    expect(source).not.toMatch(/\sstyle=/);

    // CSP img-src must never be weakened to allow discord.com directly.
    const imgSrcDirective = BASE_CSP.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('img-src '));
    expect(imgSrcDirective).toBeDefined();
    expect(imgSrcDirective).not.toContain('discord.com');
  });
});
