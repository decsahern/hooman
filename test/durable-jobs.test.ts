import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalInbox } from "../src/console/approval-queue.js";
import {
  JobRunner,
  JobStore,
  jobsDbPath,
  type JobApprovalRequest,
  type JobProgressEvent,
} from "../src/core/jobs/index.js";

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hooman-jobs-test-"));
  tempDirs.push(dir);
  return jobsDbPath(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("durable multi-day outcome jobs engine", () => {
  it("creates jobs with deterministic 3-step scaffolding or explicit steps", () => {
    const store = new JobStore(":memory:");
    try {
      const scaffolded = store.createJob({
        title: "Reduce failed payment churn",
        goal: "Recover 15% of failed recurring invoices over 7 days",
        profileId: "growth",
        ownerActor: "operator@acme.test",
        channelId: "C12345",
        threadTs: "1700000000.000100",
        maxBudgetUsd: 12.5,
        kpiTarget: {
          metricKey: "failed_payment_recovery_pct",
          baselineValue: 22,
          targetValue: 37,
        },
      });

      expect(scaffolded.job.status).toBe("queued");
      expect(scaffolded.job.maxBudgetUsd).toBe(12.5);
      expect(scaffolded.job.spentUsd).toBe(0);
      expect(scaffolded.job.kpiTarget).toEqual({
        metricKey: "failed_payment_recovery_pct",
        baselineValue: 22,
        targetValue: 37,
      });
      expect(scaffolded.steps).toHaveLength(3);
      expect(scaffolded.steps[0]?.seq).toBe(1);
      expect(scaffolded.steps[0]?.title).toBe("Research & plan");
      expect(scaffolded.steps[0]?.kind).toBe("agent");
      expect(scaffolded.steps[0]?.requiresApproval).toBe(false);

      expect(scaffolded.steps[1]?.seq).toBe(2);
      expect(scaffolded.steps[1]?.title).toBe(
        "Approval checkpoint before irreversible actions",
      );
      expect(scaffolded.steps[1]?.kind).toBe("approval");
      expect(scaffolded.steps[1]?.requiresApproval).toBe(true);

      expect(scaffolded.steps[2]?.seq).toBe(3);
      expect(scaffolded.steps[2]?.title).toBe("Execute & verify outcome");
      expect(scaffolded.steps[2]?.kind).toBe("agent");
      expect(scaffolded.steps[2]?.metricKey).toBe(
        "failed_payment_recovery_pct",
      );

      expect(scaffolded.events).toHaveLength(1);
      expect(scaffolded.events[0]?.type).toBe("job_created");

      const explicit = store.createJob({
        title: "Custom multi-step rollout",
        goal: "Run migration, check metrics, and confirm stability",
        steps: [
          {
            title: "Run smoke check",
            kind: "shell",
            command: "echo ok",
          },
          {
            title: "Verify error rate",
            kind: "kpi_check",
            metricKey: "sentry_errors_7d",
          },
        ],
      });

      expect(explicit.steps).toHaveLength(2);
      expect(explicit.steps[0]?.kind).toBe("shell");
      expect(explicit.steps[0]?.command).toBe("echo ok");
      expect(explicit.steps[1]?.kind).toBe("kpi_check");
      expect(explicit.steps[1]?.metricKey).toBe("sentry_errors_7d");

      expect(store.listJobs({ status: "queued" })).toHaveLength(2);
      expect(store.listJobs({ limit: 1 })).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("persists state across SQLite close & reopen mid-job and completes after restart", async () => {
    const dbFile = makeTempDbPath();
    const executedSteps: string[] = [];

    // Phase 1: create and run up to the approval checkpoint, then close DB.
    let jobId = "";
    let approvalId = "";
    {
      const store1 = new JobStore(dbFile);
      try {
        const inbox = new ApprovalInbox({ ledgerDb: ":memory:" });
        const created = store1.createJob({
          title: "Onboarding email optimization",
          goal: "Ship improved Day-1 onboarding sequence",
          maxBudgetUsd: 8,
        });
        jobId = created.job.id;

        const runner1 = new JobRunner({
          store: store1,
          approvalInbox: inbox,
          executeAgentStep: async ({ step }) => {
            executedSteps.push(step.title);
            return { output: `Done: ${step.title}`, costUsd: 0.42 };
          },
        });

        const paused = await runner1.runJobOnce(
          jobId,
          "2026-12-01T10:00:00.000Z",
        );
        expect(paused?.job.status).toBe("waiting_approval");
        expect(paused?.job.spentUsd).toBe(0.42);
        expect(paused?.steps[0]?.status).toBe("completed");
        expect(paused?.steps[1]?.status).toBe("waiting_approval");
        expect(paused?.steps[1]?.approvalId).toBeTruthy();
        approvalId = paused?.steps[1]?.approvalId ?? "";
        expect(inbox.list("pending")).toHaveLength(1);
        expect(inbox.list("pending")[0]?.id).toBe(approvalId);
      } finally {
        store1.close();
      }
    }

    // Phase 2: reopen SQLite DB fresh, verify persisted state, approve, and finish.
    {
      const store2 = new JobStore(dbFile);
      try {
        const reloaded = store2.getJobWithDetails(jobId);
        expect(reloaded).not.toBeNull();
        expect(reloaded?.job.status).toBe("waiting_approval");
        expect(reloaded?.job.spentUsd).toBe(0.42);
        expect(reloaded?.steps[0]?.output).toBe("Done: Research & plan");
        expect(reloaded?.steps[1]?.approvalId).toBe(approvalId);

        const foundStep = store2.findStepByApprovalId(approvalId);
        expect(foundStep?.jobId).toBe(jobId);

        const runner2 = new JobRunner({
          store: store2,
          executeAgentStep: async ({ step }) => {
            executedSteps.push(step.title);
            return { output: `Executed: ${step.title}`, costUsd: 0.58 };
          },
        });

        const queued = await runner2.resumeFromApproval({
          approvalId,
          approved: true,
          decidedBy: "ceo@acme.test",
          note: "Looks good, proceed",
          nowIso: "2026-12-01T12:00:00.000Z",
        });
        expect(queued?.job.status).toBe("queued");
        expect(queued?.steps[1]?.status).toBe("completed");

        const tickResult = await runner2.tick("2026-12-01T12:05:00.000Z");
        expect(tickResult.processed).toBe(1);
        expect(tickResult.results[0]?.status).toBe("completed");

        const finalDetails = store2.getJobWithDetails(jobId);
        expect(finalDetails?.job.status).toBe("completed");
        expect(finalDetails?.job.spentUsd).toBe(1.0);
        expect(finalDetails?.job.completedAt).toBe("2026-12-01T12:05:00.000Z");
        expect(finalDetails?.steps.every((s) => s.status === "completed")).toBe(
          true,
        );
        expect(executedSteps).toEqual([
          "Research & plan",
          "Execute & verify outcome",
        ]);
      } finally {
        store2.close();
      }
    }
  });

  it("links approval metadata, pauses requiresApproval agent steps, and resumes to completion", async () => {
    const store = new JobStore(":memory:");
    try {
      const capturedRequests: JobApprovalRequest[] = [];
      const progressEvents: JobProgressEvent[] = [];
      const approvalInbox = {
        enqueue(input: JobApprovalRequest) {
          capturedRequests.push(input);
          return { id: "appr-custom-1" };
        },
      };

      const created = store.createJob({
        title: "Launch pricing experiment",
        goal: "Deploy pricing flag after sign-off",
        ownerActor: "pm@acme.test",
        steps: [
          {
            title: "Publish experiment flag",
            kind: "agent",
            prompt: "Toggle experiment flag for 10% of new signups",
            requiresApproval: true,
          },
        ],
      });

      const agentExec = vi.fn(async () => ({
        output: "Flag enabled for 10% cohort",
        costUsd: 0.25,
      }));

      const runner = new JobRunner({
        store,
        approvalInbox,
        executeAgentStep: agentExec,
        onProgress: (p) => {
          progressEvents.push(p);
        },
      });

      const paused = await runner.runJobOnce(
        created.job.id,
        "2026-12-02T09:00:00.000Z",
      );
      expect(paused?.job.status).toBe("waiting_approval");
      expect(paused?.steps[0]?.status).toBe("waiting_approval");
      expect(paused?.steps[0]?.approvalId).toBe("appr-custom-1");
      expect(agentExec).not.toHaveBeenCalled();

      expect(capturedRequests).toHaveLength(1);
      expect(capturedRequests[0]?.metadata).toEqual({
        jobId: created.job.id,
        stepId: created.steps[0]?.id,
        jobTitle: "Launch pricing experiment",
      });
      expect(
        progressEvents.some((e) => e.event.type === "approval_requested"),
      ).toBe(true);

      const completed = await runner.resumeFromApproval({
        approvalId: "appr-custom-1",
        approved: true,
        decidedBy: "approver@acme.test",
        runImmediately: true,
        nowIso: "2026-12-02T09:15:00.000Z",
      });
      expect(completed?.job.status).toBe("completed");
      expect(completed?.steps[0]?.status).toBe("completed");
      expect(completed?.steps[0]?.requiresApproval).toBe(false);
      expect(completed?.steps[0]?.output).toBe("Flag enabled for 10% cohort");
      expect(completed?.job.spentUsd).toBe(0.25);
      expect(agentExec).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });

  it("cancels job with audit trail when an approval request is denied", async () => {
    const store = new JobStore(":memory:");
    try {
      const inbox = new ApprovalInbox({ ledgerDb: ":memory:" });
      const created = store.createJob({
        title: "Bulk customer outreach",
        goal: "Send renewal reminders to churn-risk accounts",
      });

      const agentExec = vi.fn(async ({ step }) => ({
        output: `Ran ${step.title}`,
        costUsd: 0.1,
      }));

      const runner = new JobRunner({
        store,
        approvalInbox: inbox,
        executeAgentStep: agentExec,
      });

      const paused = await runner.runJobOnce(
        created.job.id,
        "2026-12-03T08:00:00.000Z",
      );
      const approvalId = paused?.steps[1]?.approvalId ?? "";
      expect(approvalId).toBeTruthy();

      inbox.decide(approvalId, "deny", "Hold until pricing update ships");
      const cancelled = await runner.resumeFromApproval({
        approvalId,
        approved: false,
        decidedBy: "vp-ops@acme.test",
        note: "Hold until pricing update ships",
        nowIso: "2026-12-03T08:30:00.000Z",
      });

      expect(cancelled?.job.status).toBe("cancelled");
      expect(cancelled?.job.lastError).toContain("Approval denied");
      expect(cancelled?.job.lastError).toContain("vp-ops@acme.test");
      expect(cancelled?.steps[1]?.status).toBe("failed");
      expect(cancelled?.steps[2]?.status).toBe("pending");
      expect(
        cancelled?.events.some(
          (e) =>
            e.type === "approval_denied" &&
            e.message.includes("Hold until pricing update ships"),
        ),
      ).toBe(true);

      // Cancelled jobs are never claimed again.
      expect(store.claimDueJobs("2026-12-03T09:00:00.000Z")).toHaveLength(0);
      expect(agentExec).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });

  it("pauses on multi-day wait_until and wakes cleanly once nowIso >= waitUntil", async () => {
    const store = new JobStore(":memory:");
    try {
      const wakeAt = "2026-12-07T09:00:00.000Z";
      const created = store.createJob({
        title: "72-hour post-launch KPI verification",
        goal: "Ship change, wait 3 days, verify conversion lift",
        steps: [
          {
            title: "Deploy landing page variant",
            kind: "shell",
            command: "deploy --variant=b",
          },
          {
            title: "Wait 3 days for statistical significance",
            kind: "wait_until",
            waitUntil: wakeAt,
          },
          {
            title: "Check signup conversion lift",
            kind: "kpi_check",
            metricKey: "signup_conversion_pct",
          },
        ],
      });

      const kpiExec = vi.fn(async ({ step }) => ({
        output: `Metric ${step.metricKey}: +4.2%`,
        costUsd: 0.05,
      }));

      const runner = new JobRunner({
        store,
        executeShellStep: async () => ({
          output: "Deployed variant B",
          costUsd: 0.02,
        }),
        evaluateKpiStep: kpiExec,
      });

      // Day 1: runs step 1, pauses on step 2 (wait_until).
      const day1 = await runner.tick("2026-12-04T09:00:00.000Z");
      expect(day1.processed).toBe(1);
      expect(day1.results[0]?.status).toBe("waiting_schedule");

      const afterDay1 = store.getJobWithDetails(created.job.id);
      expect(afterDay1?.job.status).toBe("waiting_schedule");
      expect(afterDay1?.job.nextRunAt).toBe(wakeAt);
      expect(afterDay1?.steps[0]?.status).toBe("completed");
      expect(afterDay1?.steps[1]?.status).toBe("waiting_schedule");
      expect(afterDay1?.steps[2]?.status).toBe("pending");
      expect(kpiExec).not.toHaveBeenCalled();

      // Day 2: still before waitUntil -> not claimed.
      const day2 = await runner.tick("2026-12-05T15:00:00.000Z");
      expect(day2.processed).toBe(0);
      expect(kpiExec).not.toHaveBeenCalled();

      // Day 4 (>= wakeAt): claimed, wait step completes, kpi_check executes, job finishes.
      const day4 = await runner.tick("2026-12-07T09:00:00.000Z");
      expect(day4.processed).toBe(1);
      expect(day4.results[0]?.status).toBe("completed");
      expect(kpiExec).toHaveBeenCalledTimes(1);

      const final = store.getJobWithDetails(created.job.id);
      expect(final?.job.status).toBe("completed");
      expect(final?.job.nextRunAt).toBeUndefined();
      expect(final?.steps.every((s) => s.status === "completed")).toBe(true);
      expect(final?.steps[2]?.output).toBe(
        "Metric signup_conversion_pct: +4.2%",
      );
      expect(final?.job.spentUsd).toBe(0.07);
    } finally {
      store.close();
    }
  });

  it("enforces hard maxBudgetUsd circuit breaker and halts before running further steps", async () => {
    const store = new JobStore(":memory:");
    try {
      const created = store.createJob({
        title: "Budget-guarded autonomous audit",
        goal: "Audit codebase within strict $1.00 spend cap",
        maxBudgetUsd: 1.0,
        steps: [
          { title: "Step 1: Initial scan", kind: "agent" },
          { title: "Step 2: Deep analysis", kind: "agent" },
          { title: "Step 3: Must never execute", kind: "agent" },
        ],
      });

      const executed: string[] = [];
      const runner = new JobRunner({
        store,
        executeAgentStep: async ({ step }) => {
          executed.push(step.title);
          if (step.seq === 1) {
            return { output: "Scan done", costUsd: 0.6 };
          }
          if (step.seq === 2) {
            return { output: "Analysis done", costUsd: 0.45 };
          }
          return { output: "Should not run", costUsd: 0.5 };
        },
      });

      const result = await runner.runJobOnce(
        created.job.id,
        "2026-12-08T10:00:00.000Z",
      );
      expect(result?.job.status).toBe("failed");
      expect(result?.job.spentUsd).toBe(1.05);
      expect(result?.job.lastError).toContain("max budget");
      expect(executed).toEqual([
        "Step 1: Initial scan",
        "Step 2: Deep analysis",
      ]);
      expect(result?.steps[0]?.status).toBe("completed");
      expect(result?.steps[1]?.status).toBe("completed");
      expect(result?.steps[2]?.status).toBe("pending");
      expect(result?.events.some((e) => e.type === "budget_exceeded")).toBe(
        true,
      );

      // Zero-budget job halts immediately before step 1.
      const zeroBudget = store.createJob({
        title: "Zero budget job",
        goal: "Should halt immediately",
        maxBudgetUsd: 0,
        steps: [{ title: "Blocked step", kind: "agent" }],
      });
      const zeroRes = await runner.runJobOnce(zeroBudget.job.id);
      expect(zeroRes?.job.status).toBe("failed");
      expect(zeroRes?.steps[0]?.status).toBe("pending");
      expect(zeroRes?.events.some((e) => e.type === "budget_exceeded")).toBe(
        true,
      );
    } finally {
      store.close();
    }
  });

  it("isolates job failures during tick and supports daemon startLoop lifecycle", async () => {
    const store = new JobStore(":memory:");
    try {
      const failingJob = store.createJob({
        title: "Flaky step job",
        goal: "Fails in step 1",
        steps: [{ title: "Explode", kind: "agent" }],
      });
      const healthyJob = store.createJob({
        title: "Healthy step job",
        goal: "Completes cleanly",
        steps: [{ title: "Succeed", kind: "agent" }],
      });

      const runner = new JobRunner({
        store,
        executeAgentStep: async ({ job }) => {
          if (job.id === failingJob.job.id) {
            throw new Error("Upstream API 503");
          }
          return { output: "All green", costUsd: 0.01 };
        },
      });

      const tick = await runner.tick("2026-12-09T10:00:00.000Z");
      expect(tick.processed).toBe(2);
      expect(store.getJob(failingJob.job.id)?.status).toBe("failed");
      expect(store.getJob(failingJob.job.id)?.lastError).toBe(
        "Upstream API 503",
      );
      expect(store.getJob(healthyJob.job.id)?.status).toBe("completed");

      const loop = runner.startLoop({ intervalMs: 60_000 });
      expect(typeof loop.stop).toBe("function");
      loop.stop();
      // Calling stop twice is safe and idempotent.
      loop.stop();
    } finally {
      store.close();
    }
  });
});
