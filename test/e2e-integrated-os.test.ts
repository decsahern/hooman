import { createHmac } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type {
  NewSessionResponse,
  PromptResponse,
  ResumeSessionResponse,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  SetSessionModeRequest,
  SetSessionModeResponse,
} from "@agentclientprotocol/sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import { registerHarnessCommands } from "../src/cli/harness-commands.js";
import {
  main as runDaemon,
  type DaemonRuntimeHandle,
} from "../src/daemon/index.js";
import type {
  AcpDaemonClient,
  AcpSessionUpdateHandler,
} from "../src/daemon/acp-client.js";
import type { DaemonMcpProxyServer } from "../src/daemon/mcproxy/index.js";
import { DaemonSessionRegistry } from "../src/daemon/session-registry.js";
import {
  ApprovalInbox,
  ExecutionLedger,
  KnowledgeStore,
  KpiStore,
  SESSION_COOKIE_NAME,
  WorkflowStore,
  createControlPlaneServer,
  createDefaultControlPlaneAdapters,
  decideApprovalAndResume,
  harvestMcpSources,
  installPack,
  parseWorkflowContent,
  parseWorkflowFile,
  resolveWorkflowScheduleCron,
  resumeWorkflowRun,
  runWorkflow,
  type ControlPlaneServer,
  type McpManager,
  type WorkflowDefinition,
} from "../src/index.js";

const SLACK_SIGNING_SECRET = "e2e-river-signing-secret-2026";
const SLACK_BOT_TOKEN = ["xoxb-", "e2e-river-bot-token"].join("");

const FALLBACK_WEEKLY_MARGIN_BRIEF_YAML = `name: weekly-margin-brief
description: Report-only weekly Bending Spoons 5-lever SaaS turnaround executive briefing saved as a durable Hooman artifact.
vars:
  org_name: "QRStuff / QRGC"
  lookback_days: "7"
steps:
  - id: harvest_org_signals
    type: shell
    command: 'node -e "process.stdout.write(\\"synced-signals-ok\\")"'
    continueOnError: true
  - id: gather_kpi_and_retro
    type: shell
    command: 'node -e "process.stdout.write(\\"retro-window=${"${var.lookback_days}"}d\\")"'
    continueOnError: true
  - id: analyze_levers
    type: parallel
    tasks:
      - kind: qrstuff-seo-geo-auditor
        query: "Audit trailing 7d/28d SEO/GEO and Ads anomalies for \${var.org_name}."
      - kind: research
        query: "Summarize trailing \${var.lookback_days}-day deltas across Revenue, Support, and Engineering for \${var.org_name}."
  - id: synthesize_brief
    type: agent
    mode: report-only
    prompt: |
      Synthesize the Weekly Executive Margin & Turnaround Brief for \${var.org_name}.
      ## Harness Retro Telemetry
      \${step.gather_kpi_and_retro.output}
      ## Parallel Lever Analysis
      \${step.analyze_levers.output}
  - id: save_brief_artifact
    type: artifact
    artifactType: briefing
    title: "\${var.org_name} Weekly Margin & Turnaround Brief"
    content: "\${step.synthesize_brief.output}"
`;

const FALLBACK_WEEKLY_OVERDUE_INVOICE_CHASE_YAML = `name: weekly-overdue-invoice-chase
description: Pull aged overdue invoices, cross-check CRM/support context, draft reminders, and pause for human approval before sending.
vars:
  scheduleCron: "0 9 * * 2"
steps:
  - id: collect-overdue-ar
    type: agent
    mode: report-only
    prompt: |
      List overdue invoices bucketed by aging and draft reminder emails without mutating billing state.
  - id: save-ar-preview
    type: artifact
    artifactType: report
    title: "Overdue AR Chase Preview"
    content: "{{steps.collect-overdue-ar.output}}"
  - id: approve-ar-chase
    type: approval
    prompt: "Approve sending the reviewed overdue invoice reminder emails (CRM/support conflicts verified)?"
  - id: dispatch-ar-reminders
    type: agent
    mode: agent
    prompt: |
      Human approval granted. Send ONLY the approved overdue invoice reminders:

      {{steps.collect-overdue-ar.output}}
`;

const FALLBACK_GROWTH_EXPERIMENT_YAML = `name: weekly-growth-experiment-review
description: Evaluate acquisition funnel experiments with mixed interpolation and approval gate.
scheduleCron: "30 8 * * 1"
vars:
  channel_focus: "organic-seo"
steps:
  - id: summarize-funnel
    type: agent
    mode: report-only
    prompt: "Summarize \${var.channel_focus} funnel experiments."
  - id: save-growth-brief
    type: artifact
    artifactType: briefing
    title: "Growth Review (\${var.channel_focus})"
    content: "\${step.summarize-funnel.output} / {{steps.summarize-funnel.output}}"
`;

const tempDirs: string[] = [];
const activeControlPlanes: ControlPlaneServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  mkdirSync(join(dir, ".hooman"), { recursive: true });
  return dir;
}

function signSlackBody(
  rawBody: string,
  secret: string = SLACK_SIGNING_SECRET,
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

function createMinimalDaemonMocks() {
  let seq = 0;
  const listeners = new Map<string, Set<AcpSessionUpdateHandler>>();
  const acpClient = {
    subscribeSessionUpdates(
      sessionId: string,
      listener: AcpSessionUpdateHandler,
    ): () => void {
      let set = listeners.get(sessionId);
      if (!set) {
        set = new Set();
        listeners.set(sessionId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    async newSession(): Promise<NewSessionResponse> {
      seq += 1;
      return { sessionId: `e2e-acp-${seq}` } as NewSessionResponse;
    },
    async resumeSession(params: {
      sessionId: string;
    }): Promise<ResumeSessionResponse> {
      return { sessionId: params.sessionId } as ResumeSessionResponse;
    },
    async setSessionMode(
      _params: SetSessionModeRequest,
    ): Promise<SetSessionModeResponse> {
      return {} as SetSessionModeResponse;
    },
    async setConfigOption(
      _params: SetSessionConfigOptionRequest,
    ): Promise<SetSessionConfigOptionResponse> {
      return { configOptions: [] } as unknown as SetSessionConfigOptionResponse;
    },
    async prompt(params: { sessionId: string }): Promise<PromptResponse> {
      const sessionListeners = listeners.get(params.sessionId);
      for (const fn of sessionListeners ?? []) {
        fn({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "ack" },
          },
        });
      }
      return { stopReason: "end_turn" } as PromptResponse;
    },
    async closeSession(): Promise<void> {},
    async close(): Promise<void> {},
  } as unknown as AcpDaemonClient;

  const manager = {
    subscribeToChannels: async () => ({
      subscriptions: [],
      unsubscribe: () => {},
    }),
    callServerTool: async () => ({ content: [] }),
  } as unknown as McpManager;

  const mcpServer: DaemonMcpProxyServer = {
    type: "http",
    name: "hooman-mcproxy",
    url: "http://127.0.0.1:0/mcp",
    headers: [],
  };

  const registry = new DaemonSessionRegistry({
    maxActiveSessions: 4,
    idleTimeoutMs: 0,
    onClose: async () => {},
  });

  return { acpClient, manager, mcpServer, registry };
}

afterEach(async () => {
  while (activeControlPlanes.length > 0) {
    const srv = activeControlPlanes.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Integrated AI-Native OS (Slices 1–5 End-to-End)", () => {
  it("exposes all Slice 1–5 CLI command families via registerHarnessCommands and public exports via src/index.ts", () => {
    const program = new Command().name("hooman");
    registerHarnessCommands(program, {
      finalizeExit: () => {},
      redirectLogs: () => {},
    });

    const commandNames = program.commands.map((cmd) => cmd.name());
    expect(commandNames).toEqual([
      "knowledge",
      "pack",
      "hooks",
      "policy",
      "sync",
      "workflow",
      "approvals",
      "cockpit",
      "kpi",
    ]);

    // Confirm public library exports across all 5 slices are callable/constructible
    expect(typeof KnowledgeStore).toBe("function");
    expect(typeof ExecutionLedger).toBe("function");
    expect(typeof installPack).toBe("function");
    expect(typeof harvestMcpSources).toBe("function");
    expect(typeof WorkflowStore).toBe("function");
    expect(typeof ApprovalInbox).toBe("function");
    expect(typeof runWorkflow).toBe("function");
    expect(typeof resumeWorkflowRun).toBe("function");
    expect(typeof decideApprovalAndResume).toBe("function");
    expect(typeof KpiStore).toBe("function");
    expect(typeof createControlPlaneServer).toBe("function");
    expect(typeof createDefaultControlPlaneAdapters).toBe("function");
  });

  it("loads, validates, and executes real sibling pack YAML workflows (qrstuff-eng-pack, finance-ops-pack, growth-engine-pack) with ${var.*}, ${step.*}, and {{steps.*}}", async () => {
    const workDir = makeTempDir("hooman-e2e-packs-");
    const wfDb = join(workDir, ".hooman", "workflows.sqlite");
    const ledgerDb = join(workDir, ".hooman", "ledger.sqlite");

    // 1. qrstuff-eng-pack/workflows/weekly-margin-brief.yaml (${var.*} + ${step.*})
    const qrstuffPath =
      "D:\\Repositories\\qrstuff-eng-pack\\workflows\\weekly-margin-brief.yaml";
    const marginYaml = existsSync(qrstuffPath)
      ? readFileSync(qrstuffPath, "utf8")
      : FALLBACK_WEEKLY_MARGIN_BRIEF_YAML;
    const rawMarginDef = parseWorkflowContent(marginYaml, "yaml");
    expect(rawMarginDef.name).toBe("weekly-margin-brief");

    // Replace shell commands with fast cross-platform Node one-liners while preserving ${var.lookback_days} interpolation
    const executableMarginDef: WorkflowDefinition = {
      ...rawMarginDef,
      steps: rawMarginDef.steps.map((step) => {
        if (step.type === "shell" && step.id === "harvest_org_signals") {
          return {
            ...step,
            command: 'node -e "process.stdout.write(\\"harvest-ok\\")"',
          };
        }
        if (step.type === "shell" && step.id === "gather_kpi_and_retro") {
          return {
            ...step,
            command:
              'node -e "process.stdout.write(\\"retro-days=${var.lookback_days}\\")"',
          };
        }
        return step;
      }),
    };

    const recordedAgentCalls: Array<{ prompt: string; mode?: string }> = [];
    const marginRun = await runWorkflow(executableMarginDef, {
      cwd: workDir,
      dbPath: wfDb,
      ledgerDbPath: ledgerDb,
      vars: { org_name: "QRStuff Turnaround Co", lookback_days: "14" },
      runParallel: async (tasks) => {
        expect(tasks).toHaveLength(2);
        expect(tasks[0]?.query).toContain("QRStuff Turnaround Co");
        expect(tasks[1]?.query).toContain("14-day deltas");
        return tasks.map((t) => `[${t.kind}] ${t.query}`).join("\n");
      },
      runAgent: async (prompt, mode) => {
        recordedAgentCalls.push({ prompt, ...(mode ? { mode } : {}) });
        return `# Brief for QRStuff Turnaround Co\n${prompt}`;
      },
    });

    expect(marginRun.status).toBe("completed");
    expect(marginRun.ok).toBe(true);
    expect(recordedAgentCalls[0]?.mode).toBe("report-only");
    expect(recordedAgentCalls[0]?.prompt).toContain("retro-days=14");
    expect(recordedAgentCalls[0]?.prompt).toContain(
      "[qrstuff-seo-geo-auditor]",
    );
    expect(marginRun.artifacts).toHaveLength(1);
    expect(marginRun.artifacts[0]?.title).toBe(
      "QRStuff Turnaround Co Weekly Margin & Turnaround Brief",
    );
    expect(marginRun.artifacts[0]?.content).toContain("retro-days=14");

    // 2. finance-ops-pack/workflows/weekly-overdue-invoice-chase.yaml (vars.scheduleCron + {{steps.*}} + approval pause/resume)
    const financePath =
      "D:\\Repositories\\finance-ops-pack\\workflows\\weekly-overdue-invoice-chase.yaml";
    const financeDef = existsSync(financePath)
      ? parseWorkflowFile(financePath)!
      : parseWorkflowContent(
          FALLBACK_WEEKLY_OVERDUE_INVOICE_CHASE_YAML,
          "yaml",
        );
    expect(financeDef).not.toBeNull();
    expect(financeDef.name).toBe("weekly-overdue-invoice-chase");
    expect(resolveWorkflowScheduleCron(financeDef)).toBe("0 9 * * 2");

    const pausedFinance = await runWorkflow(financeDef, {
      cwd: workDir,
      dbPath: wfDb,
      ledgerDbPath: ledgerDb,
      runAgent: async (_prompt, mode) =>
        `[${mode ?? "default"}] INV-2048 Acme Corp ($4,800, 19d overdue, 0 open tickets)`,
    });
    expect(pausedFinance.status).toBe("awaiting_approval");
    expect(pausedFinance.pendingApprovalId).toBeTruthy();
    expect(pausedFinance.artifacts).toHaveLength(1);
    expect(pausedFinance.artifacts[0]?.content).toContain(
      "[report-only] INV-2048 Acme Corp ($4,800, 19d overdue, 0 open tickets)",
    );

    const dispatchedPrompts: Array<{ prompt: string; mode?: string }> = [];
    const resumedFinance = await decideApprovalAndResume(
      pausedFinance.pendingApprovalId!,
      "approved",
      {
        cwd: workDir,
        dbPath: wfDb,
        ledgerDbPath: ledgerDb,
        decidedBy: "cfo@qrstuff.com",
        decisionNote: "Cleared AR list",
        runAgent: async (prompt, mode) => {
          dispatchedPrompts.push({ prompt, ...(mode ? { mode } : {}) });
          return "Dispatched 1 reminder email.";
        },
      },
    );
    expect(resumedFinance.approval?.status).toBe("approved");
    expect(resumedFinance.run?.status).toBe("completed");
    expect(dispatchedPrompts).toHaveLength(1);
    expect(dispatchedPrompts[0]?.mode).toBe("agent");
    expect(dispatchedPrompts[0]?.prompt).toContain("INV-2048 Acme Corp");

    // 3. growth-engine-pack workflows discovery & validation (if present on disk, with portable fallback)
    const growthWorkflowsDir =
      "D:\\Repositories\\growth-engine-pack\\workflows";
    if (existsSync(growthWorkflowsDir)) {
      const yamlFiles = readdirSync(growthWorkflowsDir).filter((f) =>
        /\.ya?ml$/i.test(f),
      );
      expect(yamlFiles.length).toBeGreaterThan(0);
      for (const fileName of yamlFiles) {
        const parsed = parseWorkflowFile(join(growthWorkflowsDir, fileName));
        expect(parsed, `Expected ${fileName} to parse cleanly`).not.toBeNull();
        expect(parsed!.steps.length).toBeGreaterThan(0);
      }
    } else {
      const fallbackGrowth = parseWorkflowContent(
        FALLBACK_GROWTH_EXPERIMENT_YAML,
        "yaml",
      );
      expect(resolveWorkflowScheduleCron(fallbackGrowth)).toBe("30 8 * * 1");
    }
  });

  it("executes the full 5-slice loop: Control Plane MCP harvest -> ACL KnowledgeStore -> workflow pauses in SQLite ApprovalInbox -> approved via HTTP API -> resumes to artifacts + ExecutionLedger", async () => {
    const workDir = makeTempDir("hooman-e2e-cp-loop-");
    const homeDir = makeTempDir("hooman-e2e-cp-home-");
    const prevHome = process.env.HOOMAN_HOME;
    process.env.HOOMAN_HOME = homeDir;

    try {
      const knowledgeDb = join(workDir, ".hooman", "knowledge.sqlite");
      const workflowsDb = join(workDir, ".hooman", "workflows.sqlite");
      const ledgerDb = join(workDir, ".hooman", "ledger.sqlite");
      const kpiDb = join(workDir, ".hooman", "kpi.sqlite");

      // Configure org RBAC directory (.hooman/org/people.json)
      mkdirSync(join(workDir, ".hooman", "org"), { recursive: true });
      writeFileSync(
        join(workDir, ".hooman", "org", "people.json"),
        JSON.stringify(
          {
            members: [
              {
                id: "viewer@qrstuff.com",
                name: "Support Viewer",
                role: "viewer",
                scopes: [],
              },
              {
                id: "cfo@qrstuff.com",
                name: "CFO Admin",
                role: "admin",
                scopes: ["admin"],
                canApprove: true,
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );

      // Install an organization pack containing our overdue invoice workflow
      const packSource = join(workDir, "finance-turnaround-pack");
      mkdirSync(join(packSource, "workflows"), { recursive: true });
      writeFileSync(
        join(packSource, "workflows", "weekly-overdue-invoice-chase.yaml"),
        FALLBACK_WEEKLY_OVERDUE_INVOICE_CHASE_YAML,
        "utf8",
      );
      writeFileSync(
        join(packSource, "hooman-pack.json"),
        JSON.stringify(
          {
            name: "finance-turnaround-pack",
            version: "1.0.0",
            workflowsDir: "workflows",
          },
          null,
          2,
        ),
        "utf8",
      );
      installPack(packSource, workDir);

      // Configure Slice 2 declarative MCP sync sources (1 org-visible + 1 restricted executive source)
      writeFileSync(
        join(workDir, ".hooman", "sync-sources.json"),
        JSON.stringify(
          {
            version: 1,
            sources: [
              {
                id: "chargebee-ar",
                serverName: "chargebee",
                toolName: "list_overdue_invoices",
                itemPath: "invoices",
                cursorField: "nextCursor",
                cursorParam: "cursor",
                idField: "id",
                titleField: "title",
                bodyField: "summary",
                entityType: "follow_up",
                visibility: "org",
              },
              {
                id: "board-mna",
                serverName: "notion",
                toolName: "list_board_notes",
                itemPath: "notes",
                idField: "id",
                titleField: "title",
                bodyField: "body",
                entityType: "decision",
                visibility: "restricted",
                allowedActors: ["cfo@qrstuff.com"],
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );

      const dispatchedReminders: string[] = [];

      // Start ControlPlaneServer using its REAL integrated default Slice 2 + Slice 3 adapters
      const srv = createControlPlaneServer({
        cwd: workDir,
        orgName: "QRStuff / QRGC",
        host: "127.0.0.1",
        port: 0,
        knowledgeDb,
        workflowsDb,
        ledgerDb,
        kpiDb,
        syncCallTool: async (serverName, toolName) => {
          if (
            serverName === "chargebee" &&
            toolName === "list_overdue_invoices"
          ) {
            return {
              invoices: [
                {
                  id: "inv-9001",
                  title: "Invoice INV-9001 — Globex SaaS",
                  summary:
                    "Globex SaaS invoice INV-9001 is 22 days overdue ($6,400 USD). Contact billing@globex.example.",
                },
              ],
              nextCursor: "cur-page-2",
            };
          }
          if (serverName === "notion" && toolName === "list_board_notes") {
            return {
              notes: [
                {
                  id: "board-secret-1",
                  title: "Confidential Board Debt Covenant",
                  body: "Restricted board covenant floor is $2.5M cash.",
                },
              ],
            };
          }
          return {};
        },
        workflowDeps: {
          runAgent: async (prompt, mode) => {
            if (mode === "report-only") {
              // Ground the workflow draft against harvested org-visible KnowledgeStore records!
              const kb = new KnowledgeStore(knowledgeDb);
              try {
                const hits = kb.search("overdue", {
                  viewer: { actor: "viewer@qrstuff.com", role: "viewer" },
                }).hits;
                const summaries = hits
                  .map((h) => h.record.compiledTruth)
                  .join(" | ");
                return `Grounded AR batch: ${summaries}`;
              } finally {
                kb.close();
              }
            }
            dispatchedReminders.push(prompt);
            return "Sent reminder for INV-9001 to billing@globex.example.";
          },
        },
      });
      activeControlPlanes.push(srv);

      const bound = await srv.start();
      const baseUrl = `http://127.0.0.1:${bound.port}`;

      // Exchange boot token via /auth/bootstrap into HttpOnly; SameSite=Strict session cookie
      const bootRes = await fetch(bound.bootstrapUrl);
      expect(bootRes.status).toBe(200);
      const sessionCookie = (bootRes.headers.get("set-cookie") ?? "").split(
        ";",
      )[0]!;
      expect(sessionCookie).toContain(`${SESSION_COOKIE_NAME}=`);

      const sameOriginJsonHeaders = {
        Cookie: sessionCookie,
        Origin: baseUrl,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      };

      // Subscribe to live SSE /api/events stream
      const sseEvents: Array<{ event: string; data: Record<string, unknown> }> =
        [];
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/events`, {
        headers: { Cookie: sessionCookie },
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let sseBuf = "";
      const ssePump = (async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            sseBuf += decoder.decode(value, { stream: true });
            let idx = sseBuf.indexOf("\n\n");
            while (idx !== -1) {
              const frame = sseBuf.slice(0, idx);
              sseBuf = sseBuf.slice(idx + 2);
              idx = sseBuf.indexOf("\n\n");
              let ev = "message";
              let rawData = "";
              for (const line of frame.split("\n")) {
                if (line.startsWith("event:")) ev = line.slice(6).trim();
                else if (line.startsWith("data:"))
                  rawData = line.slice(5).trim();
              }
              if (rawData) {
                sseEvents.push({
                  event: ev,
                  data: JSON.parse(rawData) as Record<string, unknown>,
                });
              }
            }
          }
        } catch {
          // closed on abort
        }
      })();

      try {
        // 1. Trigger MCP sync harvest via Control Plane HTTP API
        const harvestRes = await fetch(`${baseUrl}/api/sync/harvest`, {
          method: "POST",
          headers: sameOriginJsonHeaders,
          body: JSON.stringify({}),
        });
        expect(harvestRes.status).toBe(200);
        const harvestJson = (await harvestRes.json()) as {
          ok: boolean;
          configured: boolean;
          harvestedCount: number;
        };
        expect(harvestJson.configured).toBe(true);
        expect(harvestJson.ok).toBe(true);
        expect(harvestJson.harvestedCount).toBe(2);

        // 2. Verify KnowledgeStore ACL enforcement across viewer vs admin tokens
        const viewerToken = srv.auth.issueScopedToken({
          actor: "viewer@qrstuff.com",
        });
        const viewerSearchRes = await fetch(
          `${baseUrl}/api/knowledge/search?q=`,
          {
            headers: { Authorization: `Bearer ${viewerToken}` },
          },
        );
        const viewerHits = (
          (await viewerSearchRes.json()) as {
            hits: Array<{ record: { title: string } }>;
          }
        ).hits;
        expect(viewerHits.map((h) => h.record.title)).toEqual([
          "Invoice INV-9001 — Globex SaaS",
        ]);

        const adminSearchRes = await fetch(
          `${baseUrl}/api/knowledge/search?q=`,
          {
            headers: { Cookie: sessionCookie },
          },
        );
        const adminHits = (
          (await adminSearchRes.json()) as {
            hits: Array<{ record: { title: string } }>;
          }
        ).hits;
        expect(adminHits.map((h) => h.record.title).sort()).toEqual([
          "Confidential Board Debt Covenant",
          "Invoice INV-9001 — Globex SaaS",
        ]);

        // 3. Trigger workflow via POST /api/workflows/run -> pauses at type: "approval" in SQLite ApprovalInbox
        const wfListRes = await fetch(`${baseUrl}/api/workflows`, {
          headers: { Cookie: sessionCookie },
        });
        const wfListJson = (await wfListRes.json()) as {
          configured: boolean;
          workflows: Array<{ id: string; scheduleCron?: string }>;
        };
        expect(wfListJson.configured).toBe(true);
        expect(wfListJson.workflows.map((w) => w.id)).toContain(
          "weekly-overdue-invoice-chase",
        );

        const runRes = await fetch(`${baseUrl}/api/workflows/run`, {
          method: "POST",
          headers: sameOriginJsonHeaders,
          body: JSON.stringify({ workflowId: "weekly-overdue-invoice-chase" }),
        });
        expect(runRes.status).toBe(200);
        const runJson = (await runRes.json()) as {
          ok: boolean;
          run: {
            id: string;
            status: string;
            output: { pendingApprovalId?: string };
          };
        };
        expect(runJson.ok).toBe(true);
        expect(runJson.run.status).toBe("awaiting_approval");
        const pendingApprovalId = runJson.run.output.pendingApprovalId!;
        expect(pendingApprovalId).toBeTruthy();

        // Confirm pending approval is visible in GET /api/approvals and GET /api/overview
        const pendingRes = await fetch(
          `${baseUrl}/api/approvals?status=pending`,
          {
            headers: { Cookie: sessionCookie },
          },
        );
        const pendingJson = (await pendingRes.json()) as {
          configured: boolean;
          pendingCount: number;
          approvals: Array<{ id: string; runId?: string }>;
        };
        expect(pendingJson.configured).toBe(true);
        expect(pendingJson.pendingCount).toBe(1);
        expect(pendingJson.approvals[0]?.id).toBe(pendingApprovalId);
        expect(pendingJson.approvals[0]?.runId).toBe(runJson.run.id);

        // 4. Approve via POST /api/approvals/decide (with valid cookie + Origin + Content-Type: application/json)
        const decideRes = await fetch(`${baseUrl}/api/approvals/decide`, {
          method: "POST",
          headers: sameOriginJsonHeaders,
          body: JSON.stringify({
            approvalId: pendingApprovalId,
            decision: "approved",
            note: "Verified Globex SaaS has no open Zendesk escalations",
          }),
        });
        expect(decideRes.status).toBe(200);
        const decideJson = (await decideRes.json()) as {
          ok: boolean;
          approval: { id: string; status: string };
        };
        expect(decideJson.ok).toBe(true);
        expect(decideJson.approval.status).toBe("approved");

        // 5. Verify resumed workflow completed, dispatched grounded reminder, wrote durable artifacts, and logged to ExecutionLedger!
        expect(dispatchedReminders).toHaveLength(1);
        expect(dispatchedReminders[0]).toContain(
          "Globex SaaS invoice INV-9001 is 22 days overdue ($6,400 USD)",
        );

        const verifyStore = new WorkflowStore({
          dbPath: workflowsDb,
          cwd: workDir,
        });
        try {
          const completed = verifyStore.getRunWithSteps(runJson.run.id);
          expect(completed?.run.status).toBe("completed");
          expect(completed?.steps.map((s) => s.status)).toEqual([
            "ok",
            "ok",
            "ok",
            "ok",
          ]);
          const artifacts = verifyStore.listArtifacts({
            runId: runJson.run.id,
          });
          expect(artifacts).toHaveLength(1);
          expect(artifacts[0]?.title).toBe("Overdue AR Chase Preview");
          expect(artifacts[0]?.content).toContain("INV-9001");
        } finally {
          verifyStore.close();
        }

        const ledger = new ExecutionLedger(ledgerDb);
        try {
          const approvalEvents = ledger.query({ eventType: "approval" });
          expect(approvalEvents.length).toBeGreaterThanOrEqual(2); // pending enqueue + approved decision
          expect(
            approvalEvents.some((e) =>
              (e.decision ?? "").startsWith("approved"),
            ),
          ).toBe(true);
        } finally {
          ledger.close();
        }

        // Allow microtask flush for SSE frames
        await new Promise((r) => setTimeout(r, 30));
        const eventNames = sseEvents.map((e) => e.event);
        expect(eventNames).toContain("sync.completed");
        expect(eventNames).toContain("approval.created");
        expect(eventNames).toContain("approval.decided");
        expect(eventNames).toContain("workflow.resumed");
      } finally {
        sseAbort.abort();
        await ssePump;
      }
    } finally {
      if (prevHome === undefined) {
        delete process.env.HOOMAN_HOME;
      } else {
        process.env.HOOMAN_HOME = prevHome;
      }
    }
  });

  it("wires Daemon background MCP sync, scheduled workflow crons, and <100ms Slack @river Block Kit approvals resuming SQLite runs", async () => {
    const workDir = makeTempDir("hooman-e2e-daemon-");
    const homeDir = makeTempDir("hooman-e2e-daemon-home-");
    const prevHome = process.env.HOOMAN_HOME;
    process.env.HOOMAN_HOME = homeDir;

    try {
      const knowledgeDb = join(workDir, ".hooman", "knowledge.sqlite");
      const workflowsDb = join(workDir, ".hooman", "workflows.sqlite");
      const ledgerDb = join(workDir, ".hooman", "ledger.sqlite");

      // RBAC directory so Slack user U_CFO resolves to approver/admin
      mkdirSync(join(workDir, ".hooman", "org"), { recursive: true });
      writeFileSync(
        join(workDir, ".hooman", "org", "people.json"),
        JSON.stringify({
          members: [
            {
              id: "cfo@qrstuff.com",
              name: "CFO Approver",
              role: "approver",
              channelIds: ["U_CFO"],
              scopes: ["approver"],
              canApprove: true,
            },
          ],
        }),
        "utf8",
      );

      // Declarative MCP sync source harvested automatically by daemon's built-in mcpSync hook
      writeFileSync(
        join(workDir, ".hooman", "sync-sources.json"),
        JSON.stringify({
          version: 1,
          sources: [
            {
              id: "sentry-incidents",
              serverName: "sentry",
              toolName: "list_issues",
              itemPath: "issues",
              idField: "id",
              titleField: "title",
              bodyField: "detail",
              entityType: "note",
              visibility: "org",
            },
          ],
        }),
        "utf8",
      );

      // Scheduled workflow in .hooman/workflows/ with scheduleCron + approval gate + post-approval briefing artifact
      mkdirSync(join(workDir, ".hooman", "workflows"), { recursive: true });
      writeFileSync(
        join(workDir, ".hooman", "workflows", "tuesday-incident-digest.yaml"),
        `name: tuesday-incident-digest
description: Scheduled incident digest with Slack @river human approval gate.
scheduleCron: "0 9 * * 2"
vars:
  team: "Platform Reliability"
steps:
  - id: draft-digest
    type: agent
    mode: report-only
    prompt: "Compile incident digest for \${var.team}."
  - id: approve-digest
    type: approval
    title: "Publish Platform Incident Digest"
    prompt: "Approve publishing digest: \${step.draft-digest.output}?"
  - id: publish-artifact
    type: artifact
    artifactType: briefing
    title: "\${var.team} Approved Digest"
    content: "APPROVED: \${step.draft-digest.output} / {{steps.approve-digest.output}}"
`,
        "utf8",
      );

      const responseUrlPosts: Array<{
        url: string;
        body: Record<string, unknown>;
      }> = [];
      const slackFetch = (async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("https://slack.com/api/users.info")) {
          return new Response(
            JSON.stringify({
              ok: true,
              user: {
                id: "U_CFO",
                name: "CFO",
                profile: { email: "cfo@qrstuff.com", display_name: "CFO" },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.startsWith("https://hooks.slack.com/")) {
          responseUrlPosts.push({
            url,
            body: JSON.parse(String(init?.body ?? "{}")) as Record<
              string,
              unknown
            >,
          });
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const mocks = createMinimalDaemonMocks();
      const abortController = new AbortController();
      let readyResolve!: (rt: DaemonRuntimeHandle) => void;
      const readyPromise = new Promise<DaemonRuntimeHandle>((r) => {
        readyResolve = r;
      });

      const daemonTask = runDaemon({
        manager: mocks.manager,
        acpClient: mocks.acpClient,
        registry: mocks.registry,
        mcpServer: mocks.mcpServer,
        cwd: workDir,
        cliOverrides: {},
        workflowsDbPath: workflowsDb,
        ledgerDbPath: ledgerDb,
        mcpSync: {
          intervalMs: 60_000,
          runImmediately: true,
          knowledgeDb,
          callTool: async () => ({
            issues: [
              {
                id: "QR-777",
                title: "QR PNG worker timeout spike",
                detail: " PNG export p99 latency rose to 1.8s on EU worker-3.",
              },
            ],
          }),
        },
        workflowDeps: {
          runAgent: async () => {
            const kb = new KnowledgeStore(knowledgeDb);
            try {
              const hit = kb.search("PNG worker").hits[0];
              return hit
                ? `${hit.record.title}: ${hit.record.compiledTruth}`
                : "No incidents";
            } finally {
              kb.close();
            }
          },
        },
        slack: {
          host: "127.0.0.1",
          port: 0,
          signingSecret: SLACK_SIGNING_SECRET,
          botToken: SLACK_BOT_TOKEN,
          knowledgeDb,
          fetchImpl: slackFetch,
        },
        signal: abortController.signal,
        onReady: (handle) => readyResolve(handle),
      });

      try {
        const runtime = await readyPromise;
        await runtime.waitForIdle();

        // 1. Daemon's built-in mcpSync periodic hook harvested Sentry issue into KnowledgeStore
        const kb = new KnowledgeStore(knowledgeDb);
        try {
          expect(kb.search("worker timeout").hits).toHaveLength(1);
        } finally {
          kb.close();
        }

        // 2. Tick cron scheduler at Tuesday 09:00 -> fires workflow:tuesday-incident-digest and pauses in SQLite ApprovalInbox
        const tuesday9am = new Date(2026, 11, 15, 9, 0, 0);
        const fired = await runtime.tickCrons(tuesday9am);
        expect(fired).toContain("workflow:tuesday-incident-digest");

        let pendingId = "";
        let pausedRunId = "";
        const inbox = new ApprovalInbox({ dbPath: workflowsDb, cwd: workDir });
        try {
          const pending = inbox.list({ status: "pending" });
          expect(pending).toHaveLength(1);
          expect(pending[0]?.prompt).toContain("QR PNG worker timeout spike");
          pendingId = pending[0]!.id;
          pausedRunId = pending[0]!.runId!;
        } finally {
          inbox.close();
        }

        // 3. Approver clicks [Approve] in Slack @river -> <100ms HTTP 200 ack + background resume to completion!
        const slackUrl = `http://${runtime.slackAddress!.host}:${runtime.slackAddress!.port}/slack/interactions`;
        const formBody = new URLSearchParams({
          payload: JSON.stringify({
            type: "block_actions",
            trigger_id: "trig-e2e-approve",
            user: { id: "U_CFO" },
            channel: { id: "C_EXEC" },
            response_url: "https://hooks.slack.com/actions/T1/B1/e2e-approve",
            actions: [
              {
                action_id: `hooman_approve:${pendingId}`,
                value: pendingId,
              },
            ],
          }),
        }).toString();

        const ackStart = performance.now();
        const slackRes = await fetch(slackUrl, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...signSlackBody(formBody),
          },
          body: formBody,
        });
        const ackMs = performance.now() - ackStart;
        expect(slackRes.status).toBe(200);
        expect(ackMs).toBeLessThan(100);

        await runtime.waitForIdle();

        // Slack response_url received Block Kit confirmation mentioning completed workflow
        expect(responseUrlPosts).toHaveLength(1);
        expect(String(responseUrlPosts[0]?.body.text)).toContain("completed");

        // SQLite WorkflowStore shows completed run + persisted briefing artifact
        const wfStore = new WorkflowStore({
          dbPath: workflowsDb,
          cwd: workDir,
        });
        try {
          const finalRun = wfStore.getRunWithSteps(pausedRunId);
          expect(finalRun?.run.status).toBe("completed");
          const artifacts = wfStore.listArtifacts({ runId: pausedRunId });
          expect(artifacts).toHaveLength(1);
          expect(artifacts[0]?.title).toBe(
            "Platform Reliability Approved Digest",
          );
          expect(artifacts[0]?.content).toContain(
            "QR PNG worker timeout spike",
          );
          expect(artifacts[0]?.content).toContain(
            "Approved by cfo@qrstuff.com",
          );
        } finally {
          wfStore.close();
        }

        // ExecutionLedger recorded the Slack approval decision
        const ledger = new ExecutionLedger(ledgerDb);
        try {
          const events = ledger.query({ eventType: "approval" });
          expect(
            events.some(
              (e) =>
                e.actor === "cfo@qrstuff.com" &&
                (e.decision ?? "").startsWith("approved"),
            ),
          ).toBe(true);
        } finally {
          ledger.close();
        }
      } finally {
        abortController.abort();
        await daemonTask;
      }
    } finally {
      if (prevHome === undefined) {
        delete process.env.HOOMAN_HOME;
      } else {
        process.env.HOOMAN_HOME = prevHome;
      }
    }
  });
});
