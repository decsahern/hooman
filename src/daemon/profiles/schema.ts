import { z } from "zod";

export const DAEMON_PROFILE_MODES = [
  "agent",
  "ask",
  "plan",
  "review",
  "report-only",
  "design",
] as const;

export type DaemonProfileMode = (typeof DAEMON_PROFILE_MODES)[number];

export const DaemonProfileModeSchema = z.enum(DAEMON_PROFILE_MODES);

export const DAEMON_PROFILE_ISOLATIONS = ["shared", "worktree"] as const;

export type DaemonProfileIsolation = (typeof DAEMON_PROFILE_ISOLATIONS)[number];

export const DaemonProfileIsolationSchema = z.preprocess(
  (value) => (value === "none" ? "shared" : value),
  z.enum(DAEMON_PROFILE_ISOLATIONS).default("shared"),
);

export const PROFILE_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

export const ChannelPolicySchema = z
  .object({
    allowedChannels: z.array(z.string().trim().min(1)).optional(),
    blockedChannels: z.array(z.string().trim().min(1)).optional(),
    allowDms: z.boolean().optional(),
    /** Legacy pack alias normalized into `allowDms`. */
    allowDm: z.boolean().optional(),
    /** When true, rejects channels outside `allowedChannels` even if `allowedChannels` is empty. */
    failClosed: z.boolean().optional(),
    redirectMessage: z.string().trim().min(1).optional(),
    mirrorSummaryToChannel: z.string().trim().min(1).optional(),
  })
  .transform((policy) => {
    const allowDms = policy.allowDms ?? policy.allowDm;
    return {
      ...(policy.allowedChannels
        ? { allowedChannels: policy.allowedChannels }
        : {}),
      ...(policy.blockedChannels
        ? { blockedChannels: policy.blockedChannels }
        : {}),
      ...(allowDms !== undefined ? { allowDms } : {}),
      ...(policy.allowDm !== undefined ? { allowDm: policy.allowDm } : {}),
      ...(policy.failClosed !== undefined
        ? { failClosed: policy.failClosed }
        : {}),
      ...(policy.redirectMessage
        ? { redirectMessage: policy.redirectMessage }
        : {}),
      ...(policy.mirrorSummaryToChannel
        ? { mirrorSummaryToChannel: policy.mirrorSummaryToChannel }
        : {}),
    };
  });

export const CronTriggerSchema = z.preprocess(
  (raw) => {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      if (obj.schedule === undefined && typeof obj.cron === "string") {
        return { ...obj, schedule: obj.cron };
      }
    }
    return raw;
  },
  z.object({
    id: z.string().trim().min(1),
    /** Standard 5-field cron expression ("min hour dom month dow"). */
    schedule: z.string().trim().min(1),
    prompt: z.string().trim().min(1).optional(),
    workflow: z.string().trim().min(1).optional(),
    enabled: z.boolean().optional(),
    draftOnly: z.boolean().optional(),
    maxRunsPerWeek: z.number().int().positive().max(10_080).optional(),
  }),
);

export const WebhookTriggerSchema = z.preprocess(
  (raw) => {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      const next: Record<string, unknown> = { ...obj };
      if (
        typeof next.path === "string" &&
        next.path.trim() &&
        !next.path.trim().startsWith("/")
      ) {
        next.path = `/${next.path.trim()}`;
      }
      if (
        next.promptTemplate === undefined &&
        typeof next.prompt === "string"
      ) {
        next.promptTemplate = next.prompt;
      }
      return next;
    }
    return raw;
  },
  z.object({
    id: z.string().trim().min(1),
    path: z.string().trim().min(1),
    secret: z.string().trim().min(1).optional(),
    secretEnv: z.string().trim().min(1).optional(),
    promptTemplate: z.string().trim().min(1).optional(),
    enabled: z.boolean().optional(),
  }),
);

export const DaemonProfileSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .regex(
        PROFILE_ID_PATTERN,
        "Profile id may only contain letters, digits, '.', '_', and '-'.",
      ),
    name: z.string().trim().min(1).optional(),
    cwd: z.string().trim().min(1).optional(),
    mode: DaemonProfileModeSchema.default("report-only"),
    model: z.string().trim().min(1).optional(),
    isolation: DaemonProfileIsolationSchema,
    dailyBudgetUsd: z.number().positive().optional(),
    mcpServers: z.array(z.string().trim().min(1)).optional(),
    policyPath: z.string().trim().min(1).optional(),
    hooksPath: z.string().trim().min(1).optional(),
    channelPolicy: ChannelPolicySchema.optional(),
    cronTriggers: z.array(CronTriggerSchema).optional(),
    webhookTriggers: z.array(WebhookTriggerSchema).optional(),
    /** Legacy pack trigger container normalized into `cronTriggers` / `webhookTriggers`. */
    triggers: z
      .object({
        cron: z.array(CronTriggerSchema).optional(),
        webhooks: z.array(WebhookTriggerSchema).optional(),
      })
      .optional(),
  })
  .transform((profile) => {
    const cronTriggers = profile.cronTriggers ?? profile.triggers?.cron;
    const webhookTriggers =
      profile.webhookTriggers ?? profile.triggers?.webhooks;
    const { triggers: _legacyTriggers, ...rest } = profile;
    return {
      ...rest,
      ...(cronTriggers ? { cronTriggers } : {}),
      ...(webhookTriggers ? { webhookTriggers } : {}),
    };
  });

export type ChannelPolicy = z.infer<typeof ChannelPolicySchema>;
export type CronTrigger = z.infer<typeof CronTriggerSchema>;
export type WebhookTrigger = z.infer<typeof WebhookTriggerSchema>;
export type DaemonProfile = z.infer<typeof DaemonProfileSchema>;
export type DaemonProfileInput = z.input<typeof DaemonProfileSchema>;
