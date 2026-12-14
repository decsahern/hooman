import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type { Command } from "commander";
import {
  APPROVAL_STATUSES,
  ApprovalInbox,
  WORKFLOW_RUN_STATUSES,
  WorkflowStore,
  findWorkflow,
  loadWorkflows,
  resumeWorkflowRun,
  runWorkflow,
  workflowsDbPath,
  type ApprovalStatus,
  type WorkflowRunResult,
  type WorkflowRunStatus,
} from "../core/workflows/index.js";
import type { CliCommandHost } from "./harness-commands.js";

function collectVarOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseVarPairs(pairs: readonly string[]): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const raw of pairs) {
    const eqIndex = raw.indexOf("=");
    if (eqIndex <= 0) {
      throw new Error(`Invalid --var "${raw}": expected key=value format.`);
    }
    const key = raw.slice(0, eqIndex).trim();
    const val = raw.slice(eqIndex + 1);
    if (!key) {
      throw new Error(
        `Invalid --var "${raw}": variable key must not be empty.`,
      );
    }
    vars[key] = val;
  }
  return vars;
}

async function promptCliApproval(promptText: string): Promise<boolean> {
  if (!stdin.isTTY || !stdout.isTTY) {
    return false;
  }
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    stdout.write(`\nWorkflow approval required\n${promptText}\n`);
    const answer = (await rl.question("Approve? [y/N] ")).trim().toLowerCase();
    return (
      answer === "y" || answer === "yes" || answer === "a" || answer === "allow"
    );
  } finally {
    rl.close();
  }
}

function printWorkflowRunSummary(result: WorkflowRunResult): void {
  console.log(
    `Run ${result.runId} (${result.name}) — ${result.status}${result.pendingApprovalId ? ` [approval=${result.pendingApprovalId}]` : ""}`,
  );
  for (const step of result.steps) {
    console.log(`  - [${step.status}] ${step.id} (${step.type})`);
  }
  if (result.error && result.status !== "awaiting_approval") {
    console.error(`  error: ${result.error}`);
  }
}

function isValidRunStatus(value: string): value is WorkflowRunStatus {
  return (WORKFLOW_RUN_STATUSES as readonly string[]).includes(value);
}

function isValidApprovalStatus(value: string): value is ApprovalStatus {
  return (APPROVAL_STATUSES as readonly string[]).includes(value);
}

/**
 * Modular registrar for Slice 3 CLI commands (`hooman workflow` and
 * `hooman approvals`), wired into `src/cli/harness-commands.ts` at integration.
 */
export function registerWorkflowCommands(
  program: Command,
  host: CliCommandHost,
): void {
  const { finalizeExit } = host;

  // --- hooman workflow ---
  const workflowCmd = program
    .command("workflow")
    .description(
      "Discover, execute, inspect, and resume durable declarative workflows.",
    );

  workflowCmd
    .command("list")
    .description(
      "List workflows discovered under .hooman/workflows/ and ~/.hooman/workflows/.",
    )
    .option("--dir <dir>", "Load workflows from a specific directory.")
    .option("--json", "Output raw JSON.", false)
    .action((options: { dir?: string; json: boolean }) => {
      const items = loadWorkflows(
        options.dir?.trim() ? options.dir.trim() : { cwd: process.cwd() },
      );
      if (options.json) {
        console.log(JSON.stringify({ workflows: items }, null, 2));
      } else if (items.length === 0) {
        console.log("No workflows found.");
      } else {
        for (const item of items) {
          console.log(
            `${item.id}\t${item.definition.name}\t${item.scope}\t${item.scheduleCron ?? "-"}\t${item.definition.description ?? ""}`,
          );
        }
      }
      finalizeExit(0);
    });

  workflowCmd
    .command("run")
    .description("Execute a declarative workflow by id, name, or file path.")
    .argument("<name>", "Workflow id, name, or file path.")
    .option(
      "--var <pair>",
      "Set workflow variable as key=value (repeatable).",
      collectVarOption,
      [] as string[],
    )
    .option("--dir <dir>", "Optional workflow directory override.")
    .option("--db <path>", "Override SQLite workflows database path.")
    .option("--actor <actor>", "Actor identity recorded on the run.")
    .option(
      "--yolo",
      "Auto-approve agent tool calls (policy rules remain enforced).",
      false,
    )
    .option(
      "--interactive",
      "Prompt interactively on TTY for approval steps instead of pausing in ApprovalInbox.",
      false,
    )
    .option("--json", "Output raw JSON.", false)
    .action(
      async (
        name: string,
        options: {
          var: string[];
          dir?: string;
          db?: string;
          actor?: string;
          yolo: boolean;
          interactive: boolean;
          json: boolean;
        },
      ) => {
        const cwd = process.cwd();
        const found = findWorkflow(
          name,
          options.dir?.trim() ? options.dir.trim() : { cwd },
        );
        if (!found) {
          console.error(`Workflow "${name}" not found.`);
          finalizeExit(1);
          return;
        }

        let vars: Record<string, string>;
        try {
          vars = parseVarPairs(options.var);
        } catch (err) {
          console.error(err instanceof Error ? err.message : String(err));
          finalizeExit(1);
          return;
        }

        const dbPath = options.db?.trim() || workflowsDbPath(cwd);
        const store = new WorkflowStore({ dbPath, cwd });
        try {
          const result = await runWorkflow(found.definition, {
            cwd,
            workflowId: found.id,
            store,
            vars,
            yolo: Boolean(options.yolo),
            ...(options.actor?.trim() ? { actor: options.actor.trim() } : {}),
            ...(options.interactive && stdin.isTTY && stdout.isTTY
              ? { askApproval: promptCliApproval }
              : {}),
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
          } else {
            printWorkflowRunSummary(result);
          }
          const exitOk =
            result.status === "completed" ||
            result.status === "awaiting_approval";
          finalizeExit(exitOk ? 0 : 1);
        } finally {
          store.close();
        }
      },
    );

  workflowCmd
    .command("runs")
    .description("List persisted workflow runs from SQLite.")
    .option(
      "--status <status>",
      "Filter by run status (running, awaiting_approval, completed, failed, rejected).",
    )
    .option("--limit <count>", "Maximum runs to return.", "20")
    .option("--db <path>", "Override SQLite workflows database path.")
    .option("--json", "Output raw JSON.", false)
    .action(
      (options: {
        status?: string;
        limit: string;
        db?: string;
        json: boolean;
      }) => {
        const cwd = process.cwd();
        const rawStatus = options.status?.trim();
        let statusFilter: WorkflowRunStatus | undefined;
        if (rawStatus) {
          if (!isValidRunStatus(rawStatus)) {
            console.error(
              `Invalid status "${rawStatus}". Expected one of: ${WORKFLOW_RUN_STATUSES.join(", ")}.`,
            );
            finalizeExit(1);
            return;
          }
          statusFilter = rawStatus;
        }
        const parsedLimit = Number.parseInt(options.limit, 10);
        const limit =
          Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 20;
        const dbPath = options.db?.trim() || workflowsDbPath(cwd);
        const store = new WorkflowStore({ dbPath, cwd });
        try {
          const runs = store.listRuns({
            ...(statusFilter ? { status: statusFilter } : {}),
            limit,
          });
          if (options.json) {
            console.log(JSON.stringify({ runs }, null, 2));
          } else if (runs.length === 0) {
            console.log("No workflow runs found.");
          } else {
            for (const run of runs) {
              console.log(
                `${run.id}\t${run.workflowName}\t${run.status}\tstep=${run.currentStepIndex}/${run.definition.steps.length}\t${run.updatedAt}`,
              );
            }
          }
          finalizeExit(0);
        } finally {
          store.close();
        }
      },
    );

  workflowCmd
    .command("resume")
    .description(
      "Resume a paused awaiting_approval workflow run after an ApprovalInbox decision.",
    )
    .argument("<runId>", "Paused workflow run ID.")
    .option("--db <path>", "Override SQLite workflows database path.")
    .option("--actor <actor>", "Actor identity recorded on resumed steps.")
    .option(
      "--yolo",
      "Auto-approve agent tool calls (policy rules remain enforced).",
      false,
    )
    .option("--json", "Output raw JSON.", false)
    .action(
      async (
        runId: string,
        options: {
          db?: string;
          actor?: string;
          yolo: boolean;
          json: boolean;
        },
      ) => {
        const cwd = process.cwd();
        const dbPath = options.db?.trim() || workflowsDbPath(cwd);
        const store = new WorkflowStore({ dbPath, cwd });
        try {
          if (!store.getRun(runId.trim())) {
            console.error(`Workflow run "${runId.trim()}" not found.`);
            finalizeExit(1);
            return;
          }
          const result = await resumeWorkflowRun(runId.trim(), {
            cwd,
            store,
            yolo: Boolean(options.yolo),
            ...(options.actor?.trim() ? { actor: options.actor.trim() } : {}),
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
          } else {
            printWorkflowRunSummary(result);
          }
          const exitOk =
            result.status === "completed" ||
            result.status === "awaiting_approval";
          finalizeExit(exitOk ? 0 : 1);
        } finally {
          store.close();
        }
      },
    );

  // --- hooman approvals ---
  const approvalsCmd = program
    .command("approvals")
    .description(
      "List, approve, or reject durable SQLite ApprovalInbox items.",
    );

  approvalsCmd
    .command("list")
    .description("List approval items in the durable SQLite ApprovalInbox.")
    .option(
      "--status <status>",
      "Filter by approval status (pending, approved, rejected).",
    )
    .option("--limit <count>", "Maximum items to return.", "50")
    .option("--db <path>", "Override SQLite workflows database path.")
    .option("--json", "Output raw JSON.", false)
    .action(
      (options: {
        status?: string;
        limit: string;
        db?: string;
        json: boolean;
      }) => {
        const cwd = process.cwd();
        const rawStatus = options.status?.trim();
        let statusFilter: ApprovalStatus | undefined;
        if (rawStatus) {
          if (!isValidApprovalStatus(rawStatus)) {
            console.error(
              `Invalid status "${rawStatus}". Expected one of: ${APPROVAL_STATUSES.join(", ")}.`,
            );
            finalizeExit(1);
            return;
          }
          statusFilter = rawStatus;
        }
        const parsedLimit = Number.parseInt(options.limit, 10);
        const limit =
          Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50;
        const dbPath = options.db?.trim() || workflowsDbPath(cwd);
        const inbox = new ApprovalInbox({ dbPath, cwd });
        try {
          const approvals = inbox.list({
            ...(statusFilter ? { status: statusFilter } : {}),
            limit,
          });
          if (options.json) {
            console.log(JSON.stringify({ approvals }, null, 2));
          } else if (approvals.length === 0) {
            console.log("No approvals found.");
          } else {
            for (const item of approvals) {
              console.log(
                `${item.id}\t${item.status}\t${item.source}\t${item.title}\t${item.createdAt}`,
              );
            }
          }
          finalizeExit(0);
        } finally {
          inbox.close();
        }
      },
    );

  approvalsCmd
    .command("approve")
    .description("Approve a pending item in the SQLite ApprovalInbox.")
    .argument("<id>", "Approval item ID.")
    .option("--by <actor>", "Approver identity.")
    .option("--note <note>", "Optional approval note.")
    .option(
      "--resume",
      "Immediately resume the linked paused workflow run if present.",
      false,
    )
    .option("--db <path>", "Override SQLite workflows database path.")
    .option("--json", "Output raw JSON.", false)
    .action(
      async (
        id: string,
        options: {
          by?: string;
          note?: string;
          resume: boolean;
          db?: string;
          json: boolean;
        },
      ) => {
        const cwd = process.cwd();
        const dbPath = options.db?.trim() || workflowsDbPath(cwd);
        const store = new WorkflowStore({ dbPath, cwd });
        try {
          const decided = store.approvals.decide(id.trim(), "approved", {
            ...(options.by?.trim() ? { decidedBy: options.by.trim() } : {}),
            ...(options.note?.trim()
              ? { decisionNote: options.note.trim() }
              : {}),
          });
          if (!decided) {
            console.error(`Approval "${id.trim()}" not found.`);
            finalizeExit(1);
            return;
          }
          let resumedRun: WorkflowRunResult | undefined;
          if (options.resume && decided.runId) {
            resumedRun = await resumeWorkflowRun(decided.runId, {
              cwd,
              store,
              ...(options.by?.trim() ? { actor: options.by.trim() } : {}),
            });
          }
          if (options.json) {
            console.log(
              JSON.stringify(
                {
                  approval: decided,
                  ...(resumedRun ? { run: resumedRun } : {}),
                },
                null,
                2,
              ),
            );
          } else {
            console.log(`Approved ${decided.id} (${decided.title}).`);
            if (resumedRun) {
              printWorkflowRunSummary(resumedRun);
            }
          }
          const exitOk =
            !resumedRun ||
            resumedRun.status === "completed" ||
            resumedRun.status === "awaiting_approval";
          finalizeExit(exitOk ? 0 : 1);
        } finally {
          store.close();
        }
      },
    );

  approvalsCmd
    .command("reject")
    .description("Reject a pending item in the SQLite ApprovalInbox.")
    .argument("<id>", "Approval item ID.")
    .option("--by <actor>", "Reviewer identity.")
    .option("--note <note>", "Optional rejection note.")
    .option("--db <path>", "Override SQLite workflows database path.")
    .option("--json", "Output raw JSON.", false)
    .action(
      (
        id: string,
        options: {
          by?: string;
          note?: string;
          db?: string;
          json: boolean;
        },
      ) => {
        const cwd = process.cwd();
        const dbPath = options.db?.trim() || workflowsDbPath(cwd);
        const store = new WorkflowStore({ dbPath, cwd });
        try {
          const decided = store.approvals.decide(id.trim(), "rejected", {
            ...(options.by?.trim() ? { decidedBy: options.by.trim() } : {}),
            ...(options.note?.trim()
              ? { decisionNote: options.note.trim() }
              : {}),
          });
          if (!decided) {
            console.error(`Approval "${id.trim()}" not found.`);
            finalizeExit(1);
            return;
          }
          if (options.json) {
            console.log(JSON.stringify({ approval: decided }, null, 2));
          } else {
            console.log(`Rejected ${decided.id} (${decided.title}).`);
          }
          finalizeExit(0);
        } finally {
          store.close();
        }
      },
    );
}
