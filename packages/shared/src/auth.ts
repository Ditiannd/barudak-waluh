import { z } from './zod-setup';
import type { HubConfig } from './config';

export const DISCORD_OAUTH_ISSUER = 'https://discord.com';
export const DISCORD_OAUTH_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
export const DISCORD_OAUTH_MINIMAL_SCOPES = ['identify', 'guilds.members.read'] as const;

/** OAuth state TTL: 10 minutes (docs/SECURITY.md §4.1). */
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

/** Fresh login window for dangerous actions: 30 minutes (docs/SECURITY.md §4.2). */
export const FRESH_LOGIN_MAX_AGE_SECONDS = 30 * 60;

/** Allow-list of relative same-origin post-login redirect paths (docs/SECURITY.md §4.1 #9). */
export const ALLOWED_RETURN_PATHS = new Set<string>(['/', '/en', '/dashboard', '/en/dashboard']);
export const DEFAULT_RETURN_PATH = '/dashboard';

export const AuthRoleSchema = z.enum(['owner', 'staff', 'member', 'guest']);
export type AuthRole = z.infer<typeof AuthRoleSchema>;

/** Role-based idle and absolute session lifetimes in seconds (docs/SECURITY.md §4.2). */
export const SESSION_LIFETIMES_SECONDS: Readonly<
  Record<AuthRole, { idle: number; absolute: number }>
> = {
  owner: { idle: 60 * 60, absolute: 8 * 60 * 60 },
  staff: { idle: 2 * 60 * 60, absolute: 12 * 60 * 60 },
  member: { idle: 7 * 24 * 60 * 60, absolute: 30 * 24 * 60 * 60 },
  guest: { idle: 7 * 24 * 60 * 60, absolute: 30 * 24 * 60 * 60 },
};

const SNOWFLAKE_RE = /^\d{17,20}$/;

export const DiscordTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().min(1),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string(),
});

export type DiscordTokenResponse = z.infer<typeof DiscordTokenResponseSchema>;

export const DiscordOAuthUserSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  username: z.string().min(1),
  global_name: z.string().nullable().optional(),
  avatar: z.string().nullable().optional(),
});

export type DiscordOAuthUser = z.infer<typeof DiscordOAuthUserSchema>;

export const DiscordGuildMemberMeSchema = z.object({
  user: DiscordOAuthUserSchema.optional(),
  nick: z.string().nullable().optional(),
  avatar: z.string().nullable().optional(),
  roles: z.array(z.string().regex(SNOWFLAKE_RE)).default([]),
  joined_at: z.string().nullable().optional(),
  premium_since: z.string().nullable().optional(),
});

export type DiscordGuildMemberMe = z.infer<typeof DiscordGuildMemberMeSchema>;

export const AuthMeUserSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  username: z.string().min(1),
  displayName: z.string().min(1),
  avatarUrl: z.string().url().nullable(),
  role: AuthRoleSchema,
  roles: z.array(z.string().regex(SNOWFLAKE_RE)),
  isMember: z.boolean(),
  joinedAt: z.string().nullable(),
  boostingSince: z.string().nullable(),
});

export type AuthMeUser = z.infer<typeof AuthMeUserSchema>;

export const AuthMeResponseSchema = z.object({
  user: AuthMeUserSchema,
  csrfToken: z.string().min(1),
  sessionCreatedAt: z.string().datetime(),
});

export type AuthMeResponse = z.infer<typeof AuthMeResponseSchema>;

/**
 * Resolves a requested post-login redirect path strictly against ALLOWED_RETURN_PATHS.
 * Rejects protocol-relative URLs, external origins, query tricks, and unknown paths.
 */
export function resolveSafeReturnPath(raw: string | null | undefined): string {
  if (!raw) {
    return DEFAULT_RETURN_PATH;
  }
  const trimmed = raw.trim();
  if (ALLOWED_RETURN_PATHS.has(trimmed)) {
    return trimmed;
  }
  return DEFAULT_RETURN_PATH;
}

/**
 * Resolves the highest application role server-side from Discord guild role IDs.
 * Never trusts client-supplied roles or display names (AGENTS.md R4, SECURITY.md §5).
 */
export function resolveMemberRole(
  userRoleIds: readonly string[],
  isGuildMember: boolean,
  configuredRoleIds: HubConfig['discord']['roleIds'],
): AuthRole {
  if (!isGuildMember) {
    return 'guest';
  }
  const roleSet = new Set(userRoleIds);
  if (
    configuredRoleIds.owner &&
    SNOWFLAKE_RE.test(configuredRoleIds.owner) &&
    roleSet.has(configuredRoleIds.owner)
  ) {
    return 'owner';
  }
  if (
    configuredRoleIds.staff &&
    SNOWFLAKE_RE.test(configuredRoleIds.staff) &&
    roleSet.has(configuredRoleIds.staff)
  ) {
    return 'staff';
  }
  return 'member';
}

/** Builds a safe Discord CDN avatar URL from a validated snowflake ID and avatar hash. */
export function buildDiscordUserAvatarUrl(
  userId: string,
  avatarHash: string | null | undefined,
): string | null {
  if (!avatarHash || !/^[a-zA-Z0-9_-]{4,64}$/.test(avatarHash)) {
    return null;
  }
  const ext = avatarHash.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${userId}/${avatarHash}.${ext}?size=128`;
}
