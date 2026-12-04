import { describe, expect, it } from 'vitest';
import {
  LFG_GAME_MAX_CHARS,
  LFG_NOTE_MAX_CHARS,
  buildLfgDiscordComponents,
  validateLfgText,
} from '@barudak-waluh/shared';

describe('Mabar finder pure validation & Discord buttons (TB-018 / BW-20)', () => {
  it('accepts clean game titles and notes and strips control/bidi chars', () => {
    expect(validateLfgText('  Valorant\u200B Ranked  ', LFG_GAME_MAX_CHARS)).toEqual({
      ok: true,
      value: 'Valorant Ranked',
    });
    expect(validateLfgText('', LFG_NOTE_MAX_CHARS, { allowEmpty: true })).toEqual({
      ok: true,
      value: '',
    });
  });

  it('rejects links, mentions, profanity, and over-length strings', () => {
    expect(validateLfgText('Join https://evil.example now', LFG_NOTE_MAX_CHARS)).toEqual({
      ok: false,
      reason: 'contains_link',
    });
    expect(validateLfgText('discord.gg/abc123', LFG_NOTE_MAX_CHARS)).toEqual({
      ok: false,
      reason: 'contains_link',
    });
    expect(validateLfgText('Ayo @everyone main', LFG_NOTE_MAX_CHARS)).toEqual({
      ok: false,
      reason: 'contains_mention',
    });
    expect(validateLfgText('Main santai jangan anjing', LFG_NOTE_MAX_CHARS)).toEqual({
      ok: false,
      reason: 'profanity',
    });
    expect(validateLfgText('a'.repeat(41), LFG_GAME_MAX_CHARS)).toEqual({
      ok: false,
      reason: 'too_long',
    });
  });

  it('builds Discord Join and Leave button components with deterministic custom_ids', () => {
    const rows = buildLfgDiscordComponents(42);
    expect(rows).toHaveLength(1);
    expect(rows[0].components[0].custom_id).toBe('mabar:join:42');
    expect(rows[0].components[1].custom_id).toBe('mabar:leave:42');
  });
});
