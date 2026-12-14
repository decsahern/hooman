import { z } from "zod";

export const ARTIFACT_TYPES = [
  "plan",
  "review",
  "report",
  "briefing",
  "meeting",
  "audit",
  "design",
] as const;

export const ArtifactTypeSchema = z.enum(ARTIFACT_TYPES);
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;

export const WORKFLOW_RUN_STATUSES = [
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "rejected",
] as const;

export const WorkflowRunStatusSchema = z.enum(WORKFLOW_RUN_STATUSES);
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatusSchema>;

export const WORKFLOW_STEP_STATUSES = [
  "ok",
  "failed",
  "skipped",
  "rejected",
  "awaiting_approval",
] as const;

export const WorkflowStepStatusSchema = z.enum(WORKFLOW_STEP_STATUSES);
export type WorkflowStepStatus = z.infer<typeof WorkflowStepStatusSchema>;

export const APPROVAL_STATUSES = ["pending", "approved", "rejected"] as const;

export const ApprovalStatusSchema = z.enum(APPROVAL_STATUSES);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const APPROVAL_DECISIONS = ["approved", "rejected"] as const;

export const ApprovalDecisionSchema = z.enum(APPROVAL_DECISIONS);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ShellStepSchema = z.object({
  id: z.string().trim().min(1),
  type: z.literal("shell"),
  command: z.string().trim().min(1),
  continueOnError: z.boolean().optional(),
  when: z.string().trim().min(1).optional(),
});

export type ShellStep = z.infer<typeof ShellStepSchema>;

export const AgentStepSchema = z.object({
  id: z.string().trim().min(1),
  type: z.literal("agent"),
  prompt: z.string().trim().min(1),
  mode: z.string().trim().min(1).optional(),
  continueOnError: z.boolean().optional(),
  when: z.string().trim().min(1).optional(),
});

export type AgentStep = z.infer<typeof AgentStepSchema>;

export const ParallelTaskSchema = z.object({
  kind: z.string().trim().min(1),
  query: z.string().trim().min(1),
  model: z.string().trim().min(1).optional(),
});

export type ParallelTask = z.infer<typeof ParallelTaskSchema>;

export const ParallelStepSchema = z.object({
  id: z.string().trim().min(1),
  type: z.literal("parallel"),
  tasks: z.array(ParallelTaskSchema).min(1),
  maxConcurrency: z.number().int().min(1).max(6).optional(),
  continueOnError: z.boolean().optional(),
  when: z.string().trim().min(1).optional(),
});

export type ParallelStep = z.infer<typeof ParallelStepSchema>;

export const ApprovalStepSchema = z.object({
  id: z.string().trim().min(1),
  type: z.literal("approval"),
  title: z.string().trim().min(1).optional(),
  prompt: z.string().trim().min(1),
  continueOnError: z.boolean().optional(),
  when: z.string().trim().min(1).optional(),
});

export type ApprovalStep = z.infer<typeof ApprovalStepSchema>;

export const ArtifactStepSchema = z.object({
  id: z.string().trim().min(1),
  type: z.literal("artifact"),
  artifactType: ArtifactTypeSchema,
  title: z.string().trim().min(1),
  content: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0, {
      message: "Artifact content must not be empty.",
    }),
  tags: z.array(z.string().trim().min(1)).optional(),
  continueOnError: z.boolean().optional(),
  when: z.string().trim().min(1).optional(),
});

export type ArtifactStep = z.infer<typeof ArtifactStepSchema>;

export const WorkflowStepSchema = z.discriminatedUnion("type", [
  ShellStepSchema,
  AgentStepSchema,
  ParallelStepSchema,
  ApprovalStepSchema,
  ArtifactStepSchema,
]);

export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

const WorkflowVarValueSchema = z
  .union([z.string(), z.number(), z.boolean()])
  .transform((value) => String(value));

export const WorkflowDefinitionSchema = z
  .object({
    name: z.string().trim().min(1),
    description: z.string().trim().min(1).optional(),
    scheduleCron: z.string().trim().min(1).optional(),
    vars: z.record(z.string(), WorkflowVarValueSchema).optional(),
    steps: z.array(WorkflowStepSchema).min(1),
  })
  .superRefine((definition, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < definition.steps.length; i++) {
      const step = definition.steps[i];
      if (!step) {
        continue;
      }
      if (seen.has(step.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "id"],
          message: `Duplicate workflow step id "${step.id}".`,
        });
      }
      seen.add(step.id);
    }
  });

export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

/**
 * Resolves a workflow's cron schedule from either top-level `scheduleCron` or
 * `vars.scheduleCron` (used by organization packs).
 */
export function resolveWorkflowScheduleCron(
  definition: Pick<WorkflowDefinition, "scheduleCron" | "vars">,
): string | undefined {
  const topLevel = definition.scheduleCron?.trim();
  if (topLevel) {
    return topLevel;
  }
  const fromVars = definition.vars?.scheduleCron?.trim();
  return fromVars || undefined;
}

export const WorkflowStepResultSchema = z.object({
  id: z.string().trim().min(1),
  runId: z.string().trim().min(1).optional(),
  stepIndex: z.number().int().min(0).optional(),
  type: z.string().trim().min(1),
  status: WorkflowStepStatusSchema,
  output: z.string(),
  artifactId: z.string().trim().min(1).optional(),
  artifactPath: z.string().trim().min(1).optional(),
  approvalId: z.string().trim().min(1).optional(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
});

export type WorkflowStepResult = z.infer<typeof WorkflowStepResultSchema>;

export const WorkflowRunRecordSchema = z.object({
  id: z.string().trim().min(1),
  workflowId: z.string().trim().min(1),
  workflowName: z.string().trim().min(1),
  status: WorkflowRunStatusSchema,
  currentStepIndex: z.number().int().min(0),
  pendingApprovalId: z.string().trim().min(1).optional(),
  cwd: z.string(),
  actor: z.string().trim().min(1).optional(),
  vars: z.record(z.string(), z.string()),
  definition: WorkflowDefinitionSchema,
  error: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().optional(),
});

export type WorkflowRunRecord = z.infer<typeof WorkflowRunRecordSchema>;

export type WorkflowRunWithSteps = {
  run: WorkflowRunRecord;
  steps: WorkflowStepResult[];
};

export const SaveWorkflowArtifactInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  runId: z.string().trim().min(1).optional(),
  stepId: z.string().trim().min(1).optional(),
  workflowName: z.string().trim().min(1).optional(),
  type: ArtifactTypeSchema,
  title: z.string().trim().min(1),
  content: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0, {
      message: "Artifact content must not be empty.",
    }),
  filePath: z.string().trim().min(1).optional(),
  actor: z.string().trim().min(1).optional(),
  tags: z.array(z.string().trim().min(1)).default([]),
  createdAt: z.string().optional(),
});

export type SaveWorkflowArtifactInput = z.input<
  typeof SaveWorkflowArtifactInputSchema
>;

export const WorkflowArtifactRecordSchema = z.object({
  id: z.string().trim().min(1),
  runId: z.string().trim().min(1).optional(),
  stepId: z.string().trim().min(1).optional(),
  workflowName: z.string().trim().min(1).optional(),
  type: ArtifactTypeSchema,
  title: z.string().trim().min(1),
  content: z.string(),
  preview: z.string(),
  filePath: z.string().trim().min(1).optional(),
  actor: z.string().trim().min(1).optional(),
  tags: z.array(z.string()),
  createdAt: z.string(),
});

export type WorkflowArtifactRecord = z.infer<
  typeof WorkflowArtifactRecordSchema
>;

export const ApprovalItemSchema = z.object({
  id: z.string().trim().min(1),
  status: ApprovalStatusSchema,
  source: z.string().trim().min(1),
  runId: z.string().trim().min(1).optional(),
  stepId: z.string().trim().min(1).optional(),
  toolName: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1),
  prompt: z.string().trim().min(1),
  payloadJson: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  decidedBy: z.string().trim().min(1).optional(),
  decisionNote: z.string().optional(),
  createdAt: z.string(),
  decidedAt: z.string().optional(),
});

export type ApprovalItem = z.infer<typeof ApprovalItemSchema>;
