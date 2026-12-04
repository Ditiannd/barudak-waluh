import { z } from './zod-setup';

export { z };

export {
  EnvironmentSchema,
  HubConfigSchema,
  ModuleKeySchema,
  ServerSpaceCardSchema,
  ServerSpaceCategorySchema,
  ServerSpaceIdSchema,
  TeamMemberSchema,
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
  type TeamMemberConfig,
  type ValidatedWorkerEnv,
} from './config';

export {
  ALLOWED_RETURN_PATHS,
  AuthMeResponseSchema,
  AuthMeUserSchema,
  AuthRoleSchema,
  DEFAULT_RETURN_PATH,
  DISCORD_OAUTH_AUTHORIZE_URL,
  DISCORD_OAUTH_ISSUER,
  DISCORD_OAUTH_MINIMAL_SCOPES,
  DiscordGuildMemberMeSchema,
  DiscordOAuthUserSchema,
  DiscordTokenResponseSchema,
  FRESH_LOGIN_MAX_AGE_SECONDS,
  OAUTH_STATE_TTL_SECONDS,
  SESSION_LIFETIMES_SECONDS,
  buildDiscordUserAvatarUrl,
  resolveMemberRole,
  resolveSafeReturnPath,
  type AuthMeResponse,
  type AuthMeUser,
  type AuthRole,
  type DiscordGuildMemberMe,
  type DiscordOAuthUser,
  type DiscordTokenResponse,
} from './auth';

export { BASE_CSP, buildCspHeader, type BuildCspOptions } from './csp';

export {
  CachedFeedDataSchema,
  DiscordFeedAttachmentSchema,
  DiscordFeedMessageSchema,
  DiscordFeedMessagesListSchema,
  FEED_KEYS,
  FeedAttachmentSchema,
  FeedItemSchema,
  FeedKeySchema,
  FeedResponseSchema,
  transformFeedMessages,
  type FeedAttachment,
  type FeedItem,
  type FeedKey,
  type FeedResponse,
} from './feed';

export {
  MarkdownBlockSchema,
  MarkdownInlineSchema,
  normalizeDiscordFeedText,
  sanitizeDiscordMarkdown,
  sanitizeSafeHttpUrl,
  type MarkdownBlock,
  type MarkdownInline,
} from './markdown';

export {
  MAX_BAN_DELETE_MESSAGE_SECONDS,
  MAX_TIMEOUT_SECONDS,
  MIN_TIMEOUT_SECONDS,
  MODERATION_ACTIONS,
  MOD_REASON_MAX_CHARS,
  MOD_REASON_MIN_CHARS,
  ModerationActionRecordSchema,
  ModerationActionRequestSchema,
  ModerationActionResponseSchema,
  ModerationActionSchema,
  ModerationActionsListResponseSchema,
  sanitizeModReason,
  type ModerationAction,
  type ModerationActionRecord,
  type ModerationActionRequest,
  type ModerationActionResponse,
  type ModerationActionsListResponse,
} from './moderation';

export {
  PUBLIC_NOTE_MAX_CHARS,
  QUEUE_BODY_MAX_CHARS,
  QUEUE_BODY_MIN_CHARS,
  QUEUE_KINDS,
  QUEUE_STATUSES,
  CreateAppealRequestSchema,
  CreateReportRequestSchema,
  MyReportItemSchema,
  MyReportsResponseSchema,
  QueueKindSchema,
  QueueStatusSchema,
  StaffQueueItemSchema,
  StaffQueueListResponseSchema,
  UpdateQueueItemRequestSchema,
  sanitizeQueueText,
  type CreateAppealRequest,
  type CreateReportRequest,
  type MyReportItem,
  type MyReportsResponse,
  type QueueKind,
  type QueueStatus,
  type StaffQueueItem,
  type StaffQueueListResponse,
  type UpdateQueueItemRequest,
} from './queue';

export {
  GUEST_MUTE_DURATIONS,
  GUEST_SESSION_HASH_RE,
  GuestChatToggleRequestSchema,
  GuestChatToggleResponseSchema,
  GuestMuteDurationSchema,
  GuestMuteRequestSchema,
  GuestMuteResponseSchema,
  StaffDeleteMessageResponseSchema,
  StaffGuestChatStateResponseSchema,
  StaffGuestMessageItemSchema,
  computeGuestMuteUntil,
  type GuestChatToggleRequest,
  type GuestChatToggleResponse,
  type GuestMuteDuration,
  type GuestMuteRequest,
  type GuestMuteResponse,
  type StaffDeleteMessageResponse,
  type StaffGuestChatStateResponse,
  type StaffGuestMessageItem,
} from './staff-guest';

export {
  DISCORD_CALLBACK_TYPES,
  DISCORD_INTERACTION_TYPES,
  DISCORD_MAX_MESSAGE_CHARS,
  DISCORD_MESSAGE_FLAG_EPHEMERAL,
  DiscordInteractionDataSchema,
  DiscordInteractionOptionSchema,
  DiscordInteractionPayloadSchema,
  DiscordInteractionUserSchema,
  buildInteractionMessageResponse,
  buildPongResponse,
  getInteractionActorId,
  getInteractionStringOption,
  type DiscordInteractionData,
  type DiscordInteractionMessageResponse,
  type DiscordInteractionOption,
  type DiscordInteractionPayload,
  type DiscordInteractionPongResponse,
  type DiscordInteractionResponse,
} from './interactions';

export {
  WELCOME_SELF_REPORTABLE_STEPS,
  WELCOME_STEPS,
  WelcomePatchRequestSchema,
  WelcomeSelfReportableStepSchema,
  WelcomeStateResponseSchema,
  WelcomeStepItemSchema,
  WelcomeStepSchema,
  type WelcomePatchRequest,
  type WelcomeSelfReportableStep,
  type WelcomeStateResponse,
  type WelcomeStep,
  type WelcomeStepItem,
} from './welcome';

export {
  RAID_LOCKDOWN_ACTIONS,
  RAID_TRIGGER_REASONS,
  CachedRaidSnapshotSchema,
  DiscordGuildMemberListItemSchema,
  DiscordGuildMembersListSchema,
  DiscordGuildVerificationSchema,
  RaidLastActionSchema,
  RaidLockdownActionSchema,
  RaidLockdownRequestSchema,
  RaidLockdownResponseSchema,
  RaidStateResponseSchema,
  RaidTriggerReasonSchema,
  evaluateRaidSnapshot,
  snowflakeCreatedAtSeconds,
  type CachedRaidSnapshot,
  type DiscordGuildMemberListItem,
  type DiscordGuildVerification,
  type RaidLastAction,
  type RaidLockdownAction,
  type RaidLockdownRequest,
  type RaidLockdownResponse,
  type RaidStateResponse,
  type RaidThresholdConfig,
  type RaidTriggerReason,
} from './raid';

export {
  OWNER_FLAG_KEYS,
  BotRosterItemSchema,
  BotRosterResponseSchema,
  BotRosterUpdateRequestSchema,
  OwnerFlagKeySchema,
  OwnerFlagResponseSchema,
  OwnerFlagUpdateRequestSchema,
  OwnerHealthResponseSchema,
  OwnerLinksResponseSchema,
  type BotRosterItem,
  type BotRosterResponse,
  type BotRosterUpdateRequest,
  type OwnerFlagKey,
  type OwnerFlagResponse,
  type OwnerFlagUpdateRequest,
  type OwnerHealthResponse,
  type OwnerLinksResponse,
} from './owner';

export {
  CachedPeekDataSchema,
  PEEK_DELAY_SECONDS,
  PEEK_MAX_ITEMS,
  PEEK_MAX_TEXT_CHARS,
  PEEK_RECENT_WINDOW_SECONDS,
  PeekBlurredBubbleSchema,
  PeekBubbleSchema,
  PeekLengthBucketSchema,
  PeekReadableBubbleSchema,
  PeekResponseSchema,
  computePeekLengthBucket,
  sanitizePeekText,
  transformPeekMessages,
  type PeekBubble,
  type PeekLengthBucket,
  type PeekResponse,
  type TransformPeekOptions,
} from './peek';

export {
  CONSENT_SCOPES,
  ConsentRecordSchema,
  ConsentScopeSchema,
  ConsentUpdateRequestSchema,
  DEFAULT_PROFILE_ACCENT,
  MemberDataExportSchema,
  MemberProfileResponseSchema,
  PROFILE_ACCENTS,
  ProfileAccentSchema,
  ProfileUpdateRequestSchema,
  buildConsentMap,
  type ConsentMap,
  type ConsentScope,
  type ConsentUpdateRequest,
  type MemberDataExport,
  type MemberProfileResponse,
  type ProfileAccent,
  type ProfileUpdateRequest,
} from './privacy';

export {
  HOURLY_STATS_RETENTION_DAYS,
  computeRetentionCutoffDay,
  getZonedClockParts,
  resolveScheduledJobs,
  type SchedulerJobName,
  type ZonedClockParts,
} from './scheduler';

export {
  BusiestWindowSchema,
  HOURLY_STATS_MIN_DAYS,
  HOURLY_STATS_PEAK_SPAN,
  HOURLY_STATS_WINDOW_DAYS,
  HourlyStatPointSchema,
  HourlyStatsResponseSchema,
  aggregateHourlyStats,
  type BusiestWindow,
  type HourlyStatPoint,
  type HourlyStatsResponse,
  type RawHourlyStatRow,
} from './hourly-stats';

export {
  DEFAULT_SHORT_LINK_SOURCE,
  LinkClickRowSchema,
  LinkClickSourceTotalSchema,
  SHORT_LINK_SOURCE_REGEX,
  ShortLinkSourceSchema,
  formatLinkClickDay,
  parseShortLinkSource,
  type LinkClickRow,
  type LinkClickSourceTotal,
} from './short-links';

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
  DEFAULT_PROFANITY_LIST,
  DiscordChannelMessageSchema,
  DiscordChannelMessagesListSchema,
  GUEST_IP_PER_MINUTE_LIMIT,
  GUEST_MESSAGE_MAX_DEFAULT,
  GUEST_NICKNAME_MAX,
  GUEST_NICKNAME_MIN,
  GUEST_POLL_IDLE_STOP_MS,
  GUEST_POLL_MAX_PER_SESSION,
  GUEST_PREFIX,
  GUEST_R1_COOLDOWN_SECONDS,
  GUEST_R1_DAILY_LIMIT,
  GUEST_RETENTION_SECONDS,
  GUEST_THREAD_CACHE_SECONDS,
  GUEST_THREAD_MAX_MESSAGES,
  GuestMessageRequestSchema,
  GuestSessionRequestSchema,
  GuestThreadMessageSchema,
  GuestThreadResponseSchema,
  RESERVED_GUEST_WORDS,
  computeGuestPollDelayMs,
  normalizeGuestText,
  transformGuestThreadMessages,
  validateGuestMessage,
  validateGuestNickname,
  type GuestMessageValidationResult,
  type GuestPollInput,
  type GuestThreadMessage,
  type GuestThreadResponse,
  type NicknameValidationResult,
  type TransformGuestThreadOptions,
} from './guest-chat';

export {
  DISCORD_EVENT_STATUS,
  EVENT_RSVP_STATUSES,
  CachedEventsDataSchema,
  DiscordScheduledEventSchema,
  DiscordScheduledEventsListSchema,
  EventRsvpItemSchema,
  EventRsvpMutationResponseSchema,
  EventRsvpStatusSchema,
  EventsResponseSchema,
  MyEventRsvpsResponseSchema,
  PublicScheduledEventSchema,
  transformScheduledEvents,
  type CachedEventsData,
  type EventRsvpItem,
  type EventRsvpMutationResponse,
  type EventRsvpStatus,
  type EventsResponse,
  type MyEventRsvpsResponse,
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
