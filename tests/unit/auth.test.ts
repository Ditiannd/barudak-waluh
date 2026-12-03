import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETURN_PATH,
  buildDiscordUserAvatarUrl,
  resolveMemberRole,
  resolveSafeReturnPath,
} from '@barudak-waluh/shared';
import {
  computePkceS256Challenge,
  constantTimeEqual,
  hmacSha256Hex,
} from '../../apps/api/src/auth/sessions';

describe('OAuth2 PKCE and auth helpers (T-011 / SECURITY.md §4)', () => {
  it('computes RFC 7636 Appendix B S256 PKCE code_challenge accurately', async () => {
    // Official RFC 7636 Appendix B test vector.
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const expectedChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    expect(await computePkceS256Challenge(verifier)).toBe(expectedChallenge);
  });

  it('enforces a strict return_to path allow-list and blocks open redirects', () => {
    expect(resolveSafeReturnPath('/')).toBe('/');
    expect(resolveSafeReturnPath('/en')).toBe('/en');
    expect(resolveSafeReturnPath('/dashboard')).toBe('/dashboard');
    expect(resolveSafeReturnPath('/en/dashboard')).toBe('/en/dashboard');

    expect(resolveSafeReturnPath(undefined)).toBe(DEFAULT_RETURN_PATH);
    expect(resolveSafeReturnPath('https://evil.example/phish')).toBe(DEFAULT_RETURN_PATH);
    expect(resolveSafeReturnPath('//evil.example')).toBe(DEFAULT_RETURN_PATH);
    expect(resolveSafeReturnPath('/dashboard?next=https://evil.example')).toBe(DEFAULT_RETURN_PATH);
    expect(resolveSafeReturnPath('javascript:alert(1)')).toBe(DEFAULT_RETURN_PATH);
  });

  it('resolves highest role server-side from Discord role IDs and ignores TODO placeholders', () => {
    const roleIds = {
      owner: '100000000000000001',
      staff: '100000000000000002',
      customer: 'TODO',
      serverBot: 'TODO',
      memberOfTheWeek: 'TODO',
    };

    expect(resolveMemberRole(['100000000000000001', '100000000000000002'], true, roleIds)).toBe(
      'owner',
    );
    expect(resolveMemberRole(['100000000000000002'], true, roleIds)).toBe('staff');
    expect(resolveMemberRole(['999999999999999999'], true, roleIds)).toBe('member');
    expect(resolveMemberRole(['100000000000000001'], false, roleIds)).toBe('guest');
  });

  it('builds safe Discord CDN avatar URLs and performs keyed HMAC + constant-time equality', async () => {
    expect(buildDiscordUserAvatarUrl('100000000000000010', 'abcd1234')).toBe(
      'https://cdn.discordapp.com/avatars/100000000000000010/abcd1234.png?size=128',
    );
    expect(buildDiscordUserAvatarUrl('100000000000000010', 'a_beef1234')).toBe(
      'https://cdn.discordapp.com/avatars/100000000000000010/a_beef1234.gif?size=128',
    );
    expect(buildDiscordUserAvatarUrl('100000000000000010', '../evil')).toBeNull();

    const h1 = await hmacSha256Hex('pepper-a', 'session-token');
    const h2 = await hmacSha256Hex('pepper-b', 'session-token');
    expect(h1).toHaveLength(64);
    expect(h1).not.toBe(h2);
    expect(constantTimeEqual(h1, h1)).toBe(true);
    expect(constantTimeEqual(h1, h2)).toBe(false);
    expect(constantTimeEqual('', '')).toBe(false);
  });
});
