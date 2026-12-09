import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalInbox } from "../src/console/approval-queue.js";
import { createConsoleServer } from "../src/console/server.js";
import {
  isHarnessControlCommand,
  runHarnessControlCommand,
} from "../src/core/commands/harness-commands.js";
import { ExecutionLedger } from "../src/core/governance/ledger.js";
import {
  clearSlackUserCache,
  createSlackRiverServer,
} from "../src/daemon/channels/index.js";
import type { DaemonProfile } from "../src/daemon/profiles/schema.js";

const SIGNING_SECRET = "test-turnaround-slack-secret";
const BOT_TOKEN = "xoxb-turnaround-test-token";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function signSlackRequest(
  rawBody: string,
  secret: string = SIGNING_SECRET,
  timestampSec: number = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const ts = String(timestampSec);
  const sig = `v0=${createHmac("sha256", secret)
    .update(`v0:${ts}:${rawBody}`)
    .digest("hex")}`;
  return {
    "x-slack-request-timestamp": ts,
    "x-slack-signature": sig,
  };
}

function writePeopleDirectory(dir: string): void {
  mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
  writeFileSync(
    join(dir, ".hooman", "org", "people.json"),
    JSON.stringify(
      {
        members: [
          {
            id: "lead@acme.com",
            name: "Turnaround Lead",
            role: "approver",
            channelIds: ["U_LEAD"],
            scopes: ["approver"],
            canApprove: true,
          },
          {
            id: "ops@acme.com",
            name: "Ops Manager",
            role: "operator",
            channelIds: ["U_OPS"],
            scopes: ["operator"],
            canApprove: false,
          },
          {
            id: "viewer@acme.com",
            name: "Read Only Viewer",
            role: "viewer",
            channelIds: ["U_VIEWER"],
            scopes: [],
            canApprove: false,
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
}

function createMockSlackFetch(
  users: Record<string, { email?: string; displayName?: string }>,
): {
  fetchImpl: typeof fetch;
  postedMessages: Array<{
    channel: string;
    thread_ts?: string;
    text: string;
    blocks?: unknown[];
  }>;
  responseUrlPosts: Array<{ url: string; body: Record<string, unknown> }>;
} {
  const postedMessages: Array<{
    channel: string;
    thread_ts?: string;
    text: string;
    blocks?: unknown[];
  }> = [];
  const responseUrlPosts: Array<{
    url: string;
    body: Record<string, unknown>;
  }> = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.startsWith("https://slack.com/api/users.info")) {
      const parsed = new URL(url);
      const userId = parsed.searchParams.get("user") ?? "";
      const entry = users[userId];
      if (!entry) {
        return new Response(
          JSON.stringify({ ok: false, error: "user_not_found" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          user: {
            id: userId,
            real_name: entry.displayName ?? userId,
            profile: {
              email: entry.email,
              display_name: entry.displayName ?? userId,
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (url === "https://slack.com/api/chat.postMessage") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        channel: string;
        thread_ts?: string;
        text: string;
        blocks?: unknown[];
      };
      postedMessages.push(body);
      return new Response(JSON.stringify({ ok: true, ts: "1700000001.0001" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.startsWith("https://hooks.slack.com/actions/")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      responseUrlPosts.push({ url, body });
      return new Response("ok", { status: 200 });
    }

    return new Response("not found", { status: 404 });
  };

  return { fetchImpl, postedMessages, responseUrlPosts };
}

function makeTestProfile(): DaemonProfile {
  return {
    id: "turnaround-ops",
    name: "Turnaround Ops",
    mode: "agent",
    channelPolicy: {
      allowedChannels: ["C_OPS"],
      allowDm: true,
      failClosed: true,
    },
  };
}

afterEach(() => {
  clearSlackUserCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Cockpit Jobs + KPI Scorecard + Slack Turnaround Integration", () => {
  it("runs /api/jobs, auto-resumes paused job via /api/approvals/decide, and serves /api/kpi/scorecard + /api/kpi/report", async () => {
    const dir = makeTempDir("hooman-cockpit-jobs-kpi-");
    const ledgerPath = join(dir, ".hooman", "ledger.sqlite");
    const jobsPath = join(dir, ".hooman", "jobs.sqlite");
    const kpiPath = join(dir, ".hooman", "kpi.sqlite");
    const knowledgePath = join(dir, ".hooman", "knowledge.sqlite");

    // Seed real AI spend into ExecutionLedger so scorecard joins live spend
    const ledger = new ExecutionLedger(ledgerPath);
    try {
      ledger.record({
        actor: "ops-agent",
        eventType: "turn_start",
        costUsd: 25.0,
        inputTokens: 12000,
        outputTokens: 3500,
      });
      ledger.record({
        actor: "ops-agent",
        eventType: "tool_call",
        toolName: "stripe_dunning_audit",
        costUsd: 15.0,
      });
    } finally {
      ledger.close();
    }

    const executedSteps: string[] = [];
    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: knowledgePath,
      ledgerDb: ledgerPath,
      jobsDb: jobsPath,
      kpiDb: kpiPath,
      jobStepExecutors: {
        executeAgentStep: async ({ step }) => {
          executedSteps.push(step.title);
          return {
            output: `Executed ${step.title}`,
            costUsd: 0.25,
          };
        },
      },
    });

    const { host, port } = await srv.start();
    const base = `http://${host}:${port}`;

    try {
      // 1. UI HTML includes Jobs & margin tab and Export Board / LP report action
      const uiRes = await fetch(`${base}/`);
      expect(uiRes.status).toBe(200);
      const html = await uiRes.text();
      expect(html).toContain('data-tab="jobs"');
      expect(html).toContain("Jobs &amp; margin");
      expect(html).toContain("Export Board / LP report");

      // 2. Create a multi-day Job via POST /api/jobs
      const createRes = await fetch(`${base}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Failed Payment Recovery Sprint",
          goal: "Recover failed subscription invoices and verify recovery rate",
          maxBudgetUsd: 10,
          kpiTarget: {
            metricKey: "failed_payment_recovery_pct",
            targetValue: 75,
          },
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        ok: boolean;
        job: { id: string; status: string };
        steps: Array<{ seq: number; kind: string; status: string }>;
      };
      expect(created.ok).toBe(true);
      expect(created.job.status).toBe("queued");
      expect(created.steps).toHaveLength(3);

      // 3. Advance due jobs via POST /api/jobs/tick -> runs Step 1, pauses on Step 2 approval
      const tickRes = await fetch(`${base}/api/jobs/tick`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(tickRes.status).toBe(200);
      const tickData = (await tickRes.json()) as {
        ok: boolean;
        processed: number;
        results: Array<{ jobId: string; status: string }>;
      };
      expect(tickData.ok).toBe(true);
      expect(tickData.processed).toBe(1);
      expect(tickData.results[0]?.status).toBe("waiting_approval");
      expect(executedSteps).toEqual(["Research & plan"]);

      // 4. Verify pending approval exists in Cockpit Approval Inbox
      const approvalsRes = await fetch(`${base}/api/approvals?status=pending`);
      const approvalsData = (await approvalsRes.json()) as {
        approvals: Array<{ id: string; title: string; status: string }>;
      };
      expect(approvalsData.approvals).toHaveLength(1);
      const approvalId = approvalsData.approvals[0]!.id;

      // 5. Approve via POST /api/approvals/decide -> auto-resumes and completes the paused Job!
      const decideRes = await fetch(`${base}/api/approvals/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: approvalId,
          decision: "allow",
          note: "Approved by CFO",
        }),
      });
      expect(decideRes.status).toBe(200);
      const decideData = (await decideRes.json()) as {
        approval: { id: string; status: string };
        job?: { id: string; status: string; spentUsd: number };
      };
      expect(decideData.approval.status).toBe("allowed");
      expect(decideData.job?.id).toBe(created.job.id);
      expect(decideData.job?.status).toBe("completed");
      expect(decideData.job?.spentUsd).toBeCloseTo(0.5, 4);
      expect(executedSteps).toEqual([
        "Research & plan",
        "Execute & verify outcome",
      ]);

      // 6. Verify GET /api/jobs reflects completed job + stepsSummary
      const listRes = await fetch(`${base}/api/jobs`);
      expect(listRes.status).toBe(200);
      const listData = (await listRes.json()) as {
        jobs: Array<{
          id: string;
          status: string;
          stepsSummary: { total: number; completed: number };
        }>;
      };
      expect(listData.jobs).toHaveLength(1);
      expect(listData.jobs[0]?.status).toBe("completed");
      expect(listData.jobs[0]?.stepsSummary.completed).toBe(3);

      // 7. Record KPI baseline + current values via POST /api/kpi/record
      const kpiPayloads = [
        { metricKey: "mrr_usd", value: 100000, isBaseline: true },
        { metricKey: "mrr_usd", value: 118000 },
        { metricKey: "monthly_churn_pct", value: 5.2, isBaseline: true },
        { metricKey: "monthly_churn_pct", value: 3.1 },
        { metricKey: "hours_saved_30d", value: 80 },
        { metricKey: "estimated_margin_impact_usd", value: 8000 },
      ];
      for (const payload of kpiPayloads) {
        const recRes = await fetch(`${base}/api/kpi/record`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        expect(recRes.status).toBe(201);
      }

      // 8. Fetch live scorecard joined with ExecutionLedger ($40 AI spend -> 200x ROI)
      const scRes = await fetch(
        `${base}/api/kpi/scorecard?orgName=Acme%20Holdings`,
      );
      expect(scRes.status).toBe(200);
      const scData = (await scRes.json()) as {
        scorecard: {
          orgName: string;
          totals: { improvedCount: number; regressedCount: number };
          aiRoi: {
            aiSpendUsd: number;
            estimatedMarginImpactUsd: number;
            roiMultiple: number;
          };
        };
        standardKpis: Array<{ metricKey: string }>;
      };
      expect(scData.scorecard.orgName).toBe("Acme Holdings");
      expect(scData.scorecard.totals.improvedCount).toBe(2);
      expect(scData.scorecard.totals.regressedCount).toBe(0);
      expect(scData.scorecard.aiRoi.aiSpendUsd).toBe(40);
      expect(scData.scorecard.aiRoi.estimatedMarginImpactUsd).toBe(8000);
      expect(scData.scorecard.aiRoi.roiMultiple).toBe(200);
      expect(scData.standardKpis.length).toBeGreaterThanOrEqual(18);

      // 9. Export Board / LP Turnaround Report (JSON + Markdown)
      const repRes = await fetch(
        `${base}/api/kpi/report?orgName=Acme%20Holdings`,
      );
      expect(repRes.status).toBe(200);
      const repData = (await repRes.json()) as {
        scorecard: { orgName: string };
        markdown: string;
      };
      expect(repData.scorecard.orgName).toBe("Acme Holdings");
      expect(repData.markdown).toContain(
        "# Value-Creation & Margin Turnaround Report — Acme Holdings",
      );
      expect(repData.markdown).toContain("200.00x");
      expect(repData.markdown).toContain("## Active Autonomous Jobs");
      expect(repData.markdown).toContain("Failed Payment Recovery Sprint");
    } finally {
      await srv.close();
    }
  });

  it("enforces RBAC on Cockpit Jobs & KPI write routes when enterprise auth is enabled", async () => {
    const dir = makeTempDir("hooman-cockpit-jobs-rbac-");
    writePeopleDirectory(dir);
    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      jobsDb: ":memory:",
      kpiDb: ":memory:",
      ledgerDb: join(dir, ".hooman", "ledger.sqlite"),
      knowledgeDb: join(dir, ".hooman", "knowledge.sqlite"),
      trustProxyHeaders: true,
    });
    const { host, port } = await srv.start();
    const base = `http://${host}:${port}`;

    try {
      // Viewer can read /api/jobs and /api/kpi/scorecard
      const viewerList = await fetch(`${base}/api/jobs`, {
        headers: { "x-forwarded-email": "viewer@acme.com" },
      });
      expect(viewerList.status).toBe(200);

      // Viewer is forbidden from creating jobs or recording KPIs
      const viewerCreate = await fetch(`${base}/api/jobs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "viewer@acme.com",
        },
        body: JSON.stringify({ goal: "Unauthorized job" }),
      });
      expect(viewerCreate.status).toBe(403);

      const viewerKpi = await fetch(`${base}/api/kpi/record`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "viewer@acme.com",
        },
        body: JSON.stringify({ metricKey: "mrr_usd", value: 1000 }),
      });
      expect(viewerKpi.status).toBe(403);

      // Operator can create jobs and record KPIs
      const opCreate = await fetch(`${base}/api/jobs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "ops@acme.com",
        },
        body: JSON.stringify({ goal: "Automate ticket triage" }),
      });
      expect(opCreate.status).toBe(201);

      const opKpi = await fetch(`${base}/api/kpi/record`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "ops@acme.com",
        },
        body: JSON.stringify({ metricKey: "mrr_usd", value: 50000 }),
      });
      expect(opKpi.status).toBe(201);
    } finally {
      await srv.close();
    }
  });

  it("supports Slack @river job start/list/status and auto-resumes paused job on interactive Approve button", async () => {
    const dir = makeTempDir("hooman-slack-jobs-");
    writePeopleDirectory(dir);
    const ledgerPath = join(dir, ".hooman", "ledger.sqlite");
    const inbox = new ApprovalInbox({ ledgerDb: ledgerPath });
    const mockSlack = createMockSlackFetch({
      U_OPS: { email: "ops@acme.com", displayName: "Ops Manager" },
      U_LEAD: { email: "lead@acme.com", displayName: "Turnaround Lead" },
      U_VIEWER: { email: "viewer@acme.com", displayName: "Read Only Viewer" },
    });

    const executedSteps: string[] = [];
    const slackServer = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      profiles: [makeTestProfile()],
      knowledgeDb: join(dir, ".hooman", "knowledge.sqlite"),
      jobsDb: join(dir, ".hooman", "jobs.sqlite"),
      approvalInbox: inbox,
      fetchImpl: mockSlack.fetchImpl,
      jobStepExecutors: {
        executeAgentStep: async ({ step }) => {
          executedSteps.push(step.title);
          return { output: `Slack job ran: ${step.title}`, costUsd: 0.1 };
        },
      },
    });

    const { host, port } = await slackServer.start();
    const base = `http://${host}:${port}`;

    try {
      // 1. Viewer cannot start jobs via @river job start
      const viewerStartBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_VIEWER_START",
        event: {
          type: "app_mention",
          user: "U_VIEWER",
          channel: "C_OPS",
          ts: "1700000000.0010",
          text: "<@U_RIVER> job start Cut cloud spend by 30%",
        },
      });
      const viewerRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(viewerStartBody),
        },
        body: viewerStartBody,
      });
      expect(viewerRes.status).toBe(200);
      const viewerJson = (await viewerRes.json()) as { blocked?: boolean };
      expect(viewerJson.blocked).toBe(true);

      // 2. Operator runs `@river job start <goal>` -> runs step 1, pauses on approval, posts Block Kit buttons
      const startBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_OPS_START",
        event: {
          type: "app_mention",
          user: "U_OPS",
          channel: "C_OPS",
          ts: "1700000000.0020",
          text: "<@U_RIVER> job start Reduce SaaS support cost per ticket",
        },
      });
      const startRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(startBody),
        },
        body: startBody,
      });
      expect(startRes.status).toBe(200);
      const startJson = (await startRes.json()) as {
        ok: boolean;
        jobCommand: string;
        job: { id: string; status: string };
        approvalId?: string;
      };
      expect(startJson.ok).toBe(true);
      expect(startJson.jobCommand).toBe("start");
      expect(startJson.job.status).toBe("waiting_approval");
      expect(startJson.approvalId).toBeTruthy();
      expect(executedSteps).toEqual(["Research & plan"]);

      // Verify Slack posted the job + approval buttons into the thread
      const startPost = mockSlack.postedMessages.at(-1);
      expect(startPost?.thread_ts).toBe("1700000000.0020");
      expect(JSON.stringify(startPost?.blocks ?? [])).toContain(
        `hooman_approve:${startJson.approvalId}`,
      );

      // 3. `@river job list` and `@river job status <id>` return live state
      const listBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_LIST",
        event: {
          type: "app_mention",
          user: "U_VIEWER",
          channel: "C_OPS",
          ts: "1700000000.0030",
          text: "<@U_RIVER> job list",
        },
      });
      const listRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(listBody),
        },
        body: listBody,
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        jobCommand: string;
        jobs: Array<{ id: string }>;
      };
      expect(listJson.jobCommand).toBe("list");
      expect(listJson.jobs.some((j) => j.id === startJson.job.id)).toBe(true);

      const statusBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_STATUS",
        event: {
          type: "app_mention",
          user: "U_VIEWER",
          channel: "C_OPS",
          ts: "1700000000.0040",
          text: `<@U_RIVER> job status ${startJson.job.id.slice(0, 8)}`,
        },
      });
      const statusRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(statusBody),
        },
        body: statusBody,
      });
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        found: boolean;
        job: { id: string; status: string };
      };
      expect(statusJson.found).toBe(true);
      expect(statusJson.job.id).toBe(startJson.job.id);

      // 4. Approver clicks interactive Approve button -> resumes paused job and completes it!
      const interactionPayload = JSON.stringify({
        type: "block_actions",
        user: { id: "U_LEAD" },
        channel: { id: "C_OPS" },
        response_url: "https://hooks.slack.com/actions/T1/B1/sig",
        actions: [
          {
            action_id: `hooman_approve:${startJson.approvalId}`,
            value: startJson.approvalId,
          },
        ],
      });
      const interactionForm = new URLSearchParams({
        payload: interactionPayload,
      }).toString();
      const approveRes = await fetch(`${base}/slack/interactions`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...signSlackRequest(interactionForm),
        },
        body: interactionForm,
      });
      expect(approveRes.status).toBe(200);
      const approveJson = (await approveRes.json()) as {
        ok: boolean;
        decision: string;
        job?: { id: string; status: string };
        text: string;
      };
      expect(approveJson.ok).toBe(true);
      expect(approveJson.decision).toBe("allow");
      expect(approveJson.job?.id).toBe(startJson.job.id);
      expect(approveJson.job?.status).toBe("completed");
      expect(approveJson.text).toContain("completed");
      expect(executedSteps).toEqual([
        "Research & plan",
        "Execute & verify outcome",
      ]);
      expect(mockSlack.responseUrlPosts.at(-1)?.body.text).toContain(
        "completed",
      );
    } finally {
      await slackServer.close();
    }
  });

  it("exposes /job and /kpi inline harness control commands", async () => {
    const dir = makeTempDir("hooman-slash-job-kpi-");
    expect(isHarnessControlCommand("job")).toBe(true);
    expect(isHarnessControlCommand("kpi")).toBe(true);

    const createOut = await runHarnessControlCommand(
      "job",
      "create Launch automated churn winback campaign",
      { cwd: dir },
    );
    expect(createOut).toContain("Created job");

    const listOut = await runHarnessControlCommand("job", "list", { cwd: dir });
    expect(listOut).toContain("Launch automated churn winback campaign");

    const recBase = await runHarnessControlCommand(
      "kpi",
      "record mrr_usd 50000 --baseline",
      { cwd: dir },
    );
    expect(recBase).toContain("baseline");

    const recCurr = await runHarnessControlCommand(
      "kpi",
      "record mrr_usd 62000",
      { cwd: dir },
    );
    expect(recCurr).toContain("62000");

    const scOut = await runHarnessControlCommand("kpi", "scorecard", {
      cwd: dir,
    });
    expect(scOut).toContain("Turnaround Scorecard");
    expect(scOut).toContain("▲ 1 improved");

    const repOut = await runHarnessControlCommand("kpi", "report", {
      cwd: dir,
    });
    expect(repOut).toContain("# Value-Creation & Margin Turnaround Report");
  });
});
