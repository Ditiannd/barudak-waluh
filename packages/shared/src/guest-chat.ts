import { z } from './zod-setup';
import { compareSnowflakes, isHiddenBot } from './widget';

export const GUEST_NICKNAME_MIN = 3;
export const GUEST_NICKNAME_MAX = 20;
export const GUEST_MESSAGE_MAX_DEFAULT = 200;
export const GUEST_RETENTION_SECONDS = 7 * 24 * 60 * 60;

/** Tightened R1/R2 guest chat limits until Staff dashboard ships in R3 (WORKFLOW.md, BARUDAK-WALUH.md §4). */
export const GUEST_R1_COOLDOWN_SECONDS = 10;
export const GUEST_R1_DAILY_LIMIT = 10;
export const GUEST_IP_PER_MINUTE_LIMIT = 5;
export const GUEST_THREAD_CACHE_SECONDS = 4;
export const GUEST_THREAD_MAX_MESSAGES = 30;
export const GUEST_POLL_MAX_PER_SESSION = 120;
export const GUEST_POLL_IDLE_STOP_MS = 15 * 60 * 1000;

export const GUEST_PREFIX = 'Tamu · ';
export const ANON_MEMBER_PREFIX = 'Penghuni · ';

export const RESERVED_GUEST_WORDS = [
  'owner',
  'staff',
  'admin',
  'mod',
  'bot',
  'everyone',
  'here',
  'server',
] as const;

/** Baseline Indonesian & English profanity filter list (extended via config.guestChat.profanityWords). */
export const DEFAULT_PROFANITY_LIST = [
  'anjing',
  'anjir',
  'asu',
  'bangsat',
  'bajingan',
  'bego',
  'brengsek',
  'goblok',
  'jancok',
  'kampret',
  'kontol',
  'memek',
  'ngentot',
  'pepek',
  'perek',
  'tai',
  'tolol',
  'bitch',
  'fuck',
  'shit',
  'asshole',
  'bastard',
  'cunt',
  'slut',
  'whore',
  'nigger',
  'faggot',
] as const;

const ANON_MEMBER_COLORS = [
  'Merah',
  'Jingga',
  'Kuning',
  'Hijau',
  'Biru',
  'Ungu',
  'Senja',
  'Kopi',
] as const;

const URL_OR_LINK_RE =
  /(?:https?:\/\/|www\.|discord\.gg\/|discord(?:app)?\.com\/invite\/|t\.me\/|(?:^|[\s(])[a-z0-9-]{2,}\.(?:com|net|org|gg|io|id|xyz|app|me|ly|co|tv|cc)(?:\/|\b))/i;
const MENTION_SYNTAX_RE = /@(?:everyone|here)\b|<[@#][!&]?\d+>|@\S{2,}/i;
const SAFE_NICKNAME_RE = /^[A-Za-z0-9 ]{3,20}$/;

/** Normalizes untrusted text with NFKC, strips control/bidi characters, and collapses whitespace. */
export function normalizeGuestText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildProfanityRegex(extraWords: readonly string[] = []): RegExp {
  const combined = [...DEFAULT_PROFANITY_LIST, ...extraWords]
    .map((word) => normalizeGuestText(word).toLowerCase())
    .filter((word) => word.length >= 2)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`\\b(?:${combined.join('|')})\\b`, 'i');
}

function containsReservedWord(compactLower: string): boolean {
  const leetNormalized = compactLower
    .replaceAll('0', 'o')
    .replaceAll('1', 'i')
    .replaceAll('3', 'e')
    .replaceAll('4', 'a')
    .replaceAll('5', 's')
    .replaceAll('7', 't');

  return RESERVED_GUEST_WORDS.some(
    (reserved) => compactLower.includes(reserved) || leetNormalized.includes(reserved),
  );
}

export type NicknameValidationResult =
  | { ok: true; nickname: string }
  | {
      ok: false;
      reason: 'invalid_chars' | 'too_short' | 'too_long' | 'reserved_word' | 'profanity_blocked';
    };

/** Validates a guest nickname (3–20 letters/digits/spaces, blocking reserved & profane words). */
export function validateGuestNickname(
  raw: string,
  extraProfanity: readonly string[] = [],
): NicknameValidationResult {
  const normalized = normalizeGuestText(raw);
  if (normalized.length < GUEST_NICKNAME_MIN) {
    return { ok: false, reason: 'too_short' };
  }
  if (normalized.length > GUEST_NICKNAME_MAX) {
    return { ok: false, reason: 'too_long' };
  }
  if (!SAFE_NICKNAME_RE.test(normalized)) {
    return { ok: false, reason: 'invalid_chars' };
  }

  const compact = normalized.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (containsReservedWord(compact)) {
    return { ok: false, reason: 'reserved_word' };
  }

  const profanityRe = buildProfanityRegex(extraProfanity);
  if (profanityRe.test(normalized) || profanityRe.test(compact)) {
    return { ok: false, reason: 'profanity_blocked' };
  }

  return { ok: true, nickname: normalized };
}

export type GuestMessageValidationResult =
  | { ok: true; content: string }
  | {
      ok: false;
      reason: 'empty' | 'too_long' | 'link_blocked' | 'mention_blocked' | 'profanity_blocked';
    };

/** Validates a guest message against length limits, URLs/links, mentions, and profanity. */
export function validateGuestMessage(
  raw: string,
  options: { maxChars?: number | undefined; extraProfanity?: readonly string[] | undefined } = {},
): GuestMessageValidationResult {
  const maxChars = options.maxChars ?? GUEST_MESSAGE_MAX_DEFAULT;
  const content = normalizeGuestText(raw);
  if (content.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (content.length > maxChars) {
    return { ok: false, reason: 'too_long' };
  }
  if (MENTION_SYNTAX_RE.test(content)) {
    return { ok: false, reason: 'mention_blocked' };
  }
  if (URL_OR_LINK_RE.test(content)) {
    return { ok: false, reason: 'link_blocked' };
  }
  const profanityRe = buildProfanityRegex(options.extraProfanity);
  if (profanityRe.test(content)) {
    return { ok: false, reason: 'profanity_blocked' };
  }
  return { ok: true, content };
}

export const GuestSessionRequestSchema = z
  .object({
    nickname: z.string().min(1).max(64),
    turnstileToken: z.string().trim().min(1).max(2048),
  })
  .strict();

export const GuestMessageRequestSchema = z
  .object({
    content: z.string().min(1).max(500),
  })
  .strict();

export const GuestThreadMessageSchema = z.object({
  id: z.string().regex(/^\d{17,20}$/),
  authorName: z.string().min(1),
  authorKind: z.enum(['guest', 'owner', 'staff', 'member']),
  content: z.string().min(1),
  createdAt: z.string().min(1),
});

export type GuestThreadMessage = z.infer<typeof GuestThreadMessageSchema>;

export const GuestThreadResponseSchema = z.object({
  closed: z.boolean(),
  messages: z.array(GuestThreadMessageSchema),
  updatedAt: z.string().min(1),
  stale: z.boolean(),
});

export type GuestThreadResponse = z.infer<typeof GuestThreadResponseSchema>;

export const DiscordChannelMessageSchema = z.object({
  id: z.string().regex(/^\d{17,20}$/),
  content: z.string().default(''),
  timestamp: z.string().min(1),
  webhook_id: z.string().nullable().optional(),
  author: z.object({
    id: z.string().min(1),
    username: z.string().min(1),
    global_name: z.string().nullable().optional(),
    bot: z.boolean().optional(),
  }),
});

export const DiscordChannelMessagesListSchema = z.array(DiscordChannelMessageSchema);

export interface GuestPollInput {
  hidden: boolean;
  pollsUsed: number;
  msSinceTyped: number;
  msSinceInteraction: number;
}

/**
 * Adaptive polling schedule for Tanya dulu (`docs/BARUDAK-WALUH.md` §4):
 * - stop when tab is hidden, >= 120 polls reached, or idle >= 15 min
 * - 4 s while guest typed within last 60 s
 * - 10 s within 3 min of interaction
 * - 30 s otherwise
 */
export function computeGuestPollDelayMs(input: GuestPollInput): number | null {
  if (
    input.hidden ||
    input.pollsUsed >= GUEST_POLL_MAX_PER_SESSION ||
    input.msSinceInteraction >= GUEST_POLL_IDLE_STOP_MS
  ) {
    return null;
  }
  if (input.msSinceTyped < 60_000) {
    return 4_000;
  }
  if (input.msSinceInteraction < 3 * 60 * 1000) {
    return 10_000;
  }
  return 30_000;
}

function deterministicAnonName(userId: string): string {
  let acc = 0;
  for (let i = 0; i < userId.length; i += 1) {
    acc = (acc * 31 + userId.charCodeAt(i)) >>> 0;
  }
  const color = ANON_MEMBER_COLORS[acc % ANON_MEMBER_COLORS.length] ?? ANON_MEMBER_COLORS[0];
  return `${ANON_MEMBER_PREFIX}${color}`;
}

export interface GuestBubbleRoleLabels {
  guest: string;
  owner: string;
  staff: string;
  member: string;
}

function stripLeadingRolePrefix(rawName: string, prefixes: readonly string[]): string {
  let name = normalizeGuestText(rawName);
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const prefix of prefixes) {
      const normalizedPrefix = normalizeGuestText(prefix).toLowerCase();
      if (!normalizedPrefix) {
        continue;
      }
      const prefixLen = normalizedPrefix.length;
      const head = name.slice(0, prefixLen).toLowerCase();
      const nextChar = name.charAt(prefixLen);
      if (head === normalizedPrefix && (nextChar === '' || nextChar === ' ')) {
        name = name.slice(prefixLen).trim();
        stripped = true;
        break;
      }
    }
  }
  return name;
}

/**
 * Formats a guest chat bubble author label without duplicating role prefixes
 * already embedded by webhook usernames (`Tamu · ...`) or anonymous member labels (`Penghuni · ...`).
 */
export function formatGuestBubbleAuthor(
  msg: Pick<GuestThreadMessage, 'authorKind' | 'authorName'>,
  labels: GuestBubbleRoleLabels,
): string {
  if (msg.authorKind === 'guest') {
    const cleanName = stripLeadingRolePrefix(msg.authorName, [GUEST_PREFIX, `${labels.guest} ·`]);
    return cleanName ? `${labels.guest} · ${cleanName}` : labels.guest;
  }
  if (msg.authorKind === 'owner') {
    return `${labels.member} · ${labels.owner}`;
  }
  if (msg.authorKind === 'staff') {
    return `${labels.member} · ${labels.staff}`;
  }
  const cleanName = stripLeadingRolePrefix(msg.authorName, [
    ANON_MEMBER_PREFIX,
    `${labels.member} ·`,
  ]);
  return cleanName ? `${labels.member} · ${cleanName}` : labels.member;
}

function stripRemoteDisplayText(raw: string): string {
  return normalizeGuestText(raw)
    .replace(/<[@#][!&]?\d{17,20}>/g, '')
    .replace(/@(everyone|here)\b/gi, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface TransformGuestThreadOptions {
  hiddenMembers: readonly string[];
  ownerIds?: readonly string[] | undefined;
  staffIds?: readonly string[] | undefined;
  anonUserIds?: ReadonlySet<string> | undefined;
}

/**
 * Validates raw Discord lobby messages, hides automated server bots while preserving
 * `Tamu ·` webhook relays, anonymizes opted-out members, strips mentions/links,
 * and returns up to 30 messages sorted oldest -> newest.
 */
export function transformGuestThreadMessages(
  raw: unknown,
  options: TransformGuestThreadOptions,
): GuestThreadMessage[] {
  const parsed = DiscordChannelMessagesListSchema.parse(raw);
  const ownerSet = new Set(options.ownerIds ?? []);
  const staffSet = new Set(options.staffIds ?? []);
  const anonSet = options.anonUserIds ?? new Set<string>();

  const filtered = parsed
    .filter((msg) => {
      const isGuestWebhook =
        Boolean(msg.webhook_id) && msg.author.username.startsWith(GUEST_PREFIX);
      if (isGuestWebhook) {
        return true;
      }
      if (msg.author.bot) {
        return false;
      }
      return !isHiddenBot(msg.author.username, options.hiddenMembers);
    })
    .map((msg): GuestThreadMessage | null => {
      const cleaned = stripRemoteDisplayText(msg.content);
      if (!cleaned) {
        return null;
      }

      const isGuestWebhook =
        Boolean(msg.webhook_id) && msg.author.username.startsWith(GUEST_PREFIX);
      if (isGuestWebhook) {
        return {
          id: msg.id,
          authorName: normalizeGuestText(msg.author.username),
          authorKind: 'guest',
          content: cleaned,
          createdAt: msg.timestamp,
        };
      }

      const authorKind: GuestThreadMessage['authorKind'] = ownerSet.has(msg.author.id)
        ? 'owner'
        : staffSet.has(msg.author.id)
          ? 'staff'
          : 'member';

      const displayName = anonSet.has(msg.author.id)
        ? deterministicAnonName(msg.author.id)
        : normalizeGuestText(msg.author.global_name || msg.author.username);

      return {
        id: msg.id,
        authorName: displayName,
        authorKind,
        content: cleaned,
        createdAt: msg.timestamp,
      };
    })
    .filter((entry): entry is GuestThreadMessage => entry !== null);

  return filtered.sort((a, b) => compareSnowflakes(a.id, b.id)).slice(-GUEST_THREAD_MAX_MESSAGES);
}
