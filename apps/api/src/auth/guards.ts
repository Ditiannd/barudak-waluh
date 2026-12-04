import type { AuthMeUser, AuthRole, HubConfig } from '@barudak-waluh/shared';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { fetchLiveMemberProfile } from './oauth';
import {
  assertSameOriginAndCsrf,
  isSessionFresh,
  resolveAuthenticatedSession,
  type SessionRecord,
} from './sessions';

export const ROLE_RANK: Readonly<Record<AuthRole, number>> = {
  guest: 0,
  member: 1,
  staff: 2,
  owner: 3,
};

export type ModerationActionKind = 'timeout' | 'kick' | 'ban' | 'unban';

export interface RequireAuthorizedUserOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  appVersion: string;
  minimumRole: AuthRole;
  /** Defaults to true for non-GET/HEAD/OPTIONS requests. */
  requireCsrf?: boolean | undefined;
  /** Requires a session created within the last 30 minutes (SECURITY.md §4.2). */
  requireFreshLogin?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

export interface AuthorizedContext {
  session: SessionRecord;
  user: AuthMeUser;
}

async function logRoleDenialSafe(
  db: D1Database | undefined,
  userId: string,
  detail: Record<string, unknown>,
  now: number,
): Promise<void> {
  try {
    await recordSecurityEvent({
      db,
      kind: 'role_check_denied',
      userId,
      detail,
      nowSeconds: () => now,
    });
  } catch {
    // Telemetry errors must never weaken authorization denial.
  }
}

/**
 * Centralized server-side authorization gate (`docs/SECURITY.md` §5):
 * Verifies opaque D1 session, enforces Origin + CSRF on writes, reads live Discord roles
 * (max 60 s D1 cache, never trusting client headers), checks minimum role, and enforces
 * fresh login (< 30 min) for dangerous actions.
 */
export async function requireAuthorizedUser(
  options: RequireAuthorizedUserOptions,
): Promise<AuthorizedContext> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const rawPepper = options.env.SESSION_PEPPER;
  if (typeof rawPepper !== 'string' || rawPepper.trim().length === 0) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication service is not configured',
    });
  }
  const pepper = rawPepper.trim();

  const session = await resolveAuthenticatedSession(options.request, {
    db: options.db,
    pepper,
    environment: options.environment,
    nowSeconds: now,
  });
  if (!session) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required',
    });
  }

  const method = options.request.method.toUpperCase();
  const shouldCheckCsrf =
    options.requireCsrf ?? (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS');
  if (shouldCheckCsrf) {
    assertSameOriginAndCsrf(options.request, session, options.config.site.url, options.environment);
  }

  const user = await fetchLiveMemberProfile({
    userId: session.userId,
    config: options.config,
    botToken:
      typeof options.env.DISCORD_BOT_TOKEN === 'string' ? options.env.DISCORD_BOT_TOKEN : undefined,
    db: options.db,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  if (ROLE_RANK[user.role] < ROLE_RANK[options.minimumRole]) {
    await logRoleDenialSafe(
      options.db,
      user.id,
      {
        path: new URL(options.request.url).pathname,
        actualRole: user.role,
        requiredRole: options.minimumRole,
      },
      now,
    );
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Insufficient permissions',
    });
  }

  if (options.requireFreshLogin && !isSessionFresh(session, now)) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Fresh login required for this action',
    });
  }

  return { session, user };
}

/**
 * Enforces strict per-user resource ownership to prevent IDOR (`docs/SECURITY.md` §5).
 * Compares Discord user ID snowflake strings only (never display names or numeric IDs).
 */
export function assertResourceOwnership(actorUserId: string, resourceOwnerId: string): void {
  if (!actorUserId || !resourceOwnerId || actorUserId !== resourceOwnerId) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Access denied',
    });
  }
}

export interface AssertCanModerateOptions {
  actor: Pick<AuthMeUser, 'id' | 'role'>;
  targetUserId: string;
  targetRole: AuthRole;
  action: ModerationActionKind;
  staffCanBan: boolean;
  db?: D1Database | undefined;
  nowSeconds?: (() => number) | undefined;
}

/**
 * Enforces Discord moderation role hierarchy (`docs/SECURITY.md` §5):
 * Blocks self-actions, staff-on-owner, acting on equal or higher roles, and bans by staff
 * unless `staffCanBan` is explicitly enabled. Logs every denial to `security_events`.
 */
export async function assertCanModerateTarget(options: AssertCanModerateOptions): Promise<void> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const deny = async (reason: string): Promise<never> => {
    await logRoleDenialSafe(
      options.db,
      options.actor.id,
      {
        reason,
        action: options.action,
        actorRole: options.actor.role,
        targetRole: options.targetRole,
      },
      now,
    );
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Moderation action is not permitted',
    });
  };

  if (ROLE_RANK[options.actor.role] < ROLE_RANK.staff) {
    await deny('actor_not_staff');
  }
  if (options.actor.id === options.targetUserId) {
    await deny('cannot_act_on_self');
  }
  if (options.targetRole === 'owner') {
    await deny('cannot_act_on_owner');
  }
  if (ROLE_RANK[options.targetRole] >= ROLE_RANK[options.actor.role]) {
    await deny('target_equal_or_higher_role');
  }
  if (
    (options.action === 'ban' || options.action === 'unban') &&
    options.actor.role !== 'owner' &&
    !options.staffCanBan
  ) {
    await deny('staff_ban_disabled');
  }
}
