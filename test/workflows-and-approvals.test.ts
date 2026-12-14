import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@strands-agents/sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerWorkflowCommands } from "../src/cli/workflow-commands.js";
import { ExecutionLedger } from "../src/core/governance/index.js";
import type { bootstrap } from "../src/core/index.js";
import {
  ApprovalInbox,
  WorkflowStore,
  decideApprovalAndResume,
  findWorkflow,
  interpolateWorkflowTemplate,
  loadWorkflowFile,
  loadWorkflows,
  parseWorkflowContent,
  resumeWorkflowRun,
  runWorkflow,
  workflowsDbPath,
  type WorkflowDefinition,
} from "../src/core/workflows/index.js";
import { ScriptedTestModel } from "./helpers/scripted-model.js";

const tempDirs: string[] = [];

function createTempWorkspace(prefix = "hooman-workflows-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  mkdirSync(join(dir, ".hooman", "workflows"), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Slice 3: Unified SQLite Durable Workflow, Artifact & Approval Engine", () => {
  it("configures unified SQLite DatabaseSync with timeout: 5000 across WorkflowStore and ApprovalInbox", () => {
    const cwd = createTempWorkspace();
    const dbPath = workflowsDbPath(cwd);

    const store = new WorkflowStore({ dbPath, cwd });
    try {
      expect(store.getBusyTimeoutMs()).toBe(5000);
      expect(store.approvals.getBusyTimeoutMs()).toBe(5000);
    } finally {
      store.close();
    }

    const inbox = new ApprovalInbox({ dbPath, cwd });
    try {
      expect(inbox.getBusyTimeoutMs()).toBe(5000);
    } finally {
      inbox.close();
    }
  });

  it("interpolates ${step.*}, ${var.*}, ${key}, and Handlebars {{steps.*}} / {{vars.*}} cleanly without HTML-escaping or double-interpolation", () => {
    const template = [
      "Org: ${var.org_name} (${ticket_key})",
      "StepDollar: ${step.compile-cashflow-mrr.output}",
      "StepHbs: {{steps.compile-cashflow-mrr.output}}",
      "VarHbs: {{vars.org_name}}",
      "PathDollar: ${step.save_report.path}",
      "PathHbs: {{steps.save_report.path}}",
    ].join("\n");

    const rendered = interpolateWorkflowTemplate(template, {
      vars: {
        org_name: "Acme & Co <Holdings>",
        ticket_key: "QR-42",
        secret_val: "TOP_SECRET_DO_NOT_EXPAND",
        "step.compile-cashflow-mrr.output":
          'Revenue > $100 & "healthy" {{vars.secret_val}} ${var.secret_val} $&',
        "step.save_report.path": "/tmp/artifacts/report.md",
      },
    });

    expect(rendered).toContain("Org: Acme & Co <Holdings> (QR-42)");
    expect(rendered).toContain("VarHbs: Acme & Co <Holdings>");
    expect(rendered).toContain(
      'StepDollar: Revenue > $100 & "healthy" {{vars.secret_val}} ${var.secret_val} $&',
    );
    expect(rendered).toContain(
      'StepHbs: Revenue > $100 & "healthy" {{vars.secret_val}} ${var.secret_val} $&',
    );
    expect(rendered).not.toContain("TOP_SECRET_DO_NOT_EXPAND");
    expect(rendered).not.toContain("&quot;");
    expect(rendered).not.toContain("&amp;");
    expect(rendered).toContain("PathDollar: /tmp/artifacts/report.md");
    expect(rendered).toContain("PathHbs: /tmp/artifacts/report.md");

    // Literal JSX double-braces in prompt text fall back gracefully without crashing
    const jsxPrompt =
      "Fix JSX <div style={{ color: 'red' }}> for ${var.ticket_key} using {{steps.prev.output}}";
    const jsxRendered = interpolateWorkflowTemplate(jsxPrompt, {
      vars: { ticket_key: "QR-99" },
      steps: { prev: { output: "clean diff" } },
    });
    expect(jsxRendered).toContain("QR-99");
    expect(jsxRendered).toContain("clean diff");
  });

  it("discovers YAML, YML, and JSON workflows across ~/.hooman/workflows and .hooman/workflows with project override precedence", () => {
    const cwd = createTempWorkspace();
    const userWorkflowsDir = join(cwd, "user-home", "workflows");
    const projectWorkflowsDir = join(cwd, ".hooman", "workflows");
    mkdirSync(userWorkflowsDir, { recursive: true });

    writeFileSync(
      join(userWorkflowsDir, "daily-brief.yaml"),
      [
        "name: daily-brief",
        'description: "User-level brief"',
        "vars:",
        '  scheduleCron: "0 7 * * 1-5"',
        "  lookback_days: 7",
        "steps:",
        "  - id: summarize",
        "    type: agent",
        "    mode: report-only",
        '    prompt: "User prompt for ${var.lookback_days}d"',
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(userWorkflowsDir, "user-only.yml"),
      [
        "---",
        "name: user-only-check",
        'scheduleCron: "30 8 * * *"',
        "steps:",
        "  - id: ping",
        "    type: shell",
        '    command: "echo ok"',
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(projectWorkflowsDir, "daily-brief.yaml"),
      [
        "name: daily-brief",
        'description: "Project-override brief"',
        "vars:",
        '  scheduleCron: "15 9 * * 1"',
        "steps:",
        "  - id: summarize",
        "    type: agent",
        "    mode: review",
        '    prompt: "Project override prompt"',
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(projectWorkflowsDir, "json-flow.json"),
      JSON.stringify({
        name: "json-flow",
        steps: [{ id: "step1", type: "shell", command: "echo json" }],
      }),
      "utf8",
    );

    const loaded = loadWorkflows({ cwd, userDir: userWorkflowsDir });
    expect(loaded.map((w) => w.id)).toEqual([
      "daily-brief",
      "json-flow",
      "user-only",
    ]);

    const brief = findWorkflow("daily-brief", {
      cwd,
      userDir: userWorkflowsDir,
    });
    expect(brief?.scope).toBe("project");
    expect(brief?.definition.description).toBe("Project-override brief");
    expect(brief?.scheduleCron).toBe("15 9 * * 1");

    const userOnly = findWorkflow("user-only-check", {
      cwd,
      userDir: userWorkflowsDir,
    });
    expect(userOnly?.scope).toBe("user");
    expect(userOnly?.scheduleCron).toBe("30 8 * * *");

    // Duplicate step IDs must fail schema validation
    expect(() =>
      parseWorkflowContent(
        [
          "name: duplicate-steps",
          "steps:",
          "  - id: same",
          "    type: shell",
          '    command: "echo 1"',
          "  - id: same",
          "    type: shell",
          '    command: "echo 2"',
        ].join("\n"),
      ),
    ).toThrow(/Duplicate workflow step id/);

    // Validate real sibling pack workflows if present on disk
    const siblingCandidates = [
      "d:/Repositories/qrstuff-eng-pack/workflows/weekly-margin-brief.yaml",
      "d:/Repositories/finance-ops-pack/workflows/weekly-overdue-invoice-chase.yaml",
    ];
    for (const candidate of siblingCandidates) {
      if (existsSync(candidate)) {
        const wf = loadWorkflowFile(candidate);
        expect(wf.definition.steps.length).toBeGreaterThan(1);
      }
    }
  });

  it("enforces policy.json deny & requireApproval on shell steps, strips child secret env vars, and logs to ExecutionLedger", async () => {
    const cwd = createTempWorkspace();
    const dbPath = workflowsDbPath(cwd);
    const ledgerPath = join(cwd, ".hooman", "ledger.sqlite");

    writeFileSync(
      join(cwd, ".hooman", "policy.json"),
      JSON.stringify({
        deny: [
          {
            tool: "shell",
            pattern: "*rm -rf /danger*",
            reason: "Destructive rm blocked by policy",
          },
        ],
        requireApproval: [
          {
            tool: "shell",
            pattern: "*DEPLOY_GATE_MARKER*",
            reason: "Production deploy command requires human approval",
          },
        ],
      }),
      "utf8",
    );

    // 1. Policy deny blocks execution immediately and records policy_deny in ledger
    const denyWorkflow: WorkflowDefinition = {
      name: "deny-shell-test",
      steps: [
        {
          id: "dangerous-rm",
          type: "shell",
          command: "echo rm -rf /danger",
        },
        {
          id: "never-reached",
          type: "shell",
          command: "echo should-not-run",
        },
      ],
    };

    const denyRes = await runWorkflow(denyWorkflow, {
      cwd,
      dbPath,
      ledgerDbPath: ledgerPath,
    });
    expect(denyRes.ok).toBe(false);
    expect(denyRes.status).toBe("failed");
    expect(denyRes.steps).toHaveLength(1);
    expect(denyRes.steps[0]?.status).toBe("failed");
    expect(denyRes.steps[0]?.output).toContain(
      "Destructive rm blocked by policy",
    );

    const ledger = new ExecutionLedger(ledgerPath);
    try {
      const denyEvents = ledger.query({ eventType: "policy_deny" });
      expect(denyEvents.length).toBeGreaterThanOrEqual(1);
      expect(denyEvents[0]?.decision).toContain(
        "Destructive rm blocked by policy",
      );
    } finally {
      ledger.close();
    }

    // 2. Secret stripping + policy requireApproval pause -> approve -> resume
    const envProbeScript =
      "console.log(JSON.stringify({ openai: process.env.OPENAI_API_KEY ?? null, awsSecret: process.env.AWS_SECRET_ACCESS_KEY ?? null, ghToken: process.env.GITHUB_TOKEN ?? null, hoomanToken: process.env.HOOMAN_CONTROL_PLANE_TOKEN ?? null, customSecret: process.env.SLACK_SIGNING_SECRET_V2 ?? null, safeVar: process.env.SAFE_WORKFLOW_VAR ?? null, gate: 'DEPLOY_GATE_MARKER' }))";

    const governedShellWorkflow: WorkflowDefinition = {
      name: "governed-shell-env-test",
      steps: [
        {
          id: "gated-deploy-probe",
          type: "shell",
          command: `"${process.execPath}" -e "${envProbeScript}"`,
        },
      ],
    };

    const childEnvInput: NodeJS.ProcessEnv = {
      ...process.env,
      OPENAI_API_KEY: ["sk-", "live-secret-123"].join(""),
      AWS_SECRET_ACCESS_KEY: "aws-super-secret-key",
      GITHUB_TOKEN: ["ghp_", "secretTokenValue"].join(""),
      HOOMAN_CONTROL_PLANE_TOKEN: "hooman-internal-boot-token",
      SLACK_SIGNING_SECRET_V2: "slack-signing-secret",
      SAFE_WORKFLOW_VAR: "visible-safe-value",
    };

    const pausedShell = await runWorkflow(governedShellWorkflow, {
      cwd,
      dbPath,
      ledgerDbPath: ledgerPath,
      env: childEnvInput,
    });
    expect(pausedShell.status).toBe("awaiting_approval");
    expect(pausedShell.ok).toBe(false);
    expect(pausedShell.pendingApprovalId).toBeDefined();

    // Approve across a fresh ApprovalInbox instance and resume across a fresh WorkflowStore
    const freshInbox = new ApprovalInbox({
      dbPath,
      cwd,
      ledgerDbPath: ledgerPath,
    });
    try {
      const pending = freshInbox.list("pending");
      expect(pending).toHaveLength(1);
      expect(pending[0]?.toolName).toBe("shell");
      freshInbox.decide(pausedShell.pendingApprovalId!, "approved", {
        decidedBy: "secops@acme.com",
        decisionNote: "Verified safe probe",
      });
    } finally {
      freshInbox.close();
    }

    const resumedShell = await resumeWorkflowRun(pausedShell.runId, {
      cwd,
      dbPath,
      ledgerDbPath: ledgerPath,
      env: childEnvInput,
    });
    expect(resumedShell.ok).toBe(true);
    expect(resumedShell.status).toBe("completed");

    const parsedEnvProbe = JSON.parse(
      resumedShell.steps[0]?.output ?? "{}",
    ) as {
      openai: string | null;
      awsSecret: string | null;
      ghToken: string | null;
      hoomanToken: string | null;
      customSecret: string | null;
      safeVar: string | null;
    };
    expect(parsedEnvProbe).toEqual({
      openai: null,
      awsSecret: null,
      ghToken: null,
      hoomanToken: null,
      customSecret: null,
      safeVar: "visible-safe-value",
      gate: "DEPLOY_GATE_MARKER",
    });
  });

  it("pauses at approval steps in SQLite ApprovalInbox, persists artifacts, and resumes or rejects deterministically across fresh store instances", async () => {
    const cwd = createTempWorkspace();
    const dbPath = workflowsDbPath(cwd);
    const ledgerPath = join(cwd, ".hooman", "ledger.sqlite");

    const workflow = parseWorkflowContent(
      [
        "name: invoice-chase-pipeline",
        "vars:",
        '  client_segment: "Enterprise"',
        "steps:",
        "  - id: draft-emails",
        "    type: agent",
        "    mode: report-only",
        '    prompt: "Draft overdue reminders for ${var.client_segment}"',
        "  - id: save-preview",
        "    type: artifact",
        "    artifactType: report",
        '    title: "AR Preview (${var.client_segment})"',
        '    content: "# Preview\\n\\n{{steps.draft-emails.output}}"',
        "  - id: cfo-gate",
        "    type: approval",
        '    prompt: "Approve sending reminders from {{steps.save-preview.path}}?"',
        "  - id: send-approved",
        "    type: agent",
        "    mode: agent",
        '    prompt: "Dispatch approved batch: ${step.draft-emails.output} (gate=${step.cfo-gate.output})"',
        "  - id: save-final-briefing",
        "    type: artifact",
        "    artifactType: briefing",
        '    title: "Dispatched ${client_segment} AR Briefing"',
        '    content: "Sent Summary: {{steps.send-approved.output}}"',
      ].join("\n"),
    );

    // Instance 1: Start workflow and pause at cfo-gate
    const agentCallsInstance1: Array<{ prompt: string; mode?: string }> = [];
    const store1 = new WorkflowStore({ dbPath, cwd, ledgerDbPath: ledgerPath });
    let runId = "";
    let approvalId = "";
    try {
      const initial = await runWorkflow(workflow, {
        cwd,
        store: store1,
        ledgerDbPath: ledgerPath,
        runAgent: async (prompt, mode) => {
          agentCallsInstance1.push({ prompt, mode });
          return "3 Enterprise invoices ($42,000) ready for reminder";
        },
      });
      expect(initial.status).toBe("awaiting_approval");
      expect(initial.ok).toBe(false);
      expect(initial.pendingApprovalId).toBeDefined();
      expect(agentCallsInstance1).toEqual([
        {
          prompt: "Draft overdue reminders for Enterprise",
          mode: "report-only",
        },
      ]);
      expect(initial.artifacts).toHaveLength(1);
      expect(initial.artifacts[0]?.title).toBe("AR Preview (Enterprise)");
      expect(initial.artifacts[0]?.content).toContain(
        "3 Enterprise invoices ($42,000) ready for reminder",
      );
      expect(initial.artifacts[0]?.filePath).toBeDefined();
      expect(existsSync(initial.artifacts[0]!.filePath!)).toBe(true);

      runId = initial.runId;
      approvalId = initial.pendingApprovalId!;
    } finally {
      store1.close();
    }

    // Instance 2: Separate process opens standalone ApprovalInbox and approves
    const inbox2 = new ApprovalInbox({ dbPath, cwd, ledgerDbPath: ledgerPath });
    try {
      const item = inbox2.get(approvalId);
      expect(item).not.toBeNull();
      expect(item?.status).toBe("pending");
      expect(item?.runId).toBe(runId);
      expect(item?.stepId).toBe("cfo-gate");
      expect(item?.prompt).toContain(".md?");
      expect(item?.payload).toMatchObject({
        workflowName: "invoice-chase-pipeline",
        stepId: "cfo-gate",
      });

      const decided = inbox2.decide(approvalId, "approved", {
        decidedBy: "cfo@acme.com",
        decisionNote: "Cleared with support",
      });
      expect(decided?.status).toBe("approved");
      expect(decided?.decidedBy).toBe("cfo@acme.com");
      expect(decided?.decisionNote).toBe("Cleared with support");
    } finally {
      inbox2.close();
    }

    // Instance 3: Separate process opens fresh WorkflowStore and resumes deterministically
    const agentCallsInstance3: Array<{ prompt: string; mode?: string }> = [];
    const store3 = new WorkflowStore({ dbPath, cwd, ledgerDbPath: ledgerPath });
    try {
      const resumed = await resumeWorkflowRun(runId, {
        cwd,
        store: store3,
        ledgerDbPath: ledgerPath,
        runAgent: async (prompt, mode) => {
          agentCallsInstance3.push({ prompt, mode });
          return "Dispatched 3 reminders with CRM notes";
        },
      });

      expect(resumed.ok).toBe(true);
      expect(resumed.status).toBe("completed");
      expect(agentCallsInstance3).toHaveLength(1);
      expect(agentCallsInstance3[0]).toEqual({
        prompt:
          "Dispatch approved batch: 3 Enterprise invoices ($42,000) ready for reminder (gate=Approved by cfo@acme.com: Cleared with support.)",
        mode: "agent",
      });

      const allArtifacts = store3.listArtifacts({ runId });
      expect(allArtifacts).toHaveLength(2);
      const briefing = allArtifacts.find((a) => a.type === "briefing");
      expect(briefing?.title).toBe("Dispatched Enterprise AR Briefing");
      expect(briefing?.content).toBe(
        "Sent Summary: Dispatched 3 reminders with CRM notes",
      );
      expect(briefing?.filePath && existsSync(briefing.filePath)).toBe(true);
      expect(readFileSync(briefing!.filePath!, "utf8")).toContain(
        "Sent Summary: Dispatched 3 reminders with CRM notes",
      );
    } finally {
      store3.close();
    }

    // Rejection flow: decide("rejected") halts immediately and never executes downstream steps
    const pausedForReject = await runWorkflow(workflow, {
      cwd,
      dbPath,
      ledgerDbPath: ledgerPath,
      runAgent: async () => "Draft batch #2",
    });
    expect(pausedForReject.status).toBe("awaiting_approval");

    let postRejectAgentCalled = false;
    const rejectOutcome = await decideApprovalAndResume(
      pausedForReject.pendingApprovalId!,
      "rejected",
      {
        cwd,
        dbPath,
        ledgerDbPath: ledgerPath,
        decidedBy: "ceo@acme.com",
        decisionNote: "Hold until Friday",
        runAgent: async () => {
          postRejectAgentCalled = true;
          return "SHOULD NEVER RUN";
        },
      },
    );

    expect(postRejectAgentCalled).toBe(false);
    expect(rejectOutcome.approval?.status).toBe("rejected");
    expect(rejectOutcome.run?.status).toBe("rejected");
    expect(rejectOutcome.run?.ok).toBe(false);
    expect(rejectOutcome.run?.error).toContain("Hold until Friday");
  });

  it("executes real Strands bootstrap()-backed default agent and parallel executors honoring step.mode and disconnecting MCP in finally", async () => {
    const cwd = createTempWorkspace();
    const dbPath = workflowsDbPath(cwd);

    // Add a custom project subagent under .hooman/agents/
    mkdirSync(join(cwd, ".hooman", "agents"), { recursive: true });
    writeFileSync(
      join(cwd, ".hooman", "agents", "margin-auditor.md"),
      [
        "---",
        "id: margin-auditor",
        "name: Margin Auditor",
        'description: "Audits SaaS gross margin levers"',
        "readOnly: true",
        "inheritBasePrompt: false",
        "---",
        "Focus strictly on verified SaaS margin numbers.",
      ].join("\n"),
      "utf8",
    );

    const bootstrapModesSeen: Array<string | undefined> = [];
    const promptsSeen: string[] = [];
    let disconnectCount = 0;

    const fakeBootstrap: typeof bootstrap = async (
      _mode,
      meta,
      _print,
      cfg,
    ) => {
      bootstrapModesSeen.push(meta.mode);
      const model = new ScriptedTestModel([
        {
          text: `STRANDS_REAL_OUTPUT(mode=${meta.mode ?? "unset"})`,
          usage: { inputTokens: 25, outputTokens: 15 },
        },
      ]);
      const realStrandsAgent = new Agent({
        name: "test-workflow-agent",
        model,
        printer: false,
      });
      await realStrandsAgent.initialize();
      const origInvoke = realStrandsAgent.invoke.bind(realStrandsAgent);
      vi.spyOn(realStrandsAgent, "invoke").mockImplementation(
        async (input, opts) => {
          promptsSeen.push(String(input));
          return origInvoke(input, opts);
        },
      );

      return {
        config: cfg!,
        agent: realStrandsAgent,
        mcp: {
          config: {} as never,
          manager: {
            disconnect: async () => {
              disconnectCount += 1;
            },
          } as never,
        },
        registry: {} as never,
      };
    };

    const workflow: WorkflowDefinition = {
      name: "strands-default-executor-test",
      steps: [
        {
          id: "parallel-research",
          type: "parallel",
          tasks: [
            { kind: "margin-auditor", query: "Check gross margin delta" },
            { kind: "research", query: "Check churn signals" },
          ],
        },
        {
          id: "synthesize-report",
          type: "agent",
          mode: "report-only",
          prompt: "Synthesize findings:\n${step.parallel-research.output}",
        },
        {
          id: "skipped-when-false",
          type: "agent",
          mode: "agent",
          when: "false",
          prompt: "Should be skipped",
        },
      ],
    };

    // Notice: neither runAgent nor runParallel is passed — exercises default bootstrap() executors!
    const result = await runWorkflow(workflow, {
      cwd,
      dbPath,
      bootstrapFn: fakeBootstrap,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("completed");
    expect(disconnectCount).toBe(3); // 2 parallel tasks + 1 report-only agent step
    expect(bootstrapModesSeen).toContain("ask");
    expect(bootstrapModesSeen).toContain("report-only");

    expect(result.steps[0]?.status).toBe("ok");
    expect(result.steps[0]?.output).toContain(
      "### Task 1 (margin-auditor) — ok",
    );
    expect(result.steps[0]?.output).toContain("STRANDS_REAL_OUTPUT(mode=ask)");
    expect(result.steps[0]?.output).not.toContain("Completed agent step");

    expect(result.steps[1]?.status).toBe("ok");
    expect(result.steps[1]?.output).toBe(
      "STRANDS_REAL_OUTPUT(mode=report-only)",
    );
    expect(result.steps[2]?.status).toBe("skipped");

    expect(
      promptsSeen.some((p) =>
        p.includes("Focus strictly on verified SaaS margin numbers."),
      ),
    ).toBe(true);
  });

  it("registers and executes hooman workflow list|run|runs|resume and hooman approvals list|approve|reject CLI commands", async () => {
    const cwd = createTempWorkspace();
    const dbPath = workflowsDbPath(cwd);
    const wfDir = join(cwd, ".hooman", "workflows");

    writeFileSync(
      join(wfDir, "release-check.yaml"),
      [
        "name: release-check",
        'description: "CLI workflow + approval lifecycle test"',
        "vars:",
        '  tag: "v1.0.0"',
        "steps:",
        "  - id: preflight",
        "    type: shell",
        '    command: "echo preflight-${var.tag}"',
        "  - id: release-gate",
        "    type: approval",
        '    prompt: "Approve release ${var.tag} after {{steps.preflight.output}}?"',
        "  - id: record-release",
        "    type: artifact",
        "    artifactType: audit",
        '    title: "Release Audit ${var.tag}"',
        '    content: "Released ${var.tag} ({{steps.preflight.output}})"',
      ].join("\n"),
      "utf8",
    );

    const runCli = async (
      args: string[],
    ): Promise<{ logs: string[]; exitCode: number | undefined }> => {
      const logs: string[] = [];
      let exitCode: number | undefined;
      const program = new Command().name("hooman");
      registerWorkflowCommands(program, {
        finalizeExit: (code) => {
          exitCode = code;
        },
        redirectLogs: () => {},
      });

      const spy = vi.spyOn(console, "log").mockImplementation((...items) => {
        logs.push(items.map(String).join(" "));
      });
      try {
        await program.parseAsync(["node", "hooman", ...args]);
      } finally {
        spy.mockRestore();
      }
      return { logs, exitCode };
    };

    // 1. workflow list
    const listOut = await runCli([
      "workflow",
      "list",
      "--dir",
      wfDir,
      "--json",
    ]);
    expect(listOut.exitCode).toBe(0);
    const parsedList = JSON.parse(listOut.logs.join("\n")) as {
      workflows: Array<{ id: string }>;
    };
    expect(parsedList.workflows.map((w) => w.id)).toEqual(["release-check"]);

    // 2. workflow run (pauses at release-gate)
    const runOut = await runCli([
      "workflow",
      "run",
      "release-check",
      "--dir",
      wfDir,
      "--db",
      dbPath,
      "--var",
      "tag=v2.0.0",
      "--json",
    ]);
    expect(runOut.exitCode).toBe(0);
    const parsedRun = JSON.parse(runOut.logs.join("\n")) as {
      runId: string;
      status: string;
      pendingApprovalId: string;
    };
    expect(parsedRun.status).toBe("awaiting_approval");
    expect(parsedRun.pendingApprovalId).toBeTruthy();

    // 3. approvals list --status pending
    const approvalsListOut = await runCli([
      "approvals",
      "list",
      "--status",
      "pending",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(approvalsListOut.exitCode).toBe(0);
    const parsedApprovals = JSON.parse(approvalsListOut.logs.join("\n")) as {
      approvals: Array<{ id: string; prompt: string }>;
    };
    expect(parsedApprovals.approvals).toHaveLength(1);
    expect(parsedApprovals.approvals[0]?.id).toBe(parsedRun.pendingApprovalId);
    expect(parsedApprovals.approvals[0]?.prompt).toContain("preflight-v2.0.0");

    // 4. approvals approve <id>
    const approveOut = await runCli([
      "approvals",
      "approve",
      parsedRun.pendingApprovalId,
      "--by",
      "release-lead",
      "--note",
      "Green across CI",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(approveOut.exitCode).toBe(0);

    // 5. workflow resume <runId>
    const resumeOut = await runCli([
      "workflow",
      "resume",
      parsedRun.runId,
      "--db",
      dbPath,
      "--json",
    ]);
    expect(resumeOut.exitCode).toBe(0);
    const parsedResume = JSON.parse(resumeOut.logs.join("\n")) as {
      status: string;
      ok: boolean;
      artifacts: Array<{ title: string; content: string }>;
    };
    expect(parsedResume.ok).toBe(true);
    expect(parsedResume.status).toBe("completed");
    expect(parsedResume.artifacts[0]?.title).toBe("Release Audit v2.0.0");
    expect(parsedResume.artifacts[0]?.content).toContain("preflight-v2.0.0");

    // 6. workflow runs --status completed
    const runsOut = await runCli([
      "workflow",
      "runs",
      "--status",
      "completed",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(runsOut.exitCode).toBe(0);
    const parsedRuns = JSON.parse(runsOut.logs.join("\n")) as {
      runs: Array<{ id: string; status: string }>;
    };
    expect(parsedRuns.runs.map((r) => r.id)).toContain(parsedRun.runId);
  });
});
