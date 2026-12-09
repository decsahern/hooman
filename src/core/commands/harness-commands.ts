import { existsSync } from "node:fs";
import type { AvailableCommand } from "@agentclientprotocol/sdk";
import { loadEffectiveHooks, trustProjectHooks } from "../hooks/index.js";
import { initOrgWorkspace, type OrgPreset } from "../org-init/index.js";
import {
  installPack,
  listInstalledPacks,
  verifyInstalledPacks,
} from "../packs/index.js";
import {
  getBrowserPreviewBackend,
  openExternalBrowser,
} from "../utils/browser.js";
import { localHooksJsonPath } from "../utils/paths.js";
import {
  findWorkflow,
  loadWorkflows,
  runWorkflow,
} from "../workflows/index.js";

export type HarnessCommandSpec = AvailableCommand & {
  kind: "control" | "prompt";
};

export const HARNESS_SLASH_COMMANDS: readonly HarnessCommandSpec[] = [
  {
    name: "console",
    description: "Open or stop the local Enterprise Operator Web Console.",
    input: { hint: "[port|stop]" },
    kind: "control",
  },
  {
    name: "init-org",
    description:
      "Scaffold .hooman/ policy, hooks, org roles, and multi-repo routing.",
    input: { hint: "[org-name] [engineering|ops|full]" },
    kind: "control",
  },
  {
    name: "retro",
    description:
      "Show the compounding harness retro report from ledger.sqlite.",
    input: { hint: "[days]" },
    kind: "control",
  },
  {
    name: "knowledge",
    description:
      "Search the grounded knowledge store or show external MCP setup.",
    input: { hint: "<query> | mcp" },
    kind: "control",
  },
  {
    name: "pack",
    description: "List, verify, or install versioned organization packs.",
    input: { hint: "list | verify | install <source>" },
    kind: "control",
  },
  {
    name: "workflow",
    description: "List or run declarative .hooman/workflows/ pipelines.",
    input: { hint: "list | run <name>" },
    kind: "control",
  },
  {
    name: "hooks",
    description: "Show lifecycle hooks status or trust .hooman/hooks.json.",
    input: { hint: "status | trust" },
    kind: "control",
  },
  {
    name: "morning-brief",
    description:
      "Generate a grounded Chief-of-Staff Morning Brief from knowledge & spend.",
    kind: "control",
  },
  {
    name: "meeting",
    description:
      "Save meeting notes into Knowledge Brain (Decisions, Follow-ups, People).",
    input: { hint: "<title> | <notes>" },
    kind: "control",
  },
  {
    name: "job",
    description:
      "Manage durable multi-day autonomous jobs (list, create, status, tick).",
    input: { hint: "list | create <goal> | status <id> | tick" },
    kind: "control",
  },
  {
    name: "kpi",
    description:
      "Record KPIs, view the 5-lever turnaround scorecard, or export the Board/LP report.",
    input: {
      hint: "scorecard | record <metric> <value> [--baseline] | report",
    },
    kind: "control",
  },
  {
    name: "compound",
    description:
      "Distill session learnings into AGENTS.md, skills, hooks, or policy.",
    input: { hint: "optional focus" },
    kind: "prompt",
  },
  {
    name: "pre-pr-check",
    description:
      "Run local shift-left PR checks and PR_REVIEW_LESSONS before pushing.",
    input: { hint: "optional target repo" },
    kind: "prompt",
  },
  {
    name: "brief",
    description:
      "Generate a grounded Operator Briefing with decisions & follow-ups.",
    input: { hint: "optional topic or timeframe" },
    kind: "prompt",
  },
];

const CONTROL_NAMES = new Set(
  HARNESS_SLASH_COMMANDS.filter((c) => c.kind === "control").map((c) => c.name),
);

const PROMPT_NAMES = new Set(
  HARNESS_SLASH_COMMANDS.filter((c) => c.kind === "prompt").map((c) => c.name),
);

export function isHarnessControlCommand(name: string): boolean {
  return CONTROL_NAMES.has(name.trim().toLowerCase());
}

export function isHarnessPromptCommand(name: string): boolean {
  return PROMPT_NAMES.has(name.trim().toLowerCase());
}

export function expandHarnessPromptCommand(
  name: string,
  args: string,
): string | null {
  const key = name.trim().toLowerCase();
  const extra = args.trim();
  const suffix = extra ? `\n\nFocus / additional context: ${extra}` : "";

  switch (key) {
    case "compound":
      return (
        "Activate and follow the `hooman-compound` skill for this session. " +
        "Audit what failed first, what fixed it, and any user corrections, then propose concrete updates to AGENTS.md, PR_REVIEW_LESSONS.md, .hooman/skills/, .hooman/hooks.json, or .hooman/policy.json." +
        suffix
      );
    case "pre-pr-check":
      return (
        "Activate and follow the `hooman-pre-pr-check` skill on the current workspace. " +
        "Read PR_REVIEW_LESSONS.md / AGENTS.md, inspect git diff, run the repo's verification commands (typecheck, lint, test, build), and report `Self-check: passed at <short-sha>` or exact failures." +
        suffix
      );
    case "brief":
      return (
        "Use the `hooman-operator` skill (Workflow 1: Operator Briefing). " +
        "Query `knowledge_search` and read-only workspace/MCP tools first, cite only verified sources, and structure output with ## Summary, ## Observations, ## Decisions, ## Follow-ups, ## People, ## Projects, and ## Suggested next steps." +
        suffix
      );
    default:
      return null;
  }
}

type RunningConsole = {
  url: string;
  cwd: string;
  close: () => Promise<void>;
};

let activeConsole: RunningConsole | null = null;

export async function stopActiveConsole(): Promise<boolean> {
  if (!activeConsole) {
    return false;
  }
  const current = activeConsole;
  activeConsole = null;
  await current.close();
  return true;
}

async function openConsoleUrl(
  url: string,
  agent?: object,
  openBrowser = true,
): Promise<void> {
  if (!openBrowser) {
    return;
  }
  try {
    const backend = getBrowserPreviewBackend(agent);
    if (backend) {
      await backend.open(url);
      return;
    }
    await openExternalBrowser(url);
  } catch {
    // Headless or browser-unavailable environments still receive the URL in chat.
  }
}

async function handleConsoleCommand(
  args: string,
  options: { cwd: string; agent?: object; openBrowser?: boolean },
): Promise<string> {
  const trimmed = args.trim().toLowerCase();
  if (trimmed === "stop" || trimmed === "close") {
    const stopped = await stopActiveConsole();
    return stopped
      ? "Stopped the local Enterprise Operator Web Console."
      : "No Operator Web Console is currently running.";
  }

  if (activeConsole) {
    await openConsoleUrl(
      activeConsole.url,
      options.agent,
      options.openBrowser !== false,
    );
    return `Operator Web Console already running at ${activeConsole.url} (run \`/console stop\` to close).`;
  }

  const parsedPort = /^\d+$/.test(trimmed)
    ? Number.parseInt(trimmed, 10)
    : 4173;
  const { createConsoleServer } = await import("../../console/index.js");

  const startOnPort = async (port: number) => {
    const srv = createConsoleServer({ cwd: options.cwd, port });
    const bound = await srv.start();
    const url = `http://${bound.host}:${bound.port}`;
    activeConsole = { url, cwd: options.cwd, close: srv.close };
    return url;
  };

  let url: string;
  try {
    url = await startOnPort(parsedPort);
  } catch {
    url = await startOnPort(0);
  }

  await openConsoleUrl(url, options.agent, options.openBrowser !== false);
  return `Operator Web Console running at ${url} (run \`/console stop\` to shut it down).`;
}

function parseInitOrgArgs(args: string): {
  orgName: string;
  preset: OrgPreset;
} {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  let preset: OrgPreset = "full";
  if (tokens.length > 0) {
    const last = tokens[tokens.length - 1]!.toLowerCase();
    if (last === "engineering" || last === "ops" || last === "full") {
      preset = last;
      tokens.pop();
    }
  }
  const orgName = tokens.join(" ").trim() || "Organization";
  return { orgName, preset };
}

async function handleInitOrgCommand(
  args: string,
  cwd: string,
): Promise<string> {
  const { orgName, preset } = parseInitOrgArgs(args);
  const res = initOrgWorkspace({ targetDir: cwd, orgName, preset });
  const lines = [
    `Initialized **${orgName}** (\`${preset}\` preset) in \`${cwd}\`.`,
    `- Created ${res.createdFiles.length} file(s)`,
    `- Auto-detected ${res.detectedRepos.length} child git repo(s)`,
  ];
  if (res.createdFiles.length > 0) {
    lines.push("", "Files:");
    for (const file of res.createdFiles.slice(0, 15)) {
      lines.push(`- \`${file}\``);
    }
  }
  return lines.join("\n");
}

async function handleRetroCommand(args: string): Promise<string> {
  const parsed = Number.parseInt(args.trim(), 10);
  const sinceDays = Number.isFinite(parsed) && parsed > 0 ? parsed : 7;
  const { ExecutionLedger } = await import("../governance/index.js");
  const { generateHarnessRetro } = await import("../evals/index.js");
  const ledger = new ExecutionLedger();
  try {
    const retro = generateHarnessRetro(ledger, { sinceDays });
    return retro.markdown;
  } finally {
    ledger.close();
  }
}

async function handleKnowledgeCommand(
  args: string,
  cwd: string,
): Promise<string> {
  const trimmed = args.trim();
  if (!trimmed || trimmed.toLowerCase() === "mcp") {
    const mcpSnippet = JSON.stringify(
      {
        mcpServers: {
          "hooman-knowledge": {
            command: "hooman",
            args: ["knowledge", "mcp"],
          },
        },
      },
      null,
      2,
    );
    return [
      "Hooman already exposes `knowledge_search`, `knowledge_upsert`, and `knowledge_correct` natively inside this session.",
      "",
      "To share this same knowledge brain with external tools (Cursor, Claude Desktop, Antigravity), add this MCP config:",
      "```json",
      mcpSnippet,
      "```",
      "",
      "Or search right here with `/knowledge <query>`.",
    ].join("\n");
  }

  const { KnowledgeStore } = await import("../knowledge/index.js");
  const { knowledgeDbPath } = await import("../utils/paths.js");
  const store = new KnowledgeStore(knowledgeDbPath("project", cwd));
  try {
    const res = store.search(trimmed, { limit: 8 });
    if (!res.grounded || res.hits.length === 0) {
      return res.message ?? "I don't have verified information on that.";
    }
    const lines = [`Grounded knowledge results for "${trimmed}":`, ""];
    for (const hit of res.hits) {
      lines.push(
        `- **[${hit.record.type} · ${hit.record.status} · ${hit.record.authority}] ${hit.record.title}** (\`${hit.record.slug}\`, source: \`${hit.record.source}\`): ${hit.record.compiledTruth}`,
      );
    }
    return lines.join("\n");
  } finally {
    store.close();
  }
}

function handlePackCommand(args: string, cwd: string): string {
  const [sub = "list", ...rest] = args.trim().split(/\s+/).filter(Boolean);
  const action = sub.toLowerCase();
  if (action === "list") {
    const entries = listInstalledPacks(cwd);
    if (entries.length === 0) {
      return "No packs installed in `.hooman/packs.lock.json`. Use `/pack install <path-or-git-url>`.";
    }
    return entries
      .map((e) => `- **${e.name}@${e.version}** (${e.source})`)
      .join("\n");
  }
  if (action === "verify") {
    const results = verifyInstalledPacks(cwd);
    if (results.length === 0) {
      return "No packs installed to verify.";
    }
    return results
      .map(
        (r) =>
          `- ${r.ok ? "OK" : "FAIL"} **${r.name}**${r.reason ? ` — ${r.reason}` : ""}`,
      )
      .join("\n");
  }
  if (action === "install") {
    const source = rest.join(" ").trim();
    if (!source) {
      return "Usage: `/pack install <local-path-or-git-url>`";
    }
    const installed = installPack(source, cwd);
    return `Installed pack **${installed.name}@${installed.version}** (${installed.installedFiles.length} file(s), sha256=${installed.digest.slice(0, 12)}).`;
  }
  return "Unknown `/pack` subcommand. Use `list`, `verify`, or `install <source>`.";
}

async function handleWorkflowCommand(
  args: string,
  cwd: string,
): Promise<string> {
  const [sub = "list", ...rest] = args.trim().split(/\s+/).filter(Boolean);
  const action = sub.toLowerCase();
  const wfDir = `${cwd}/.hooman/workflows`;
  if (action === "list") {
    const items = loadWorkflows(wfDir);
    if (items.length === 0) {
      return "No workflows found under `.hooman/workflows/`. Run `/init-org` to scaffold starter workflows.";
    }
    return items
      .map(
        (w) =>
          `- **${w.id}** (${w.definition.name})${w.definition.description ? ` — ${w.definition.description}` : ""}`,
      )
      .join("\n");
  }
  if (action === "run") {
    const target = rest.join(" ").trim();
    if (!target) {
      return "Usage: `/workflow run <name>`";
    }
    const found = findWorkflow(target, wfDir);
    if (!found) {
      return `Workflow "${target}" not found under \`.hooman/workflows/\`.`;
    }
    const result = await runWorkflow(found.definition, { cwd });
    const lines = [
      `Workflow **${result.name}**: ${result.ok ? "passed" : "failed"}`,
      "",
      ...result.steps.map(
        (s) =>
          `- \`${s.id}\` (${s.type}): **${s.status}**${s.output ? ` — ${s.output.slice(0, 200)}` : ""}`,
      ),
    ];
    return lines.join("\n");
  }
  return "Unknown `/workflow` subcommand. Use `list` or `run <name>`.";
}

function handleHooksCommand(args: string, cwd: string): string {
  const action = (args.trim().split(/\s+/)[0] ?? "status").toLowerCase();
  const projectHooksFile = localHooksJsonPath(cwd);
  if (action === "trust") {
    if (!existsSync(projectHooksFile)) {
      return `No project hooks file found at \`${projectHooksFile}\`.`;
    }
    const digest = trustProjectHooks(projectHooksFile);
    return `Trusted \`${projectHooksFile}\` (sha256=${digest.slice(0, 12)}).`;
  }

  const effective = loadEffectiveHooks({ cwd });
  const lines = [
    "Lifecycle hooks status:",
    `- PreToolUse: ${effective.PreToolUse.length}`,
    `- PostToolUse: ${effective.PostToolUse.length}`,
    `- Stop gates: ${effective.Stop.length}`,
    `- SessionStart: ${effective.SessionStart.length}`,
    `- PreCompact: ${effective.PreCompact.length}`,
  ];
  if (effective.untrustedProjectHooksPath) {
    lines.push(
      `- Warning: untrusted project hooks at \`${effective.untrustedProjectHooksPath}\` (run \`/hooks trust\` to enable).`,
    );
  }
  return lines.join("\n");
}

async function handleJobCommand(args: string, cwd: string): Promise<string> {
  const [sub = "list", ...rest] = args.trim().split(/\s+/).filter(Boolean);
  const action = sub.toLowerCase();
  const { JobRunner, JobStore, jobsDbPath } = await import("../jobs/index.js");
  const store = new JobStore(jobsDbPath(cwd));
  try {
    if (action === "list") {
      const jobs = store.listJobs({ limit: 25 });
      if (jobs.length === 0) {
        return "No autonomous jobs found. Create one with `/job create <goal>`.";
      }
      return jobs
        .map(
          (j) =>
            `- \`${j.id.slice(0, 8)}\` **${j.title}** — \`${j.status}\` ($${j.spentUsd.toFixed(2)}/$${j.maxBudgetUsd.toFixed(2)})`,
        )
        .join("\n");
    }
    if (action === "create" || action === "start") {
      const goal = rest.join(" ").trim();
      if (!goal) {
        return "Usage: `/job create <goal>`";
      }
      const created = store.createJob({
        title: goal.slice(0, 80),
        goal,
      });
      return [
        `Created job **${created.job.title}** (\`${created.job.id}\`, status: \`${created.job.status}\`, budget: $${created.job.maxBudgetUsd.toFixed(2)}).`,
        ...created.steps.map(
          (s) => `- ${s.seq}. ${s.title} (\`${s.kind}\`, \`${s.status}\`)`,
        ),
      ].join("\n");
    }
    if (action === "status") {
      const query = rest.join(" ").trim();
      if (!query) {
        return "Usage: `/job status <id>`";
      }
      const match =
        store.getJob(query) ??
        store.listJobs({ limit: 100 }).find((j) => j.id.startsWith(query));
      const details = match ? store.getJobWithDetails(match.id) : null;
      if (!details) {
        return `Job "${query}" not found.`;
      }
      return [
        `Job **${details.job.title}** (\`${details.job.id}\`) — \`${details.job.status}\` ($${details.job.spentUsd.toFixed(2)}/$${details.job.maxBudgetUsd.toFixed(2)})`,
        `Goal: ${details.job.goal}`,
        ...details.steps.map(
          (s) => `- ${s.seq}. ${s.title} (\`${s.kind}\`): **${s.status}**`,
        ),
      ].join("\n");
    }
    if (action === "tick") {
      const runner = new JobRunner({ store });
      const tick = await runner.tick();
      if (tick.processed === 0) {
        return "No due jobs to advance right now.";
      }
      return [
        `Processed ${tick.processed} due job(s):`,
        ...tick.results.map(
          (r) =>
            `- \`${r.jobId.slice(0, 8)}\` -> \`${r.status}\`${r.error ? ` (${r.error})` : ""}`,
        ),
      ].join("\n");
    }
    return "Unknown `/job` subcommand. Use `list`, `create <goal>`, `status <id>`, or `tick`.";
  } finally {
    store.close();
  }
}

async function handleKpiCommand(args: string, cwd: string): Promise<string> {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const action = (tokens[0] ?? "scorecard").toLowerCase();
  const rest = tokens.slice(1);
  const { generateTurnaroundReport, kpiDbPath, KpiStore } =
    await import("../kpi/index.js");
  const { ledgerDbPath } = await import("../utils/paths.js");
  const store = new KpiStore(kpiDbPath(cwd));
  try {
    if (action === "record") {
      const isBaseline = rest.includes("--baseline");
      const positional = rest.filter((t) => t !== "--baseline");
      const metricKey = positional[0]?.trim() ?? "";
      const rawValue = positional[1]?.trim() ?? "";
      const value = Number(rawValue);
      if (!metricKey || !rawValue || !Number.isFinite(value)) {
        return "Usage: `/kpi record <metricKey> <value> [--baseline]`";
      }
      const notes = positional.slice(2).join(" ").trim() || undefined;
      const point = store.recordMetric({
        metricKey,
        value,
        isBaseline,
        ...(notes ? { notes } : {}),
      });
      return `Recorded ${point.isBaseline ? "baseline " : ""}**${point.label}** (\`${point.metricKey}\`) = \`${point.value}\` (${point.unit}).`;
    }
    if (action === "report") {
      const report = generateTurnaroundReport({
        kpiStore: store,
        orgName: "Organization",
        ledgerDb: ledgerDbPath(),
      });
      return report.markdown;
    }
    if (action === "scorecard") {
      const scorecard = store.computeScorecard({
        orgName: "Organization",
        ledgerDb: ledgerDbPath(),
      });
      const roi =
        scorecard.aiRoi.roiMultiple !== null
          ? `${scorecard.aiRoi.roiMultiple.toFixed(2)}x`
          : "N/A";
      const lines = [
        `**Turnaround Scorecard (${scorecard.periodDays}d)** — AI Spend: $${scorecard.aiRoi.aiSpendUsd.toFixed(2)} | Margin Impact: $${scorecard.aiRoi.estimatedMarginImpactUsd.toFixed(2)} | ROI: **${roi}**`,
        `Tracked: ${scorecard.totals.trackedCount} (▲ ${scorecard.totals.improvedCount} improved, ▼ ${scorecard.totals.regressedCount} regressed)`,
        "",
        ...scorecard.levers.map(
          (l) =>
            `- **${l.label}**: ${l.trackedCount} tracked (▲ ${l.improvedCount}, ▼ ${l.regressedCount})`,
        ),
      ];
      return lines.join("\n");
    }
    return "Unknown `/kpi` subcommand. Use `scorecard`, `record <metricKey> <value> [--baseline]`, or `report`.";
  } finally {
    store.close();
  }
}

export async function runHarnessControlCommand(
  name: string,
  args: string,
  options: { cwd: string; agent?: object; openBrowser?: boolean },
): Promise<string> {
  const key = name.trim().toLowerCase();
  switch (key) {
    case "console":
      return handleConsoleCommand(args, options);
    case "init-org":
      return handleInitOrgCommand(args, options.cwd);
    case "retro":
      return handleRetroCommand(args);
    case "knowledge":
      return handleKnowledgeCommand(args, options.cwd);
    case "pack":
      return handlePackCommand(args, options.cwd);
    case "workflow":
      return handleWorkflowCommand(args, options.cwd);
    case "hooks":
      return handleHooksCommand(args, options.cwd);
    case "job":
      return handleJobCommand(args, options.cwd);
    case "kpi":
      return handleKpiCommand(args, options.cwd);
    case "morning-brief": {
      const { generateMorningBrief } =
        await import("../chief-of-staff/index.js");
      const res = generateMorningBrief({ cwd: options.cwd });
      return `${res.brief}\n\nSaved durable artifact: \`${res.artifact.filePath}\``;
    }
    case "meeting": {
      const trimmed = args.trim();
      if (!trimmed) {
        return "Usage: `/meeting <Meeting Title> | <notes with Decision: ... or Action: ...>`";
      }
      const sep = trimmed.indexOf("|");
      const title =
        sep >= 0
          ? trimmed.slice(0, sep).trim() || "Meeting Notes"
          : "Meeting Notes";
      const notes = sep >= 0 ? trimmed.slice(sep + 1).trim() : trimmed;
      const { processMeetingWriteback } =
        await import("../chief-of-staff/index.js");
      const res = processMeetingWriteback({ cwd: options.cwd, title, notes });
      return [
        `Indexed meeting **${title}** (\`${res.artifact.filePath}\`)`,
        `- Knowledge records saved: ${res.recordsCreated.length}`,
        `- Follow-ups captured: ${res.draftFollowUps.length}`,
      ].join("\n");
    }
    default:
      return `Unknown command "/${name}".`;
  }
}
