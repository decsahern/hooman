import { z } from "zod";

export const DEFAULT_JOB_MAX_BUDGET_USD = 5.0;

export const JOB_STATUSES = [
  "queued",
  "planning",
  "running",
  "waiting_approval",
  "waiting_schedule",
  "completed",
  "failed",
  "cancelled",
] as const;

export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const JOB_STEP_KINDS = [
  "agent",
  "shell",
  "approval",
  "wait_until",
  "kpi_check",
] as const;

export const JobStepKindSchema = z.enum(JOB_STEP_KINDS);
export type JobStepKind = z.infer<typeof JobStepKindSchema>;

export const JOB_STEP_STATUSES = [
  "pending",
  "running",
  "waiting_approval",
  "waiting_schedule",
  "completed",
  "failed",
  "skipped",
] as const;

export const JobStepStatusSchema = z.enum(JOB_STEP_STATUSES);
export type JobStepStatus = z.infer<typeof JobStepStatusSchema>;

export const JobKpiTargetSchema = z.object({
  metricKey: z.string().trim().min(1),
  targetValue: z.number().finite().optional(),
  baselineValue: z.number().finite().optional(),
});

export type JobKpiTarget = z.infer<typeof JobKpiTargetSchema>;

export const JobStepSchema = z.object({
  id: z.string().trim().min(1),
  jobId: z.string().trim().min(1),
  seq: z.number().int().min(1),
  title: z.string().trim().min(1),
  kind: JobStepKindSchema,
  status: JobStepStatusSchema,
  prompt: z.string().optional(),
  command: z.string().optional(),
  metricKey: z.string().optional(),
  requiresApproval: z.boolean(),
  waitUntil: z.string().optional(),
  approvalId: z.string().optional(),
  output: z.string().optional(),
  error: z.string().optional(),
  costUsd: z.number().finite().min(0),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
});

export type JobStep = z.infer<typeof JobStepSchema>;

export const JobRecordSchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1),
  goal: z.string().trim().min(1),
  profileId: z.string().optional(),
  ownerActor: z.string().optional(),
  channelId: z.string().optional(),
  threadTs: z.string().optional(),
  status: JobStatusSchema,
  maxBudgetUsd: z.number().finite().min(0),
  spentUsd: z.number().finite().min(0),
  nextRunAt: z.string().optional(),
  kpiTarget: JobKpiTargetSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().optional(),
  lastError: z.string().optional(),
});

export type JobRecord = z.infer<typeof JobRecordSchema>;

export const JobEventSchema = z.object({
  id: z.string().trim().min(1),
  jobId: z.string().trim().min(1),
  stepId: z.string().optional(),
  type: z.string().trim().min(1),
  message: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string(),
});

export type JobEvent = z.infer<typeof JobEventSchema>;

export const CreateJobStepInputSchema = z.object({
  title: z.string().trim().min(1),
  kind: JobStepKindSchema,
  prompt: z.string().optional(),
  command: z.string().optional(),
  metricKey: z.string().optional(),
  requiresApproval: z.boolean().optional(),
  waitUntil: z.string().optional(),
});

export type CreateJobStepInput = z.infer<typeof CreateJobStepInputSchema>;

export const CreateJobInputSchema = z.object({
  title: z.string().trim().min(1),
  goal: z.string().trim().min(1),
  profileId: z.string().trim().min(1).optional(),
  ownerActor: z.string().trim().min(1).optional(),
  channelId: z.string().trim().min(1).optional(),
  threadTs: z.string().trim().min(1).optional(),
  maxBudgetUsd: z.number().finite().min(0).optional(),
  kpiTarget: JobKpiTargetSchema.optional(),
  steps: z.array(CreateJobStepInputSchema).optional(),
});

export type CreateJobInput = z.infer<typeof CreateJobInputSchema>;

export type JobWithDetails = {
  job: JobRecord;
  steps: JobStep[];
  events: JobEvent[];
};

/**
 * Deterministically scaffolds a clean 3-step autonomous outcome plan when
 * callers create a Job without providing explicit steps.
 */
export function buildDefaultJobSteps(
  goal: string,
  kpiTarget?: JobKpiTarget,
): CreateJobStepInput[] {
  const trimmedGoal = goal.trim();
  return [
    {
      title: "Research & plan",
      kind: "agent",
      prompt: `Research context, constraints, and draft a step-by-step plan for goal: ${trimmedGoal}`,
      requiresApproval: false,
    },
    {
      title: "Approval checkpoint before irreversible actions",
      kind: "approval",
      prompt: `Review the proposed plan and approve execution before irreversible actions for goal: ${trimmedGoal}`,
      requiresApproval: true,
    },
    {
      title: "Execute & verify outcome",
      kind: "agent",
      prompt: `Execute the approved plan and verify the final outcome for goal: ${trimmedGoal}`,
      ...(kpiTarget?.metricKey ? { metricKey: kpiTarget.metricKey } : {}),
      requiresApproval: false,
    },
  ];
}
