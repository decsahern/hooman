import { randomUUID } from "node:crypto";
import type {
  JobEvent,
  JobRecord,
  JobStatus,
  JobStep,
  JobWithDetails,
} from "./schema.js";
import type { JobStore } from "./store.js";

export type JobStepExecutionResult = {
  output?: string;
  costUsd?: number;
  metadata?: Record<string, unknown>;
};

export type JobStepContext = {
  job: JobRecord;
  step: JobStep;
  previousSteps: JobStep[];
  nowIso: string;
};

export type JobProgressEvent = {
  job: JobRecord;
  step?: JobStep;
  event: JobEvent;
};

export type JobApprovalRequest = {
  title: string;
  summary: string;
  toolName?: string;
  actor?: string;
  metadata?: Record<string, unknown>;
};

export type JobApprovalInbox = {
  enqueue(input: JobApprovalRequest): { id: string } | Promise<{ id: string }>;
};

export type JobStepExecutor = (
  ctx: JobStepContext,
) => Promise<JobStepExecutionResult | string>;

export type JobRunnerOptions = {
  store: JobStore;
  approvalInbox?: JobApprovalInbox;
  executeAgentStep?: JobStepExecutor;
  executeShellStep?: JobStepExecutor;
  evaluateKpiStep?: JobStepExecutor;
  onProgress?: (progress: JobProgressEvent) => void | Promise<void>;
};

export type ResumeFromApprovalInput = {
  approvalId: string;
  approved: boolean;
  decidedBy?: string;
  note?: string;
  runImmediately?: boolean;
  nowIso?: string;
};

export type JobTickItemResult = {
  jobId: string;
  status: JobStatus;
  error?: string;
};

export type JobTickResult = {
  nowIso: string;
  processed: number;
  results: JobTickItemResult[];
};

export type JobLoopHandle = {
  stop(): void;
};

const TERMINAL_JOB_STATUSES = new Set<JobStatus>([
  "completed",
  "failed",
  "cancelled",
]);

function normalizeIso(value?: string): string {
  if (!value) {
    return new Date().toISOString();
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Number(value.toFixed(6));
}

function normalizeStepResult(raw: JobStepExecutionResult | string): Required<
  Pick<JobStepExecutionResult, "output" | "costUsd">
> & {
  metadata?: Record<string, unknown>;
} {
  if (typeof raw === "string") {
    return { output: raw, costUsd: 0 };
  }
  return {
    output: raw.output ?? "",
    costUsd: roundUsd(raw.costUsd ?? 0),
    ...(raw.metadata ? { metadata: raw.metadata } : {}),
  };
}

/**
 * Durable autonomous Job runner. Advances multi-day outcome jobs step-by-step,
 * enforcing hard budget caps, schedule waits, and human approval checkpoints.
 */
export class JobRunner {
  private readonly store: JobStore;
  private readonly approvalInbox?: JobApprovalInbox;
  private readonly executeAgentStep?: JobStepExecutor;
  private readonly executeShellStep?: JobStepExecutor;
  private readonly evaluateKpiStep?: JobStepExecutor;
  private readonly onProgress?: (
    progress: JobProgressEvent,
  ) => void | Promise<void>;

  public constructor(options: JobRunnerOptions) {
    this.store = options.store;
    this.approvalInbox = options.approvalInbox;
    this.executeAgentStep = options.executeAgentStep;
    this.executeShellStep = options.executeShellStep;
    this.evaluateKpiStep = options.evaluateKpiStep;
    this.onProgress = options.onProgress;
  }

  private async emitProgress(
    job: JobRecord,
    event: JobEvent,
    step?: JobStep,
  ): Promise<void> {
    if (!this.onProgress) {
      return;
    }
    try {
      await this.onProgress({
        job,
        ...(step ? { step } : {}),
        event,
      });
    } catch {
      // Progress callbacks are best-effort and must never corrupt durable state.
    }
  }

  /**
   * Claims and advances all currently due jobs one-by-one with per-job error
   * isolation so a failure in one job cannot stall unrelated jobs.
   */
  public async tick(nowIso?: string): Promise<JobTickResult> {
    const now = normalizeIso(nowIso);
    const dueJobs = this.store.claimDueJobs(now);
    const results: JobTickItemResult[] = [];

    for (const job of dueJobs) {
      try {
        const updated = await this.runJobOnce(job.id, now);
        results.push({
          jobId: job.id,
          status: updated?.job.status ?? job.status,
          ...(updated?.job.lastError ? { error: updated.job.lastError } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const failed = this.store.updateJob(job.id, {
          status: "failed",
          lastError: msg,
          nextRunAt: null,
          updatedAt: now,
        });
        const evt = this.store.appendEvent({
          jobId: job.id,
          type: "job_error",
          message: `Unhandled job runner error: ${msg}`,
          createdAt: now,
        });
        if (failed) {
          await this.emitProgress(failed, evt);
        }
        results.push({
          jobId: job.id,
          status: failed?.status ?? "failed",
          error: msg,
        });
      }
    }

    return {
      nowIso: now,
      processed: results.length,
      results,
    };
  }

  /**
   * Advances a single job sequentially until it completes, pauses for approval
   * or schedule, exceeds its budget cap, or encounters a step failure.
   */
  public async runJobOnce(
    jobId: string,
    nowIso?: string,
  ): Promise<JobWithDetails | null> {
    const now = normalizeIso(nowIso);
    const initial = this.store.getJobWithDetails(jobId);
    if (!initial) {
      return null;
    }

    let job = initial.job;
    if (
      TERMINAL_JOB_STATUSES.has(job.status) ||
      job.status === "waiting_approval"
    ) {
      return initial;
    }

    if (job.status === "waiting_schedule" && job.nextRunAt) {
      const nextMs = Date.parse(job.nextRunAt);
      const nowMs = Date.parse(now);
      if (!Number.isNaN(nextMs) && !Number.isNaN(nowMs) && nextMs > nowMs) {
        return initial;
      }
    }

    const previousStatus = job.status;
    job =
      this.store.updateJob(job.id, {
        status: "running",
        nextRunAt: null,
        lastError: null,
        updatedAt: now,
      }) ?? job;

    const transitionEventType =
      previousStatus === "running"
        ? "job_recovered"
        : previousStatus === "waiting_schedule"
          ? "job_resumed"
          : "job_started";
    const startEvt = this.store.appendEvent({
      jobId: job.id,
      type: transitionEventType,
      message: `Job ${transitionEventType.replace("job_", "")}: ${job.title}`,
      createdAt: now,
    });
    await this.emitProgress(job, startEvt);

    const steps = [...initial.steps];

    for (let i = 0; i < steps.length; i += 1) {
      const current = steps[i];
      if (!current) {
        continue;
      }

      if (current.status === "completed" || current.status === "skipped") {
        continue;
      }

      if (current.status === "failed") {
        const msg =
          current.error ?? `Step #${current.seq} (${current.title}) failed.`;
        job =
          this.store.updateJob(job.id, {
            status: "failed",
            lastError: msg,
            nextRunAt: null,
            updatedAt: now,
          }) ?? job;
        return this.store.getJobWithDetails(job.id);
      }

      // Hard maxBudgetUsd circuit breaker evaluated before any further step runs.
      if (job.spentUsd >= job.maxBudgetUsd) {
        const msg = `Job halted: spent $${job.spentUsd.toFixed(4)} reached max budget $${job.maxBudgetUsd.toFixed(4)}.`;
        job =
          this.store.updateJob(job.id, {
            status: "failed",
            lastError: msg,
            nextRunAt: null,
            updatedAt: now,
          }) ?? job;
        const budgetEvt = this.store.appendEvent({
          jobId: job.id,
          stepId: current.id,
          type: "budget_exceeded",
          message: msg,
          metadata: {
            spentUsd: job.spentUsd,
            maxBudgetUsd: job.maxBudgetUsd,
            haltedAtStepSeq: current.seq,
          },
          createdAt: now,
        });
        await this.emitProgress(job, budgetEvt, current);
        return this.store.getJobWithDetails(job.id);
      }

      // Schedule wait step: pause cleanly until waitUntil <= now.
      if (current.kind === "wait_until") {
        if (current.waitUntil) {
          const targetMs = Date.parse(current.waitUntil);
          const nowMs = Date.parse(now);
          if (
            !Number.isNaN(targetMs) &&
            !Number.isNaN(nowMs) &&
            targetMs > nowMs
          ) {
            const waitingStep =
              this.store.updateStep(current.id, {
                status: "waiting_schedule",
                startedAt: current.startedAt ?? now,
              }) ?? current;
            job =
              this.store.updateJob(job.id, {
                status: "waiting_schedule",
                nextRunAt: current.waitUntil,
                updatedAt: now,
              }) ?? job;
            const waitEvt = this.store.appendEvent({
              jobId: job.id,
              stepId: waitingStep.id,
              type: "waiting_schedule",
              message: `Waiting until ${current.waitUntil} for step: ${current.title}`,
              metadata: {
                waitUntil: current.waitUntil,
                stepSeq: current.seq,
              },
              createdAt: now,
            });
            await this.emitProgress(job, waitEvt, waitingStep);
            return this.store.getJobWithDetails(job.id);
          }
        }

        if (!current.requiresApproval) {
          const doneStep =
            this.store.updateStep(current.id, {
              status: "completed",
              startedAt: current.startedAt ?? now,
              completedAt: now,
              output: current.waitUntil
                ? `Schedule reached (${current.waitUntil})`
                : "Schedule condition satisfied",
            }) ?? current;
          steps[i] = doneStep;
          const doneEvt = this.store.appendEvent({
            jobId: job.id,
            stepId: doneStep.id,
            type: "step_completed",
            message: `Completed wait step: ${doneStep.title}`,
            metadata: {
              kind: doneStep.kind,
              waitUntil: doneStep.waitUntil,
            },
            createdAt: now,
          });
          await this.emitProgress(job, doneEvt, doneStep);
          continue;
        }
      }

      // Human approval gate (explicit approval step or requiresApproval flag).
      if (current.kind === "approval" || current.requiresApproval) {
        if (current.status === "waiting_approval" && current.approvalId) {
          job =
            this.store.updateJob(job.id, {
              status: "waiting_approval",
              nextRunAt: null,
              updatedAt: now,
            }) ?? job;
          return this.store.getJobWithDetails(job.id);
        }

        const summary =
          current.prompt?.trim() ||
          `Approval required for job "${job.title}" step #${current.seq} (${current.title}). Goal: ${job.goal}`;
        let approvalId: string;
        if (this.approvalInbox) {
          const item = await this.approvalInbox.enqueue({
            title: `${job.title}: ${current.title}`,
            summary,
            toolName: `job:${current.kind}`,
            actor: job.ownerActor ?? job.profileId ?? "job-runner",
            metadata: {
              jobId: job.id,
              stepId: current.id,
              jobTitle: job.title,
            },
          });
          approvalId = item.id;
        } else {
          approvalId = randomUUID();
        }

        const pausedStep =
          this.store.updateStep(current.id, {
            status: "waiting_approval",
            approvalId,
            startedAt: current.startedAt ?? now,
          }) ?? current;
        job =
          this.store.updateJob(job.id, {
            status: "waiting_approval",
            nextRunAt: null,
            updatedAt: now,
          }) ?? job;
        const approvalEvt = this.store.appendEvent({
          jobId: job.id,
          stepId: pausedStep.id,
          type: "approval_requested",
          message: `Approval requested for step: ${pausedStep.title}`,
          metadata: {
            approvalId,
            jobId: job.id,
            stepId: pausedStep.id,
            jobTitle: job.title,
          },
          createdAt: now,
        });
        await this.emitProgress(job, approvalEvt, pausedStep);
        return this.store.getJobWithDetails(job.id);
      }

      // Executable step kinds: agent, shell, kpi_check.
      const runningStep =
        this.store.updateStep(current.id, {
          status: "running",
          startedAt: current.startedAt ?? now,
          error: null,
        }) ?? current;
      steps[i] = runningStep;

      const stepStartEvt = this.store.appendEvent({
        jobId: job.id,
        stepId: runningStep.id,
        type: "step_started",
        message: `Started ${runningStep.kind} step: ${runningStep.title}`,
        metadata: { kind: runningStep.kind, seq: runningStep.seq },
        createdAt: now,
      });
      await this.emitProgress(job, stepStartEvt, runningStep);

      const ctx: JobStepContext = {
        job,
        step: runningStep,
        previousSteps: steps.slice(0, i),
        nowIso: now,
      };

      try {
        const rawResult = await this.executeStep(ctx);
        const normalized = normalizeStepResult(rawResult);
        const newStepCost = roundUsd(runningStep.costUsd + normalized.costUsd);
        const newSpentUsd = roundUsd(job.spentUsd + normalized.costUsd);

        const doneStep =
          this.store.updateStep(runningStep.id, {
            status: "completed",
            output: normalized.output,
            costUsd: newStepCost,
            completedAt: now,
          }) ?? runningStep;
        steps[i] = doneStep;

        job =
          this.store.updateJob(job.id, {
            spentUsd: newSpentUsd,
            updatedAt: now,
          }) ?? job;

        const doneEvt = this.store.appendEvent({
          jobId: job.id,
          stepId: doneStep.id,
          type: "step_completed",
          message: `Completed ${doneStep.kind} step: ${doneStep.title}`,
          metadata: {
            kind: doneStep.kind,
            costUsd: normalized.costUsd,
            spentUsd: newSpentUsd,
            ...(normalized.metadata ?? {}),
          },
          createdAt: now,
        });
        await this.emitProgress(job, doneEvt, doneStep);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const failedStep =
          this.store.updateStep(runningStep.id, {
            status: "failed",
            error: errMsg,
            completedAt: now,
          }) ?? runningStep;
        steps[i] = failedStep;

        job =
          this.store.updateJob(job.id, {
            status: "failed",
            lastError: errMsg,
            nextRunAt: null,
            updatedAt: now,
          }) ?? job;

        const failEvt = this.store.appendEvent({
          jobId: job.id,
          stepId: failedStep.id,
          type: "step_failed",
          message: `Step failed (${failedStep.title}): ${errMsg}`,
          metadata: { kind: failedStep.kind, error: errMsg },
          createdAt: now,
        });
        await this.emitProgress(job, failEvt, failedStep);
        return this.store.getJobWithDetails(job.id);
      }
    }

    // All steps finished cleanly.
    job =
      this.store.updateJob(job.id, {
        status: "completed",
        completedAt: now,
        nextRunAt: null,
        lastError: null,
        updatedAt: now,
      }) ?? job;
    const completedEvt = this.store.appendEvent({
      jobId: job.id,
      type: "job_completed",
      message: `Job completed: ${job.title}`,
      metadata: {
        spentUsd: job.spentUsd,
        stepCount: steps.length,
      },
      createdAt: now,
    });
    await this.emitProgress(job, completedEvt);
    return this.store.getJobWithDetails(job.id);
  }

  private async executeStep(
    ctx: JobStepContext,
  ): Promise<JobStepExecutionResult | string> {
    const { step, job } = ctx;
    if (step.kind === "agent") {
      if (this.executeAgentStep) {
        return await this.executeAgentStep(ctx);
      }
      return {
        output: `Completed agent step: ${step.title}`,
        costUsd: 0,
      };
    }

    if (step.kind === "shell") {
      if (this.executeShellStep) {
        return await this.executeShellStep(ctx);
      }
      return {
        output: `No shell executor configured; recorded dry-run for: ${step.command ?? step.title}`,
        costUsd: 0,
      };
    }

    if (step.kind === "kpi_check") {
      if (this.evaluateKpiStep) {
        return await this.evaluateKpiStep(ctx);
      }
      const metric = step.metricKey ?? job.kpiTarget?.metricKey ?? "unknown";
      return {
        output: `Evaluated KPI check (${metric}) for step: ${step.title}`,
        costUsd: 0,
      };
    }

    return {
      output: `Completed step: ${step.title}`,
      costUsd: 0,
    };
  }

  /**
   * Resumes or cancels a paused Job after a human approval decision.
   * Returns `null` if `approvalId` does not belong to any stored Job step.
   */
  public async resumeFromApproval(
    input: ResumeFromApprovalInput,
  ): Promise<JobWithDetails | null> {
    const now = normalizeIso(input.nowIso);
    const step = this.store.findStepByApprovalId(input.approvalId);
    if (!step) {
      return null;
    }
    const existingJob = this.store.getJob(step.jobId);
    if (!existingJob) {
      return null;
    }

    // Idempotency guard if already decided.
    if (
      step.status !== "waiting_approval" &&
      existingJob.status !== "waiting_approval"
    ) {
      return this.store.getJobWithDetails(existingJob.id);
    }

    const actorSuffix = input.decidedBy?.trim()
      ? ` by ${input.decidedBy.trim()}`
      : "";
    const noteSuffix = input.note?.trim() ? `: ${input.note.trim()}` : "";

    if (input.approved) {
      const approvalMessage = `Approval granted${actorSuffix}${noteSuffix}`;
      const updatedStep =
        step.kind === "approval"
          ? (this.store.updateStep(step.id, {
              status: "completed",
              requiresApproval: false,
              output: approvalMessage,
              completedAt: now,
            }) ?? step)
          : (this.store.updateStep(step.id, {
              status: "pending",
              requiresApproval: false,
            }) ?? step);

      const updatedJob =
        this.store.updateJob(existingJob.id, {
          status: "queued",
          nextRunAt: null,
          lastError: null,
          updatedAt: now,
        }) ?? existingJob;

      const evt = this.store.appendEvent({
        jobId: updatedJob.id,
        stepId: updatedStep.id,
        type: "approval_granted",
        message: approvalMessage,
        metadata: {
          approvalId: input.approvalId,
          ...(input.decidedBy ? { decidedBy: input.decidedBy } : {}),
          ...(input.note ? { note: input.note } : {}),
        },
        createdAt: now,
      });
      await this.emitProgress(updatedJob, evt, updatedStep);

      if (input.runImmediately) {
        return await this.runJobOnce(updatedJob.id, now);
      }
      return this.store.getJobWithDetails(updatedJob.id);
    }

    const denialMessage = `Approval denied${actorSuffix}${noteSuffix}`;
    const failedStep =
      this.store.updateStep(step.id, {
        status: "failed",
        error: denialMessage,
        completedAt: now,
      }) ?? step;
    const cancelledJob =
      this.store.updateJob(existingJob.id, {
        status: "cancelled",
        lastError: denialMessage,
        completedAt: now,
        nextRunAt: null,
        updatedAt: now,
      }) ?? existingJob;
    const evt = this.store.appendEvent({
      jobId: cancelledJob.id,
      stepId: failedStep.id,
      type: "approval_denied",
      message: denialMessage,
      metadata: {
        approvalId: input.approvalId,
        ...(input.decidedBy ? { decidedBy: input.decidedBy } : {}),
        ...(input.note ? { note: input.note } : {}),
      },
      createdAt: now,
    });
    await this.emitProgress(cancelledJob, evt, failedStep);
    return this.store.getJobWithDetails(cancelledJob.id);
  }

  /**
   * Starts a background polling loop for daemon integration. Overlapping ticks
   * are prevented and the timer is unref'd so clean process exits are not blocked.
   */
  public startLoop(options?: {
    intervalMs?: number;
    onError?: (err: unknown) => void;
  }): JobLoopHandle {
    const intervalMs = Math.max(50, options?.intervalMs ?? 30_000);
    let stopped = false;
    let ticking = false;

    const timer = setInterval(() => {
      if (stopped || ticking) {
        return;
      }
      ticking = true;
      void this.tick()
        .catch((err: unknown) => {
          options?.onError?.(err);
        })
        .finally(() => {
          ticking = false;
        });
    }, intervalMs);

    timer.unref?.();

    return {
      stop(): void {
        if (stopped) {
          return;
        }
        stopped = true;
        clearInterval(timer);
      },
    };
  }
}
