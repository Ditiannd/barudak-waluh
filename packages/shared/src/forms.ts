import { z } from 'zod';

/** Supported public form types from docs/PRD.md section 6 (F1). */
export const FormTypeSchema = z.enum([
  'contact',
  'ticket',
  'bug',
  'suggestion',
  'staff-application',
]);

export type FormType = z.infer<typeof FormTypeSchema>;

/** Max JSON request body size enforced by docs/SECURITY.md section 6. */
export const MAX_FORM_BODY_BYTES = 16_384;

/** Dark Red brand accent (#c83e2b) used for Discord webhook embeds. */
const DARK_RED_EMBED_COLOR = 0xc83e2b;

const BIDI_CODEPOINTS = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);
const EVERYONE_OR_HERE_RE = /@(everyone|here)\b/gi;
const DISCORD_MENTION_RE = /<@!?&?\d{17,20}>/g;
const DISCORD_ROLE_MENTION_RE = /<@&\d{17,20}>/g;

function stripControlAndBidiChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0);
    if (code === undefined) {
      continue;
    }
    const isDisallowedAsciiControl =
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f;
    if (isDisallowedAsciiControl || BIDI_CODEPOINTS.has(code)) {
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Normalizes untrusted form text (NFKC), strips control and bidirectional override characters,
 * and removes Discord mass/user/role mention syntax (docs/SECURITY.md sections 6 & 9).
 */
export function sanitizeFormText(input: string): string {
  return stripControlAndBidiChars(input.normalize('NFKC'))
    .replace(DISCORD_ROLE_MENTION_RE, '[role]')
    .replace(DISCORD_MENTION_RE, '[user]')
    .replace(EVERYONE_OR_HERE_RE, '@\u200b$1')
    .trim();
}

function sanitizedString(min: number, max: number) {
  return z
    .string()
    .max(max * 2)
    .transform((value) => sanitizeFormText(value))
    .refine((value) => value.length >= min, {
      message: `Must be at least ${min} characters`,
    })
    .refine((value) => value.length <= max, {
      message: `Must be at most ${max} characters`,
    });
}

function optionalSanitizedString(max: number) {
  return z
    .string()
    .max(max * 2)
    .transform((value) => sanitizeFormText(value))
    .refine((value) => value.length <= max, {
      message: `Must be at most ${max} characters`,
    })
    .optional();
}

const TurnstileTokenSchema = z
  .string()
  .trim()
  .min(1, 'Turnstile verification token is required')
  .max(2048, 'Turnstile token is too long');

const BaseFormFields = {
  turnstileToken: TurnstileTokenSchema,
};

export const ContactFormSchema = z
  .object({
    ...BaseFormFields,
    name: sanitizedString(2, 60),
    discordHandle: optionalSanitizedString(40),
    subject: sanitizedString(3, 100),
    message: sanitizedString(10, 1500),
  })
  .strict();

export const TicketFormSchema = z
  .object({
    ...BaseFormFields,
    name: sanitizedString(2, 60),
    discordHandle: sanitizedString(2, 40),
    category: z.enum(['general', 'account', 'moderation', 'other']),
    details: sanitizedString(10, 1500),
  })
  .strict();

export const BugFormSchema = z
  .object({
    ...BaseFormFields,
    title: sanitizedString(4, 100),
    steps: sanitizedString(10, 1500),
    expected: optionalSanitizedString(500),
    actual: optionalSanitizedString(500),
    discordHandle: optionalSanitizedString(40),
  })
  .strict();

export const SuggestionFormSchema = z
  .object({
    ...BaseFormFields,
    title: sanitizedString(4, 80),
    details: sanitizedString(10, 1000),
    discordHandle: optionalSanitizedString(40),
  })
  .strict();

export const StaffApplicationFormSchema = z
  .object({
    ...BaseFormFields,
    discordHandle: sanitizedString(2, 40),
    availability: sanitizedString(4, 200),
    experience: sanitizedString(10, 1000),
    motivation: sanitizedString(10, 1000),
  })
  .strict();

export type ContactFormInput = z.infer<typeof ContactFormSchema>;
export type TicketFormInput = z.infer<typeof TicketFormSchema>;
export type BugFormInput = z.infer<typeof BugFormSchema>;
export type SuggestionFormInput = z.infer<typeof SuggestionFormSchema>;
export type StaffApplicationFormInput = z.infer<typeof StaffApplicationFormSchema>;

export type FormPayloadByType = {
  contact: ContactFormInput;
  ticket: TicketFormInput;
  bug: BugFormInput;
  suggestion: SuggestionFormInput;
  'staff-application': StaffApplicationFormInput;
};

export const FORM_SCHEMAS = {
  contact: ContactFormSchema,
  ticket: TicketFormSchema,
  bug: BugFormSchema,
  suggestion: SuggestionFormSchema,
  'staff-application': StaffApplicationFormSchema,
} as const;

/** Response returned by POST /api/forms/:type (HTTP 202 Accepted). */
export const FormAcceptedResponseSchema = z.object({
  accepted: z.literal(true),
  delivered: z.boolean(),
  queued: z.boolean(),
});

export type FormAcceptedResponse = z.infer<typeof FormAcceptedResponseSchema>;

export interface DiscordWebhookEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface DiscordWebhookEmbed {
  title: string;
  color: number;
  fields: DiscordWebhookEmbedField[];
  timestamp: string;
  footer: { text: string };
}

export interface DiscordWebhookPayload {
  allowed_mentions: { parse: [] };
  embeds: [DiscordWebhookEmbed];
}

function truncateField(value: string, maxLen = 1024): string {
  return value.length <= maxLen ? value : `${value.slice(0, maxLen - 1)}…`;
}

function pushIfPresent(
  fields: DiscordWebhookEmbedField[],
  name: string,
  value: string | undefined,
  inline = false,
): void {
  if (value && value.length > 0) {
    fields.push({ name, value: truncateField(value), inline });
  }
}

function buildEmbedFields<T extends FormType>(
  type: T,
  data: FormPayloadByType[T],
): { title: string; fields: DiscordWebhookEmbedField[] } {
  const fields: DiscordWebhookEmbedField[] = [];

  switch (type) {
    case 'contact': {
      const d = data as ContactFormInput;
      pushIfPresent(fields, 'From', d.name, true);
      pushIfPresent(fields, 'Discord', d.discordHandle, true);
      pushIfPresent(fields, 'Subject', d.subject);
      pushIfPresent(fields, 'Message', d.message);
      return { title: 'Contact Form', fields };
    }
    case 'ticket': {
      const d = data as TicketFormInput;
      pushIfPresent(fields, 'From', d.name, true);
      pushIfPresent(fields, 'Discord', d.discordHandle, true);
      pushIfPresent(fields, 'Category', d.category, true);
      pushIfPresent(fields, 'Details', d.details);
      return { title: 'Support Ticket', fields };
    }
    case 'bug': {
      const d = data as BugFormInput;
      pushIfPresent(fields, 'Title', d.title);
      pushIfPresent(fields, 'Reporter', d.discordHandle, true);
      pushIfPresent(fields, 'Steps to Reproduce', d.steps);
      pushIfPresent(fields, 'Expected', d.expected);
      pushIfPresent(fields, 'Actual', d.actual);
      return { title: 'Bug Report', fields };
    }
    case 'suggestion': {
      const d = data as SuggestionFormInput;
      pushIfPresent(fields, 'Title', d.title);
      pushIfPresent(fields, 'From', d.discordHandle, true);
      pushIfPresent(fields, 'Details', d.details);
      return { title: 'Suggestion', fields };
    }
    case 'staff-application': {
      const d = data as StaffApplicationFormInput;
      pushIfPresent(fields, 'Discord', d.discordHandle, true);
      pushIfPresent(fields, 'Availability', d.availability, true);
      pushIfPresent(fields, 'Experience', d.experience);
      pushIfPresent(fields, 'Motivation', d.motivation);
      return { title: 'Staff Application', fields };
    }
  }
}

/**
 * Builds a sanitized Discord webhook embed payload with `allowed_mentions: { parse: [] }` (R7)
 * and total embed text kept safely within Discord's 6,000-character limit.
 */
export function buildFormWebhookPayload<T extends FormType>(
  type: T,
  data: FormPayloadByType[T],
  submittedAtIso: string = new Date().toISOString(),
): DiscordWebhookPayload {
  const { title, fields } = buildEmbedFields(type, data);
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title,
        color: DARK_RED_EMBED_COLOR,
        fields,
        timestamp: submittedAtIso,
        footer: { text: `form:${type}` },
      },
    ],
  };
}
