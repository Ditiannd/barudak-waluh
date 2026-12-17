import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Discord InteractionType values (docs/FACTS.md #52). */
export const DISCORD_INTERACTION_TYPES = {
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
  APPLICATION_COMMAND_AUTOCOMPLETE: 4,
  MODAL_SUBMIT: 5,
} as const;

/** Discord ApplicationCommandType values (docs/FACTS.md #58). */
export const DISCORD_APPLICATION_COMMAND_TYPES = {
  CHAT_INPUT: 1,
  USER: 2,
  MESSAGE: 3,
} as const;

/** Discord InteractionCallbackType values (docs/FACTS.md #52). */
export const DISCORD_CALLBACK_TYPES = {
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
} as const;

/** Message flag bit for ephemeral interaction responses (1 << 6 = 64). */
export const DISCORD_MESSAGE_FLAG_EPHEMERAL = 64;

/** Maximum Discord message content length. */
export const DISCORD_MAX_MESSAGE_CHARS = 2_000;

export const DiscordInteractionOptionSchema = z.object({
  name: z.string().min(1).max(32),
  type: z.number().int(),
  value: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
});
export type DiscordInteractionOption = z.infer<typeof DiscordInteractionOptionSchema>;

export const DiscordInteractionUserSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  username: z.string().min(1).max(64).nullish(),
  global_name: z.string().max(64).nullish(),
  bot: z.boolean().nullish(),
});

export const DiscordInteractionResolvedMessageSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  channel_id: z.string().regex(SNOWFLAKE_RE).nullish(),
  content: z.string().max(4_000).nullish(),
  timestamp: z.string().min(1).max(64).nullish(),
  author: DiscordInteractionUserSchema.nullish(),
  member: z
    .object({
      nick: z.string().max(64).nullish(),
    })
    .nullish(),
});
export type DiscordInteractionResolvedMessage = z.infer<
  typeof DiscordInteractionResolvedMessageSchema
>;

export const DiscordInteractionResolvedSchema = z.object({
  messages: z
    .record(z.string().regex(SNOWFLAKE_RE), DiscordInteractionResolvedMessageSchema)
    .nullish(),
  users: z.record(z.string().regex(SNOWFLAKE_RE), DiscordInteractionUserSchema).nullish(),
  members: z
    .record(
      z.string().regex(SNOWFLAKE_RE),
      z.object({
        nick: z.string().max(64).nullish(),
      }),
    )
    .nullish(),
});
export type DiscordInteractionResolved = z.infer<typeof DiscordInteractionResolvedSchema>;

export const DiscordInteractionDataSchema = z.object({
  // Application commands send a snowflake string; Components V2 message components send a 32-bit integer id (FACTS.md #54).
  id: z.union([z.string().regex(SNOWFLAKE_RE), z.number().int().nonnegative()]).nullish(),
  name: z.string().min(1).max(32).nullish(),
  // ApplicationCommandType: 1 = CHAT_INPUT, 2 = USER, 3 = MESSAGE context menu (FACTS.md #58).
  type: z.number().int().min(1).max(3).nullish(),
  target_id: z.string().regex(SNOWFLAKE_RE).nullish(),
  resolved: DiscordInteractionResolvedSchema.nullish(),
  custom_id: z.string().min(1).max(100).nullish(),
  component_type: z.number().int().nullish(),
  options: z.array(DiscordInteractionOptionSchema).max(25).nullish(),
  values: z.array(z.string().max(100)).max(25).nullish(),
});
export type DiscordInteractionData = z.infer<typeof DiscordInteractionDataSchema>;

/** Validated incoming Discord HTTP Interaction payload (`POST /discord/interactions`). */
export const DiscordInteractionPayloadSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  application_id: z.string().regex(SNOWFLAKE_RE),
  type: z.number().int().min(1).max(5),
  guild_id: z.string().regex(SNOWFLAKE_RE).nullish(),
  channel_id: z.string().regex(SNOWFLAKE_RE).nullish(),
  token: z.string().min(1).max(2048).nullish(),
  member: z
    .object({
      user: DiscordInteractionUserSchema.nullish(),
      roles: z.array(z.string().regex(SNOWFLAKE_RE)).max(250).nullish(),
    })
    .nullish(),
  user: DiscordInteractionUserSchema.nullish(),
  data: DiscordInteractionDataSchema.nullish(),
});
export type DiscordInteractionPayload = z.infer<typeof DiscordInteractionPayloadSchema>;

export interface DiscordInteractionPongResponse {
  type: typeof DISCORD_CALLBACK_TYPES.PONG;
}

export interface DiscordInteractionMessageResponse {
  type: typeof DISCORD_CALLBACK_TYPES.CHANNEL_MESSAGE_WITH_SOURCE;
  data: {
    content: string;
    flags?: number;
    allowed_mentions: { parse: [] };
  };
}

export type DiscordInteractionResponse =
  DiscordInteractionPongResponse | DiscordInteractionMessageResponse;

/** Builds a Discord `PONG` callback response (`type: 1`). */
export function buildPongResponse(): DiscordInteractionPongResponse {
  return { type: DISCORD_CALLBACK_TYPES.PONG };
}

/**
 * Builds a Discord `CHANNEL_MESSAGE_WITH_SOURCE` callback response (`type: 4`),
 * enforcing `allowed_mentions: { parse: [] }` (AGENTS.md R7) and 2,000-char cap.
 */
export function buildInteractionMessageResponse(
  content: string,
  options: { ephemeral?: boolean } = {},
): DiscordInteractionMessageResponse {
  const safeContent = content.trim().slice(0, DISCORD_MAX_MESSAGE_CHARS);
  return {
    type: DISCORD_CALLBACK_TYPES.CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
      content: safeContent,
      ...(options.ephemeral ? { flags: DISCORD_MESSAGE_FLAG_EPHEMERAL } : {}),
      allowed_mentions: { parse: [] },
    },
  };
}

/** Extracts the invoking Discord user ID snowflake string (guild `member.user` or DM `user`). */
export function getInteractionActorId(payload: DiscordInteractionPayload): string | null {
  return payload.member?.user?.id ?? payload.user?.id ?? null;
}

/** Reads a string slash-command option by name if present. */
export function getInteractionStringOption(
  payload: DiscordInteractionPayload,
  optionName: string,
): string | null {
  const option = payload.data?.options?.find((opt) => opt.name === optionName);
  return typeof option?.value === 'string' ? option.value.trim() : null;
}

/** Resolves the targeted Discord message for a MESSAGE context-menu interaction (`data.type === 3`). */
export function getResolvedTargetMessage(
  payload: DiscordInteractionPayload,
): DiscordInteractionResolvedMessage | null {
  const targetId = payload.data?.target_id;
  if (!targetId) {
    return null;
  }
  return payload.data?.resolved?.messages?.[targetId] ?? null;
}
