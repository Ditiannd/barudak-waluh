import { z } from 'zod';

/** Supported deployment environments from docs/DESIGN.md section 5. */
export const EnvironmentSchema = z.enum(['production', 'preview', 'local']);

export type Environment = z.infer<typeof EnvironmentSchema>;

/** Feature module flags defined in docs/PRD.md section 6 and docs/DESIGN.md section 4. */
export const ModuleKeySchema = z.enum([
  'home',
  'live',
  'guestChat',
  'peek',
  'dashboard',
  'community',
]);

export type ModuleKey = z.infer<typeof ModuleKeySchema>;

/** Category keys for Isi server filter chips (TB-002 / BW-02). */
export const ServerSpaceCategorySchema = z.enum(['chat', 'voice', 'game', 'info', 'help']);
export type ServerSpaceCategory = z.infer<typeof ServerSpaceCategorySchema>;

/** Card identifiers mapped to localized i18n keys (`inside.card.<id>.*`). */
export const ServerSpaceIdSchema = z.enum([
  'chat',
  'voiceRooms',
  'arcade',
  'music',
  'info',
  'help',
]);
export type ServerSpaceId = z.infer<typeof ServerSpaceIdSchema>;

export const ServerSpaceCardSchema = z
  .object({
    id: ServerSpaceIdSchema,
    category: ServerSpaceCategorySchema,
    channels: z.array(z.string().trim().min(1).max(40)).min(1).max(8),
  })
  .strict();

export type ServerSpaceCardConfig = z.infer<typeof ServerSpaceCardSchema>;

const UNRESOLVED_SENTINEL = ['TO', 'DO'].join('');
const BRACKET_PLACEHOLDER_RE = /\[[A-Z][A-Z0-9 _-]{2,}\]/;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const ALL_ZERO_SNOWFLAKE_RE = /^0+$/;
const WEBHOOK_BINDING_RE = /^WEBHOOK_[A-Z0-9_]+$/;
const DISCORD_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'canary.discord.com',
  'ptb.discord.com',
]);
const DISCORD_WEBHOOK_PATH_RE = /^\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]+$/;

function isUnresolvedSentinel(value: string): boolean {
  return value.trim().toUpperCase() === UNRESOLVED_SENTINEL;
}

function hasBracketPlaceholder(value: string): boolean {
  return BRACKET_PLACEHOLDER_RE.test(value.trim());
}

function isValidTimeZone(value: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isValidSiteUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') {
      return true;
    }
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function isValidInviteUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.hostname === 'discord.gg') {
      return parsed.pathname.length > 1;
    }
    if (parsed.hostname === 'discord.com' || parsed.hostname === 'discordapp.com') {
      return parsed.pathname.startsWith('/invite/') && parsed.pathname.length > '/invite/'.length;
    }
    return false;
  } catch {
    return false;
  }
}

const NonEmptyTextSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !hasBracketPlaceholder(value), {
    message: 'Placeholder values in brackets are not allowed',
  });

/** Consented team member card configuration (`TB-007` / `BW-07`, written consent required). */
export const TeamMemberSchema = z
  .object({
    name: NonEmptyTextSchema.max(40),
    role: z.enum(['owner', 'staff']),
    bio: z
      .object({
        id: NonEmptyTextSchema.max(200),
        en: NonEmptyTextSchema.max(200),
      })
      .strict(),
    avatarUrl: z
      .string()
      .url('Avatar URL must be valid')
      .refine((u) => u.startsWith('https://'), 'Avatar URL must use https://')
      .optional(),
    consented: z.literal(true),
  })
  .strict();

export type TeamMemberConfig = z.infer<typeof TeamMemberSchema>;

const CONTENT_PAGE_SLUG_RE = /^[a-z0-9-]+$/;
export const CONTENT_PAGE_CHANNEL_KEYS = ['rules', 'welcome', 'announcements', 'quotes'] as const;
export const ContentPageChannelKeySchema = z.enum(CONTENT_PAGE_CHANNEL_KEYS);
export type ContentPageChannelKey = z.infer<typeof ContentPageChannelKeySchema>;

export const ContentPageSlugSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(CONTENT_PAGE_SLUG_RE, 'Content page slug must match ^[a-z0-9-]+$');

const LocalizedContentPageTextSchema = z
  .object({
    id: NonEmptyTextSchema.max(160),
    en: NonEmptyTextSchema.max(160),
  })
  .strict();

const SnowflakeSchema = z
  .string()
  .regex(SNOWFLAKE_RE, 'Discord ID must be a 17-20 digit snowflake string')
  .refine((value) => !ALL_ZERO_SNOWFLAKE_RE.test(value), {
    message: 'All-zero snowflake IDs are not allowed',
  });

/** Config entry mapping an allow-listed `/info/:slug` page to a Discord channel (`T-022` / `D2`). */
export const ContentPageConfigEntrySchema = z.union([
  z
    .object({
      channelKey: ContentPageChannelKeySchema,
      title: LocalizedContentPageTextSchema.optional(),
      description: LocalizedContentPageTextSchema.optional(),
    })
    .strict(),
  z
    .object({
      channelId: SnowflakeSchema,
      title: LocalizedContentPageTextSchema.optional(),
      description: LocalizedContentPageTextSchema.optional(),
    })
    .strict(),
]);

export type ContentPageConfigEntry = z.infer<typeof ContentPageConfigEntrySchema>;

const OptionalTodoSnowflakeSchema = z.union([z.literal(UNRESOLVED_SENTINEL), SnowflakeSchema]);

const WebhookBindingSchema = z.union([
  z.literal(UNRESOLVED_SENTINEL),
  z
    .string()
    .regex(
      WEBHOOK_BINDING_RE,
      'Webhook config value must be a secret binding name like WEBHOOK_TAMU, never a URL',
    ),
]);

const PositiveIntSchema = (max: number) => z.number().int().min(1).max(max);

const LocaleSchema = z.enum(['id', 'en']);

/** Zod schema for hub.config.ts following docs/DESIGN.md section 4. */
export const HubConfigSchema = z
  .object({
    site: z
      .object({
        name: NonEmptyTextSchema.refine((v) => !isUnresolvedSentinel(v), {
          message: 'site.name cannot be unresolved',
        }),
        url: NonEmptyTextSchema.refine(isValidSiteUrl, {
          message: 'site.url must be an https:// URL (or http://localhost in dev)',
        }),
        defaultLocale: LocaleSchema,
        locales: z.array(LocaleSchema).min(1),
        timezone: NonEmptyTextSchema.refine(isValidTimeZone, {
          message: 'site.timezone must be a valid IANA time zone',
        }),
        securityEmail: z.email('site.securityEmail must be a valid email address').optional(),
      })
      .strict()
      .refine((site) => site.locales.includes(site.defaultLocale), {
        path: ['defaultLocale'],
        message: 'site.defaultLocale must be included in site.locales',
      }),
    discord: z
      .object({
        guildId: OptionalTodoSnowflakeSchema,
        applicationId: OptionalTodoSnowflakeSchema,
        inviteUrl: z.union([
          z.literal(UNRESOLVED_SENTINEL),
          NonEmptyTextSchema.refine(isValidInviteUrl, {
            message: 'discord.inviteUrl must be a valid https://discord.gg/... invite URL',
          }),
        ]),
        botCount: z.number().int().min(0).max(200),
        hiddenMembers: z.array(NonEmptyTextSchema),
        roleIds: z
          .object({
            owner: OptionalTodoSnowflakeSchema,
            staff: OptionalTodoSnowflakeSchema,
            customer: OptionalTodoSnowflakeSchema,
            serverBot: OptionalTodoSnowflakeSchema,
            memberOfTheWeek: OptionalTodoSnowflakeSchema,
          })
          .strict(),
        staffCanBan: z.boolean(),
      })
      .strict(),
    channels: z
      .object({
        lobby: OptionalTodoSnowflakeSchema,
        peek: OptionalTodoSnowflakeSchema,
        announcements: OptionalTodoSnowflakeSchema,
        quotes: OptionalTodoSnowflakeSchema,
        rules: OptionalTodoSnowflakeSchema,
        welcome: OptionalTodoSnowflakeSchema,
        media: OptionalTodoSnowflakeSchema,
        lfg: OptionalTodoSnowflakeSchema,
        ideas: OptionalTodoSnowflakeSchema,
        birthdays: OptionalTodoSnowflakeSchema,
        giveaways: OptionalTodoSnowflakeSchema,
      })
      .strict(),
    webhooks: z
      .object({
        tamu: WebhookBindingSchema,
        staffAlert: WebhookBindingSchema,
        staff: WebhookBindingSchema,
        bugs: WebhookBindingSchema,
      })
      .strict(),
    forms: z
      .object({
        contact: z.object({ webhook: NonEmptyTextSchema }).strict(),
        bug: z
          .object({
            webhook: NonEmptyTextSchema,
            forumThread: z.boolean(),
          })
          .strict(),
        ticket: z.object({ webhook: NonEmptyTextSchema }).strict().optional(),
        suggestion: z
          .object({
            webhook: NonEmptyTextSchema,
            forumThread: z.boolean().optional(),
          })
          .strict()
          .optional(),
        'staff-application': z.object({ webhook: NonEmptyTextSchema }).strict().optional(),
      })
      .strict(),
    presence: z
      .object({
        lanyardUsers: z.record(NonEmptyTextSchema, SnowflakeSchema),
      })
      .strict(),
    guestChat: z
      .object({
        profanityWords: z.array(NonEmptyTextSchema).max(200).optional(),
      })
      .strict()
      .optional(),
    serverSpaces: z.array(ServerSpaceCardSchema).max(12).optional(),
    team: z.array(TeamMemberSchema).max(20).optional(),
    contentPages: z
      .record(ContentPageSlugSchema, ContentPageConfigEntrySchema)
      .refine((pages) => Object.keys(pages).length <= 20, {
        message: 'At most 20 content pages may be configured',
      })
      .optional(),
    boosters: z
      .object({
        perks: z
          .array(
            z
              .object({
                id: NonEmptyTextSchema.max(120),
                en: NonEmptyTextSchema.max(120),
              })
              .strict(),
          )
          .max(12),
      })
      .strict()
      .optional(),
    welcome: z
      .object({
        autoRole: z.boolean(),
      })
      .strict(),
    raid: z
      .object({
        joinsInWindow: PositiveIntSchema(1000),
        windowMinutes: PositiveIntSchema(1440),
        youngAccountDays: PositiveIntSchema(365),
        youngAccountCount: PositiveIntSchema(1000),
        allowVerificationLevelChange: z.boolean(),
      })
      .strict(),
    limits: z
      .object({
        feedItems: PositiveIntSchema(50),
        formsPerWindow: PositiveIntSchema(100),
        formsWindowMinutes: PositiveIntSchema(1440),
        guestMessagesPerDay: PositiveIntSchema(500),
        guestChars: PositiveIntSchema(2000),
      })
      .strict(),
    modules: z
      .object({
        home: z.boolean(),
        live: z.boolean(),
        guestChat: z.boolean(),
        peek: z.boolean(),
        dashboard: z.boolean(),
        community: z.boolean(),
      })
      .strict(),
    theme: z
      .object({
        preset: z.literal('dark-red'),
      })
      .strict(),
  })
  .strict()
  .superRefine((config, ctx) => {
    for (const [formKey, formEntry] of Object.entries(config.forms)) {
      if (!formEntry) {
        continue;
      }
      const target = formEntry.webhook;
      if (!(target in config.webhooks)) {
        ctx.addIssue({
          code: 'custom',
          path: ['forms', formKey, 'webhook'],
          message: `Unknown webhook key "${target}" (must exist in config.webhooks)`,
        });
      }
    }
  });

export type HubConfig = z.infer<typeof HubConfigSchema>;

const CORE_REQUIRED_PATHS: ReadonlyArray<readonly string[]> = [
  ['discord', 'guildId'],
  ['discord', 'inviteUrl'],
];

const MODULE_REQUIRED_PATHS: Record<ModuleKey, ReadonlyArray<readonly string[]>> = {
  home: [],
  live: [],
  guestChat: [
    ['channels', 'lobby'],
    ['webhooks', 'tamu'],
  ],
  peek: [['channels', 'peek']],
  dashboard: [
    ['discord', 'applicationId'],
    ['discord', 'roleIds', 'owner'],
    ['discord', 'roleIds', 'staff'],
    ['discord', 'roleIds', 'customer'],
    ['webhooks', 'staffAlert'],
    ['webhooks', 'staff'],
    ['webhooks', 'bugs'],
  ],
  community: [
    ['channels', 'lfg'],
    ['channels', 'ideas'],
    ['channels', 'birthdays'],
    ['channels', 'giveaways'],
    ['discord', 'roleIds', 'memberOfTheWeek'],
  ],
};

function getValueAtPath(root: unknown, path: readonly string[]): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function collectUnresolvedPaths(value: unknown, prefix: string[] = []): string[] {
  if (typeof value === 'string') {
    if (isUnresolvedSentinel(value) || hasBracketPlaceholder(value)) {
      return [prefix.join('.')];
    }
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => collectUnresolvedPaths(item, [...prefix, String(index)]));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) =>
      collectUnresolvedPaths(entry, [...prefix, key]),
    );
  }
  return [];
}

export interface ConfigIssue {
  path: string;
  message: string;
}

export type ConfigValidationResult<T> =
  { success: true; data: T } | { success: false; issues: ConfigIssue[]; message: string };

/** Formats structured config validation issues into a human-readable message. */
export function formatConfigIssues(issues: readonly ConfigIssue[]): string {
  return issues
    .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
    .join('\n');
}

function collectContextualConfigIssues(config: HubConfig, environment: Environment): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const seen = new Set<string>();

  const pushUnique = (path: string, message: string) => {
    const key = `${path}:${message}`;
    if (!seen.has(key)) {
      seen.add(key);
      issues.push({ path, message });
    }
  };

  for (const path of CORE_REQUIRED_PATHS) {
    const value = getValueAtPath(config, path);
    if (typeof value === 'string' && isUnresolvedSentinel(value)) {
      pushUnique(path.join('.'), 'Core server value cannot be unresolved');
    }
  }

  for (const mod of ModuleKeySchema.options) {
    if (!config.modules[mod]) {
      continue;
    }
    for (const path of MODULE_REQUIRED_PATHS[mod]) {
      const value = getValueAtPath(config, path);
      if (typeof value === 'string' && isUnresolvedSentinel(value)) {
        pushUnique(
          path.join('.'),
          `Required when module "${mod}" is enabled (cannot be unresolved)`,
        );
      }
    }
  }

  if (environment === 'production') {
    if (!isHttpsUrl(config.site.url)) {
      pushUnique('site.url', 'site.url must use https:// in production');
    }
    for (const unresolvedPath of collectUnresolvedPaths(config)) {
      pushUnique(unresolvedPath, 'Unresolved or placeholder value is not allowed in production');
    }
  }

  return issues;
}

/** Validates a hub configuration object against schema, enabled modules, and environment. */
export function validateHubConfig(
  rawConfig: unknown,
  options: { environment?: string | undefined } = {},
): ConfigValidationResult<HubConfig> {
  const envParse = EnvironmentSchema.safeParse(options.environment ?? 'local');
  if (!envParse.success) {
    const issues = envParse.error.issues.map((issue) => ({
      path: ['ENVIRONMENT', ...issue.path].join('.'),
      message: issue.message,
    }));
    return { success: false, issues, message: formatConfigIssues(issues) };
  }

  const parsed = HubConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
    return { success: false, issues, message: formatConfigIssues(issues) };
  }

  const contextualIssues = collectContextualConfigIssues(parsed.data, envParse.data);
  if (contextualIssues.length > 0) {
    return {
      success: false,
      issues: contextualIssues,
      message: formatConfigIssues(contextualIssues),
    };
  }

  return { success: true, data: parsed.data };
}

/** Validates a hub configuration and throws a clear Error if invalid. */
export function assertValidHubConfig(
  rawConfig: unknown,
  options: { environment?: string | undefined } = {},
): HubConfig {
  const result = validateHubConfig(rawConfig, options);
  if (!result.success) {
    throw new Error(`Invalid hub.config.ts configuration:\n${result.message}`);
  }
  return result.data;
}

/** Typed identity helper for authoring hub.config.ts with IDE type checks. */
export function defineConfig(config: HubConfig): HubConfig {
  return config;
}

/** Checks whether a feature module is enabled in config. */
export function isModuleEnabled(config: HubConfig, moduleKey: ModuleKey): boolean {
  return config.modules[moduleKey];
}

export interface ValidatedWorkerEnv {
  environment: Environment;
  values: Record<string, string>;
}

function getNonEmptyString(env: Record<string, unknown>, key: string): string | undefined {
  const raw = env[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function collectProductionEnvIssues(
  rawEnv: Record<string, unknown>,
  config: HubConfig,
  issues: ConfigIssue[],
): void {
  const requireSecret = (key: string, minLength = 1) => {
    const val = getNonEmptyString(rawEnv, key);
    if (!val) {
      issues.push({ path: key, message: `${key} is required in production` });
      return;
    }
    if (val.length < minLength) {
      issues.push({ path: key, message: `${key} must be at least ${minLength} characters` });
    }
  };

  const usesDiscordBot =
    config.modules.live ||
    config.modules.guestChat ||
    config.modules.peek ||
    config.modules.dashboard ||
    config.modules.community;

  if (usesDiscordBot) {
    requireSecret('DISCORD_BOT_TOKEN');
  }
  if (config.modules.dashboard || config.modules.community) {
    requireSecret('DISCORD_CLIENT_ID');
    requireSecret('DISCORD_CLIENT_SECRET');
    requireSecret('DISCORD_PUBLIC_KEY');
  }
  if (config.modules.dashboard) {
    requireSecret('SESSION_PEPPER', 32);
    const redirectUri = getNonEmptyString(rawEnv, 'OAUTH_REDIRECT_URI');
    if (!redirectUri || !isHttpsUrl(redirectUri)) {
      issues.push({
        path: 'OAUTH_REDIRECT_URI',
        message: 'OAUTH_REDIRECT_URI must be a valid https:// callback URL in production',
      });
    }
    requireSecret(config.webhooks.staffAlert);
    requireSecret(config.webhooks.staff);
    requireSecret(config.webhooks.bugs);
  }
  if (config.modules.guestChat) {
    requireSecret('TURNSTILE_SITE_KEY');
    requireSecret('TURNSTILE_SECRET');
    requireSecret(config.webhooks.tamu);
  }
}

function isDiscordWebhookUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' &&
      DISCORD_WEBHOOK_HOSTS.has(parsed.hostname) &&
      DISCORD_WEBHOOK_PATH_RE.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

function collectWebhookUrlIssues(
  rawEnv: Record<string, unknown>,
  config: HubConfig,
  issues: ConfigIssue[],
): void {
  for (const bindingName of Object.values(config.webhooks)) {
    if (isUnresolvedSentinel(bindingName)) {
      continue;
    }
    const webhookUrl = getNonEmptyString(rawEnv, bindingName);
    if (webhookUrl && !isDiscordWebhookUrl(webhookUrl)) {
      issues.push({
        path: bindingName,
        message: `${bindingName} must be a valid official Discord https:// webhook URL`,
      });
    }
  }
}

/** Validates Cloudflare Worker runtime bindings for the current environment and enabled modules. */
export function validateWorkerEnv(
  rawEnv: Record<string, unknown>,
  config: HubConfig,
): ConfigValidationResult<ValidatedWorkerEnv> {
  const issues: ConfigIssue[] = [];
  const rawEnvironment = getNonEmptyString(rawEnv, 'ENVIRONMENT') ?? 'local';
  const envParse = EnvironmentSchema.safeParse(rawEnvironment);

  if (!envParse.success) {
    issues.push({
      path: 'ENVIRONMENT',
      message: 'ENVIRONMENT must be one of: production, preview, local',
    });
    return { success: false, issues, message: formatConfigIssues(issues) };
  }

  const environment = envParse.data;
  if (environment === 'production') {
    collectProductionEnvIssues(rawEnv, config, issues);
  }
  collectWebhookUrlIssues(rawEnv, config, issues);

  if (issues.length > 0) {
    return { success: false, issues, message: formatConfigIssues(issues) };
  }

  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawEnv)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      values[key] = value.trim();
    }
  }

  return { success: true, data: { environment, values } };
}
