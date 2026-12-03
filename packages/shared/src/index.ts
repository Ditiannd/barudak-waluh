import { z } from './zod-setup';

export { z };

export {
  EnvironmentSchema,
  HubConfigSchema,
  ModuleKeySchema,
  ServerSpaceCardSchema,
  ServerSpaceCategorySchema,
  ServerSpaceIdSchema,
  assertValidHubConfig,
  defineConfig,
  formatConfigIssues,
  isModuleEnabled,
  validateHubConfig,
  validateWorkerEnv,
  type ConfigIssue,
  type ConfigValidationResult,
  type Environment,
  type HubConfig,
  type ModuleKey,
  type ServerSpaceCardConfig,
  type ServerSpaceCategory,
  type ServerSpaceId,
  type ValidatedWorkerEnv,
} from './config';

export { BASE_CSP, buildCspHeader, type BuildCspOptions } from './csp';

export {
  BugFormSchema,
  ContactFormSchema,
  FORM_SCHEMAS,
  FormAcceptedResponseSchema,
  FormTypeSchema,
  MAX_FORM_BODY_BYTES,
  StaffApplicationFormSchema,
  SuggestionFormSchema,
  TicketFormSchema,
  buildFormWebhookPayload,
  sanitizeFormText,
  type BugFormInput,
  type ContactFormInput,
  type DiscordWebhookEmbed,
  type DiscordWebhookEmbedField,
  type DiscordWebhookPayload,
  type FormAcceptedResponse,
  type FormPayloadByType,
  type FormType,
  type StaffApplicationFormInput,
  type SuggestionFormInput,
  type TicketFormInput,
} from './forms';

export {
  DetectableAppListSchema,
  DetectableAppSchema,
  LanyardResponseSchema,
  buildDetectableIconMap,
  matchLanyardUserId,
  normalizeGameKey,
  parseLanyardSong,
  resolveGameIconUrl,
  sanitizeGameIconUrl,
  type DetectableApp,
  type LanyardSong,
  type ResolveGameIconOptions,
} from './presence';

export {
  CachedStatusDataSchema,
  DiscordInviteGuildSchema,
  DiscordInviteResponseSchema,
  StatusResponseSchema,
  buildGuildAssetUrl,
  buildInviteStatusData,
  extractInviteCode,
  type BuildInviteStatusOptions,
  type CachedStatusData,
  type DiscordInviteResponse,
  type StatusResponse,
} from './status';

export {
  DISCORD_EVENT_STATUS,
  CachedEventsDataSchema,
  DiscordScheduledEventSchema,
  DiscordScheduledEventsListSchema,
  EventsResponseSchema,
  PublicScheduledEventSchema,
  transformScheduledEvents,
  type CachedEventsData,
  type EventsResponse,
  type PublicScheduledEvent,
} from './events';

export {
  DiscordWidgetChannelSchema,
  DiscordWidgetMemberSchema,
  DiscordWidgetResponseSchema,
  aggregateLiveGames,
  compareSnowflakes,
  isHiddenBot,
  normalizeMemberName,
  transformWidgetSnapshot,
  type LiveGameGroup,
  type LiveWidgetSnapshot,
  type WidgetMemberView,
  type WidgetVoiceChannelView,
} from './widget';

/** Standard API error codes defined in docs/DESIGN.md section 6. */
export const ErrorCodeSchema = z.enum([
  'BAD_REQUEST',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'RATE_LIMITED',
  'UPSTREAM_ERROR',
  'UNAVAILABLE',
  'INTERNAL',
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/** Standard error response envelope. */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string().min(1),
    retryAfter: z.number().int().nonnegative().optional(),
  }),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

/** Health endpoint response schema. */
export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string().min(1),
  time: z.string().datetime(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/** Builds a validated health payload with an ISO 8601 UTC timestamp. */
export function createHealthPayload(version: string, now: Date = new Date()): HealthResponse {
  return {
    ok: true,
    version,
    time: now.toISOString(),
  };
}
