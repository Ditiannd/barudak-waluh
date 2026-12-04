import { z } from 'zod';

/** Ordered newcomer welcome checklist steps (TB-024 / BW-32). */
export const WELCOME_STEPS = ['read_rules', 'pick_role', 'say_hi', 'join_voice'] as const;
export const WelcomeStepSchema = z.enum(WELCOME_STEPS);
export type WelcomeStep = z.infer<typeof WelcomeStepSchema>;

/** Steps that a member can mark complete via PATCH /api/welcome (pick_role is server-auto only). */
export const WELCOME_SELF_REPORTABLE_STEPS = ['read_rules', 'say_hi', 'join_voice'] as const;
export const WelcomeSelfReportableStepSchema = z.enum(WELCOME_SELF_REPORTABLE_STEPS);
export type WelcomeSelfReportableStep = z.infer<typeof WelcomeSelfReportableStepSchema>;

export const WelcomeStepItemSchema = z.object({
  step: WelcomeStepSchema,
  done: z.boolean(),
  doneAt: z.number().int().nonnegative().nullable(),
  mode: z.enum(['auto', 'self']),
});
export type WelcomeStepItem = z.infer<typeof WelcomeStepItemSchema>;

export const WelcomeStateResponseSchema = z.object({
  steps: z.array(WelcomeStepItemSchema).length(WELCOME_STEPS.length),
  completedCount: z.number().int().min(0).max(WELCOME_STEPS.length),
  totalCount: z.literal(WELCOME_STEPS.length),
  autoRoleEnabled: z.boolean(),
  customerRoleGranted: z.boolean(),
});
export type WelcomeStateResponse = z.infer<typeof WelcomeStateResponseSchema>;

export const WelcomePatchRequestSchema = z
  .object({
    step: WelcomeSelfReportableStepSchema,
    done: z.boolean(),
  })
  .strict();
export type WelcomePatchRequest = z.infer<typeof WelcomePatchRequestSchema>;
