#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Command, Option } from "commander";
import { bootstrap } from "./core/index.js";
import { createMcpManager } from "./core/mcp/index.js";
import { createToolApprovalIntervention } from "./exec/approvals.js";
import { chat } from "./chat/index.js";
import {
  ChatApprovalController,
  createChatApprovalIntervention,
} from "./chat/approvals.js";
import {
  ChatQuestionController,
  createChatAskUserBackend,
} from "./chat/questions.js";
import { setAskUserBackend } from "./core/tools/ask-user.js";
import {
  createOsBrowserPreviewBackend,
  setBrowserPreviewBackend,
} from "./core/utils/browser.js";
import {
  canPromptForQuestion,
  createExecAskUserBackend,
} from "./exec/questions.js";
import {
  ChatTurnSteeringController,
  createChatTurnSteeringIntervention,
} from "./chat/steering.js";
import { configure } from "./configure/index.js";
import { onboard } from "./onboarding/index.js";
import { runAcpStdio } from "./acp/index.js";
import { main as daemon, type DaemonCliOverrides } from "./daemon/index.js";
import { AcpDaemonClient } from "./daemon/acp-client.js";
import { createDaemonPermissionHandler } from "./daemon/approvals.js";
import { DaemonDashboardStore } from "./daemon/dashboard/store.js";
import { startDaemonMcpProxy } from "./daemon/mcproxy/index.js";
import { DaemonSessionRegistry } from "./daemon/session-registry.js";
import { launchDaemonDashboard } from "./daemon/ui/index.js";
import {
  flushAgentMemory,
  runWithAgentMemoryScope,
} from "./core/memory/index.js";
import { createSessionConfig } from "./core/session-config.js";
import { getModeState, type SessionMode } from "./core/state/session-mode.js";
import { isYoloEnabled } from "./core/state/yolo.js";
import {
  formatModeNames,
  getModeIds,
  isKnownSessionMode,
} from "./core/modes/index.js";
import {
  latestCliSession,
  listCliSessions,
  type CliSessionSummary,
} from "./core/sessions/list-cli-sessions.js";
import {
  createRuntimeConfig,
  createRuntimeMcpConfig,
} from "./core/runtime-config.js";
import { hasOnboardingConfig } from "./core/utils/onboarding-config.js";
import {
  createModelDownloadLogger,
  subscribeModelDownloadProgress,
} from "./core/utils/download-progress.js";
import {
  patchSdkLogger,
  quietChatLogs,
  redirectLogs,
} from "./core/utils/logging.js";
import {
  activeProviderName,
  parseReasoningEffortArg,
  REASONING_EFFORT_LEVELS,
  REASONING_EFFORT_OFF,
  withReasoningEffort,
} from "./core/utils/reasoning-effort.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionConfig } from "./core/session-config.js";
import {
  installGitHooks,
  scanStagedDiffForSecrets,
  trustProjectHooks,
} from "./core/hooks/index.js";
import { initOrgWorkspace, type OrgPreset } from "./core/org-init/index.js";
import {
  autoSyncInstalledPacks,
  checkPackFreshness,
  installPack,
  listInstalledPacks,
  verifyInstalledPacks,
} from "./core/packs/index.js";
import { localHooksJsonPath } from "./core/utils/paths.js";
import {
  findWorkflow,
  loadWorkflows,
  runWorkflow,
} from "./core/workflows/index.js";

async function readPackageMeta(): Promise<{
  name: string;
  description: string;
  version: string;
}> {
  const packageUrl = new URL("../package.json", import.meta.url);
  const pkg = JSON.parse(await readFile(packageUrl, "utf8")) as {
    bin?: string | Record<string, string>;
    name?: string;
    description?: string;
    version?: string;
  };
  const commandName =
    typeof pkg.bin === "string"
      ? pkg.name
      : pkg.bin && typeof pkg.bin === "object"
        ? Object.keys(pkg.bin)[0]
        : undefined;
  return {
    name: commandName ?? pkg.name ?? "hooman",
    description: pkg.description ?? "Hooman CLI",
    version: pkg.version ?? "0.0.0",
  };
}

const packageMeta = await readPackageMeta();

/**
 * Grace period after cleanup before the process is force-exited. Long enough for
 * buffered stdout/stderr to flush (e.g. when output is piped), short enough that
 * exit never feels like a hang.
 */
const FORCE_EXIT_GRACE_MS = 250;

/**
 * Ends the CLI with the given code. Prefers a natural event-loop drain, but if
 * lingering handles (commonly MCP HTTP/SSE keep-alive sockets or stdio children)
 * keep the loop alive, force-exits after a short grace period so shutdown never
 * hangs. The timer is unref'd so a clean run still exits immediately.
 */
function finalizeExit(code: number): void {
  process.exitCode = code;
  const timer = setTimeout(() => process.exit(code), FORCE_EXIT_GRACE_MS);
  timer.unref?.();
}

function cliSessionIdOption(): Option {
  return new Option("-s, --session <id>", "Session ID to use.");
}

function cliContinueOption(): Option {
  return new Option(
    "-C, --continue",
    "Resume the latest session in the current project.",
  );
}

function cliSessionModeOption(): Option {
  return new Option(
    "-m, --mode <mode>",
    `Session mode: ${formatModeNames()}. Agent is the full tool surface; ask is read-oriented; plan is the plan-file workflow; design is HTML artifacts under .hooman/design.`,
  )
    .choices(getModeIds())
    .default("agent");
}

function cliEffortOption(): Option {
  return new Option(
    "--effort <level>",
    "Reasoning effort for the active model provider.",
  ).choices([...REASONING_EFFORT_LEVELS, REASONING_EFFORT_OFF]);
}

function cliModelOption(): Option {
  return new Option(
    "--model <name>",
    "Named LLM from config.json to use for this run.",
  );
}

function cliYoloOption(kind: "interactive" | "daemon"): Option {
  const description =
    kind === "daemon"
      ? "Allow all tools without remote approval or prompts."
      : "Allow all tools without prompting for approval.";
  return new Option("--yolo", description);
}

/** Attach the shared agent-bootstrap flags used by exec, chat, and daemon. */
function addCliAgentBootstrapOptions(
  command: Command,
  kind: "interactive" | "daemon",
): Command {
  return command
    .addOption(cliSessionIdOption())
    .addOption(cliContinueOption())
    .addOption(cliSessionModeOption())
    .addOption(cliEffortOption())
    .addOption(cliModelOption())
    .addOption(cliYoloOption(kind));
}

type CliSessionModeOption = {
  mode: string;
};

/** Shared flags on commands that bootstrap an agent (exec, chat, daemon). */
type CliAgentBootstrapFlags = CliSessionModeOption & {
  session?: string;
  continue?: boolean;
  effort?: string;
  model?: string;
  yolo?: boolean;
};

async function resolveCliSessionId(
  options: Pick<CliAgentBootstrapFlags, "session" | "continue">,
): Promise<string | undefined> {
  const pinned = options.session?.trim();
  if (pinned) {
    return pinned;
  }
  if (options.continue) {
    return (await latestCliSession())?.sessionId;
  }
  return undefined;
}

/**
 * Apply `--model` / `--effort` to a session config before bootstrap. Model is
 * applied first so effort targets the selected provider. Matches chat `/model`
 * and `/effort` persistence rules (base-config entries only).
 */
function applyCliModelAndEffort(
  config: SessionConfig,
  options: Pick<CliAgentBootstrapFlags, "model" | "effort">,
): void {
  const modelName = options.model?.trim();
  if (modelName) {
    const match = config.llms.find((entry) => entry.name === modelName);
    if (!match) {
      const available = config.llms.map((entry) => entry.name).join(", ");
      throw new Error(
        `Unknown model "${modelName}". Configured models: ${available || "(none)"}.`,
      );
    }
    config.update({
      llms: config.llms.map((entry) => ({
        ...entry,
        default: entry.name === match.name,
      })),
    });
    config.persistToDisk((base) =>
      base.llms.some((entry) => entry.name === match.name)
        ? {
            llms: base.llms.map((entry) => ({
              ...entry,
              default: entry.name === match.name,
            })),
          }
        : null,
    );
  }

  if (options.effort === undefined) {
    return;
  }
  const parsed = parseReasoningEffortArg(options.effort);
  if (!parsed) {
    throw new Error(
      `Unknown reasoning effort "${options.effort}". Use off, minimal, low, medium, or high.`,
    );
  }
  const providerName = activeProviderName(config);
  if (!providerName) {
    throw new Error("No active model provider to set reasoning effort on.");
  }
  config.update({
    providers: config.providers.map((entry) =>
      entry.name === providerName
        ? {
            ...entry,
            options: withReasoningEffort(entry.options, parsed.value),
          }
        : entry,
    ) as typeof config.providers,
  });
  config.persistToDisk((base) =>
    base.providers.some((entry) => entry.name === providerName)
      ? {
          providers: base.providers.map((entry) =>
            entry.name === providerName
              ? {
                  ...entry,
                  options: withReasoningEffort(entry.options, parsed.value),
                }
              : entry,
          ) as typeof base.providers,
        }
      : null,
  );
}

const REDACTED = "[REDACTED]";
const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|token|secret|password|authorization|cookie|accesskeyid|secretaccesskey|sessiontoken|headers|env|clientid|clientsecret)/i;

function redactSensitiveValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(() => REDACTED);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>).map((key) => [
        key,
        REDACTED,
      ]),
    );
  }
  return REDACTED;
}

function redactCredentials(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactCredentials(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        return [key, redactSensitiveValue(entry)];
      }
      return [key, redactCredentials(entry)];
    }),
  );
}

function formatSessionAge(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  const deltaMs = Date.now() - date.getTime();
  if (!Number.isFinite(deltaMs)) {
    return "unknown";
  }
  if (deltaMs < 60_000) {
    return "just now";
  }
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d ago`;
  }
  return date.toISOString().slice(0, 10);
}

function printSessionList(rows: CliSessionSummary[]): void {
  const headers = ["session", "updated", "title"] as const;
  const tableRows = rows.map((row) => ({
    session: row.sessionId,
    updated: formatSessionAge(row.updatedAt),
    title: row.title,
  }));
  const widths = headers.map((header) =>
    Math.max(
      header.length,
      ...tableRows.map((row) => row[header as keyof typeof row].length),
    ),
  );
  const formatColumns = (values: string[]): string =>
    values
      .map((value, index) => value.padEnd(widths[index] ?? value.length))
      .join("  ");

  console.log(formatColumns(headers.map((header) => header)));
  for (const row of tableRows) {
    console.log(formatColumns(headers.map((header) => row[header])));
  }
}

const program = new Command()
  .name(packageMeta.name)
  .description(packageMeta.description)
  .version(packageMeta.version, "-v, --version")
  .showHelpAfterError(true);

const execCommand = program
  .command("exec")
  .description("Bootstrap an agent and run a single prompt.")
  .argument("<prompt>", "Prompt to run once.");
addCliAgentBootstrapOptions(execCommand, "interactive").action(
  async (prompt: string, options: CliAgentBootstrapFlags) => {
    // Keep third-party `console.*` chatter (e.g. the Hugging Face Hub's
    // "Downloading …" lines) off stdout, which carries the agent output.
    redirectLogs();
    const config = createSessionConfig();
    applyCliModelAndEffort(config, options);
    const sessionId =
      (await resolveCliSessionId(options)) || crypto.randomUUID();
    const {
      agent,
      mcp: { manager },
    } = await bootstrap(
      "default",
      {
        userId: "default",
        sessionId,
        yolo: Boolean(options.yolo),
        mode: options.mode,
        interventions: [createToolApprovalIntervention()],
      },
      true,
      config,
    );
    if (canPromptForQuestion()) {
      setAskUserBackend(agent, createExecAskUserBackend());
    }
    setBrowserPreviewBackend(agent, createOsBrowserPreviewBackend());
    // Model weights download progress (llama.cpp GGUF fetch on first use):
    // live single-line updates on a TTY, coarse log lines when piped.
    const stopDownloadProgress = subscribeModelDownloadProgress(
      createModelDownloadLogger({ stream: process.stderr }),
    );
    try {
      await runWithAgentMemoryScope(agent, () => agent.invoke(prompt));
    } finally {
      stopDownloadProgress();
      try {
        await flushAgentMemory(agent);
      } catch {}
      try {
        await manager.disconnect();
      } catch {}
    }
    finalizeExit(0);
  },
);

const chatCommand = program
  .command("chat")
  .description("Start an interactive, stateful CLI chat session.")
  .argument("[prompt]", "Optional initial prompt to run after startup.");
addCliAgentBootstrapOptions(chatCommand, "interactive").action(
  async (prompt: string | undefined, options: CliAgentBootstrapFlags) => {
    // Ink owns stdout: drop console/SDK chatter instead of redirecting it —
    // raw stderr writes would garble the live frame (see quietChatLogs).
    quietChatLogs();
    const config = createSessionConfig();
    applyCliModelAndEffort(config, options);
    let currentSessionId =
      (await resolveCliSessionId(options)) || crypto.randomUUID();
    let currentPrompt = prompt?.trim() || undefined;
    let currentYolo = Boolean(options.yolo);
    let currentMode = options.mode as SessionMode;
    while (true) {
      const approvals = new ChatApprovalController();
      const questions = new ChatQuestionController();
      const steering = new ChatTurnSteeringController();
      const {
        agent,
        mcp: { manager },
        registry,
      } = await bootstrap(
        "default",
        {
          userId: "default",
          sessionId: currentSessionId,
          yolo: currentYolo,
          mode: currentMode,
          interventions: [
            createChatApprovalIntervention(approvals),
            createChatTurnSteeringIntervention(steering),
          ],
        },
        false,
        config,
      );
      setAskUserBackend(agent, createChatAskUserBackend(questions));
      setBrowserPreviewBackend(agent, createOsBrowserPreviewBackend());

      try {
        const result = await chat({
          agent,
          config,
          manager,
          registry,
          sessionId: currentSessionId,
          prompt: currentPrompt,
          approvals,
          questions,
          steering,
          program: packageMeta.name,
        });
        if (result.nextAction === "configure") {
          await configure();
          config.reload();
          currentPrompt = undefined;
          // The config flow restored the chat screen on exit; clear it so the
          // re-bootstrapped session (which picks up any config changes) renders
          // cleanly instead of stacking below the restored frame.
          process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
          continue;
        }
        if (result.nextAction === "new") {
          currentSessionId = crypto.randomUUID();
          currentPrompt = undefined;
          currentYolo = isYoloEnabled(agent);
          currentMode = getModeState(agent).mode;
          continue;
        }
        if (result.nextAction === "resume" && result.resumeSessionId) {
          currentSessionId = result.resumeSessionId;
          currentPrompt = undefined;
          currentYolo = isYoloEnabled(agent);
          currentMode = getModeState(agent).mode;
          continue;
        }
        break;
      } finally {
        try {
          await flushAgentMemory(agent);
        } catch {}
        try {
          await manager.disconnect();
        } catch {}
      }
    }
    finalizeExit(0);
  },
);
const sessions = program
  .command("sessions")
  .description("List and inspect saved CLI sessions.");

sessions
  .command("list")
  .description("List saved sessions for the current project.")
  .action(async () => {
    const rows = await listCliSessions();
    if (rows.length === 0) {
      console.log("No saved sessions found.");
      return;
    }
    printSessionList(rows);
  });

program
  .command("config")
  .description(
    "Open the interactive configuration UI, or dump redacted runtime config with --debug.",
  )
  .option(
    "-d, --debug",
    "Dump merged runtime config.json for this working directory with secrets redacted.",
  )
  .action(async (options: { debug?: boolean }) => {
    if (options.debug) {
      const appConfig = createRuntimeConfig();
      const payload = {
        name: appConfig.name,
        providers: appConfig.providers,
        llms: appConfig.llms,
        search: appConfig.search,
        prompts: appConfig.prompts,
        tools: appConfig.tools,
        compaction: appConfig.compaction,
        daemon: appConfig.daemon,
      };
      const redacted = redactCredentials(payload);
      console.log(JSON.stringify(redacted, null, 2));
      return;
    }
    quietChatLogs();
    await configure();
    finalizeExit(0);
  });

program
  .command("setup")
  .description(
    "Run first-run setup to create ~/.hooman/config.json (inference + search).",
  )
  .action(async () => {
    quietChatLogs();
    const ok = await onboard();
    finalizeExit(ok ? 0 : 1);
  });

type DaemonCliFlags = CliSessionModeOption & {
  session?: string;
  effort?: string;
  model?: string;
  yolo?: boolean;
  sessionIdle?: string;
  maxActiveSessions?: string;
  mcpProxyPort?: string;
  debug?: boolean;
  dashboard?: boolean;
};

/** Parses a daemon numeric CLI override, throwing on a non-finite/negative value. */
function parseDaemonNonNegativeInt(raw: string, flag: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      `Invalid ${flag} "${raw}": expected a non-negative integer.`,
    );
  }
  return parsed;
}

const daemonCommand = program
  .command("daemon")
  .description(
    "Run a background daemon that multiplexes MCP channel notifications across ACP sessions.",
  );
daemonCommand
  .addOption(cliSessionIdOption())
  .addOption(cliSessionModeOption())
  .addOption(cliEffortOption())
  .addOption(cliModelOption())
  .addOption(cliYoloOption("daemon"))
  .option(
    "--session-idle <seconds>",
    "Idle seconds before an inactive ACP session closes (0 disables ordinary idle close; pool pressure still evicts).",
  )
  .option(
    "--max-active-sessions <count>",
    "Maximum number of concurrently active ACP sessions.",
  )
  .option(
    "--mcp-proxy-port <port>",
    "Fixed port for the local MCP tool proxy (default: ephemeral).",
  )
  .option(
    "--debug",
    "Log each MCP channel notification payload to the console.",
  )
  .option(
    "--no-dashboard",
    "Disable the interactive terminal dashboard and use plain log output.",
  )
  .action(async (options: DaemonCliFlags) => {
    const useDashboard =
      options.dashboard !== false && Boolean(process.stdout.isTTY);
    // Same as `exec`: console chatter joins the daemon's stderr diagnostics.
    // In dashboard mode raw stderr writes would garble the Ink frame, so
    // diagnostics route into the dashboard's drawer instead (wired below).
    if (!useDashboard) {
      redirectLogs();
    }
    const config = createSessionConfig();
    applyCliModelAndEffort(config, options);

    const sessionIdleTimeoutMs =
      options.sessionIdle !== undefined
        ? parseDaemonNonNegativeInt(options.sessionIdle, "--session-idle") *
          1000
        : config.daemon.sessions.timeout;
    const maxActiveSessions =
      options.maxActiveSessions !== undefined
        ? parseDaemonNonNegativeInt(
            options.maxActiveSessions,
            "--max-active-sessions",
          )
        : config.daemon.sessions.max;
    if (maxActiveSessions < 1) {
      throw new Error("--max-active-sessions must be at least 1.");
    }
    const mcpProxyPort =
      options.mcpProxyPort !== undefined
        ? parseDaemonNonNegativeInt(options.mcpProxyPort, "--mcp-proxy-port")
        : (config.daemon.mcproxy.port ?? 0);

    const cliOverrides: DaemonCliOverrides = {
      mode: options.mode,
      model: options.model,
      effort: options.effort,
      yolo: options.yolo,
    };

    const dashboard = useDashboard ? new DaemonDashboardStore() : undefined;
    dashboard?.setPoolMax(maxActiveSessions);

    const manager = createMcpManager(createRuntimeMcpConfig());
    let acpClient!: AcpDaemonClient;
    const registry = new DaemonSessionRegistry({
      maxActiveSessions,
      idleTimeoutMs: sessionIdleTimeoutMs,
      onClose: async (_externalKey, acpSessionId) => {
        try {
          await acpClient.closeSession(acpSessionId);
        } catch {}
      },
      onEvent: dashboard
        ? (event) => {
            dashboard.setPoolStats(registry.poolStats());
            switch (event.type) {
              case "slot_waiting":
                dashboard.onWaitingSlot(event.externalKey);
                break;
              case "idle":
                dashboard.onIdle(event.externalKey);
                break;
              case "disposed":
                dashboard.onDisposed(event.externalKey, event.reason);
                break;
              default:
                break;
            }
          }
        : undefined,
    });
    await registry.hydrate();

    const dashboardHandle = dashboard
      ? launchDaemonDashboard(dashboard, () => {
          // Simulates the same SIGINT the terminal would send on Ctrl+C, so
          // the dashboard's `q`/Ctrl+C key drives the exact shutdown path
          // `daemon()`'s stopper promise already listens for.
          process.kill(process.pid, "SIGINT");
        })
      : undefined;
    const mcpRefreshTimer = dashboard
      ? setInterval(
          () => dashboard.setMcpServerCount(manager.clients.size),
          2000,
        )
      : undefined;
    mcpRefreshTimer?.unref?.();

    try {
      const proxy = await startDaemonMcpProxy(manager, { port: mcpProxyPort });
      acpClient = new AcpDaemonClient({
        cliPath: fileURLToPath(import.meta.url),
        cwd: process.cwd(),
        onPermissionRequest: createDaemonPermissionHandler(manager, registry),
        onSessionUpdate: (notification) => {
          if (!dashboard) {
            return;
          }
          const externalKey = registry.externalKeyForAcpSession(
            notification.sessionId,
          );
          if (externalKey) {
            dashboard.onAcpUpdate(externalKey, notification);
          }
        },
        onChildStderr: (line) => {
          if (dashboard) {
            dashboard.addDiagnostic(`[acp] ${line}`);
          } else {
            process.stderr.write(`[daemon:acp] ${line}\n`);
          }
        },
        onChildConnected: () => dashboard?.setAcpChildState("connected"),
        onChildExit: () => {
          dashboard?.setAcpChildState("reconnecting");
          registry.invalidateRuntimes();
        },
      });
      try {
        await daemon({
          manager,
          acpClient,
          registry,
          mcpServer: proxy.mcpServer,
          cwd: process.cwd(),
          session: options.session,
          cliOverrides,
          debug: Boolean(options.debug),
          dashboard,
        });
      } finally {
        await acpClient.close();
        await proxy.close();
      }
    } finally {
      if (mcpRefreshTimer) {
        clearInterval(mcpRefreshTimer);
      }
      dashboardHandle?.stop();
      try {
        await manager.disconnect();
      } catch {}
    }
    finalizeExit(0);
  });

const mcp = program
  .command("mcp")
  .description("Manage MCP server authentication and status.");

mcp
  .command("auth")
  .description("Authenticate a remote MCP server with OAuth.")
  .argument("<server>", "Configured MCP server name.")
  .action(async (serverName: string) => {
    const manager = createMcpManager(createRuntimeMcpConfig());
    try {
      await manager.authenticate(serverName.trim());
      console.log(`Authenticated MCP server "${serverName.trim()}".`);
    } finally {
      await manager.disconnect().catch(() => undefined);
      finalizeExit(0);
    }
  });

mcp
  .command("logout")
  .description("Remove stored OAuth credentials for a remote MCP server.")
  .argument("<server>", "Configured MCP server name.")
  .addOption(
    new Option(
      "--scope <scope>",
      "Credentials to clear: all, client, tokens, or discovery.",
    )
      .choices(["all", "client", "tokens", "discovery"])
      .default("all"),
  )
  .action(
    async (
      serverName: string,
      options: { scope: "all" | "client" | "tokens" | "discovery" },
    ) => {
      const manager = createMcpManager(createRuntimeMcpConfig());
      try {
        await manager.logout(serverName.trim(), options.scope);
        console.log(
          `Cleared ${options.scope} OAuth credentials for MCP server "${serverName.trim()}".`,
        );
      } finally {
        await manager.disconnect().catch(() => undefined);
        finalizeExit(0);
      }
    },
  );

mcp
  .command("status")
  .description("Show OAuth status for configured MCP servers.")
  .action(async () => {
    const manager = createMcpManager(createRuntimeMcpConfig());
    try {
      const statuses = await manager.listAuthStatuses();
      if (statuses.length === 0) {
        console.log("No MCP servers configured.");
        return;
      }
      for (const status of statuses) {
        console.log(
          `${status.name}\t${status.transportType}\t${status.status}`,
        );
      }
    } finally {
      await manager.disconnect().catch(() => undefined);
      finalizeExit(0);
    }
  });

program
  .command("acp")
  .description(
    "Run as an Agent Client Protocol (ACP) agent on stdio for ACP-compatible clients.",
  )
  .action(async () => {
    // stdout *is* the JSON-RPC channel: any stray `console.*` write would
    // corrupt the protocol stream, so everything goes to stderr.
    redirectLogs();
    await runAcpStdio();
  });

const knowledge = program
  .command("knowledge")
  .description("Manage Hooman's local hybrid knowledge & decision store.");

knowledge
  .command("search")
  .description("Search local grounded knowledge records and decisions.")
  .argument("<query>", "Search query.")
  .action(async (query: string) => {
    const { KnowledgeStore } = await import("./core/knowledge/index.js");
    const store = new KnowledgeStore();
    try {
      const res = store.search(query);
      console.log(JSON.stringify(res, null, 2));
    } finally {
      store.close();
      finalizeExit(0);
    }
  });

knowledge
  .command("sync")
  .description("Export or import Markdown knowledge vault files.")
  .argument("<direction>", "export or import")
  .argument("<dir>", "Target vault directory.")
  .action(async (direction: string, dir: string) => {
    const { KnowledgeStore } = await import("./core/knowledge/index.js");
    const store = new KnowledgeStore();
    try {
      if (direction === "export") {
        const count = store.exportMarkdownVault(dir);
        console.log(`Exported ${count} record(s) to ${dir}.`);
      } else if (direction === "import") {
        const count = store.importMarkdownVault(dir);
        console.log(`Imported ${count} record(s) from ${dir}.`);
      } else {
        console.error('Use "export" or "import".');
        finalizeExit(1);
        return;
      }
      finalizeExit(0);
    } finally {
      store.close();
    }
  });

knowledge
  .command("mcp")
  .description("Run Hooman's knowledge brain as a stdio MCP server.")
  .action(async () => {
    redirectLogs();
    const { startKnowledgeMcpServer } =
      await import("./core/knowledge/index.js");
    await startKnowledgeMcpServer();
  });

const syncCmd = program
  .command("sync")
  .description(
    "Inspect OAuth connector status and run incremental background knowledge sync.",
  );

syncCmd
  .command("status")
  .description("Show OAuth provider connection status and sync watermarks.")
  .option("--json", "Output raw JSON.", false)
  .action(async (options: { json: boolean }) => {
    const {
      BUILT_IN_SYNC_ADAPTERS,
      listOAuthProviderStatuses,
      loadSyncState,
      syncStateJsonPath,
    } = await import("./core/sync/index.js");
    const providers = listOAuthProviderStatuses();
    const state = loadSyncState(syncStateJsonPath(process.cwd()));
    const adapters = BUILT_IN_SYNC_ADAPTERS.map((adapter) => ({
      id: adapter.id,
      providerId: adapter.providerId,
      label: adapter.label,
      watermark: state.connectors[adapter.id] ?? null,
    }));
    if (options.json) {
      console.log(JSON.stringify({ providers, adapters, state }, null, 2));
      finalizeExit(0);
      return;
    }
    console.log("OAuth providers:");
    for (const p of providers) {
      const stateLabel = p.connected
        ? p.expired
          ? "expired"
          : "connected"
        : p.configured
          ? "ready"
          : `missing ${p.missingEnvVars.join(", ")}`;
      console.log(`  ${p.providerId}\t${p.name}\t${stateLabel}`);
    }
    console.log("Sync adapters:");
    for (const a of adapters) {
      const wm = a.watermark;
      const summary = wm?.lastError
        ? `error: ${wm.lastError}`
        : wm?.lastSyncedAt
          ? `last=${wm.lastSyncedAt} items=${wm.itemsSynced}`
          : "never synced";
      console.log(`  ${a.id}\t${a.providerId}\t${summary}`);
    }
    finalizeExit(0);
  });

syncCmd
  .command("run")
  .description("Run incremental sync for connected OAuth connectors.")
  .option("--adapter <id>", "Run a specific sync adapter id.")
  .option("--provider <id>", "Run adapters for a specific OAuth provider id.")
  .option("--limit <count>", "Maximum items to fetch per adapter.")
  .option("--reset-cursor", "Ignore saved cursor and run a full sync.", false)
  .option("--json", "Output raw JSON.", false)
  .action(
    async (options: {
      adapter?: string;
      provider?: string;
      limit?: string;
      resetCursor: boolean;
      json: boolean;
    }) => {
      const { KnowledgeStore } = await import("./core/knowledge/index.js");
      const { knowledgeDbPath } = await import("./core/utils/paths.js");
      const { SyncEngine, syncStateJsonPath } =
        await import("./core/sync/index.js");
      const cwd = process.cwd();
      const parsedLimit = options.limit
        ? Number.parseInt(options.limit, 10)
        : undefined;
      const limit =
        parsedLimit !== undefined &&
        Number.isFinite(parsedLimit) &&
        parsedLimit > 0
          ? parsedLimit
          : undefined;
      const store = new KnowledgeStore(knowledgeDbPath("project", cwd));
      try {
        const engine = new SyncEngine({
          store,
          statePath: syncStateJsonPath(cwd),
        });
        const results = options.adapter?.trim()
          ? [
              await engine.syncConnector(options.adapter.trim(), {
                ...(limit !== undefined ? { limit } : {}),
                resetCursor: Boolean(options.resetCursor),
              }),
            ]
          : await engine.syncAllConnected({
              ...(options.provider?.trim()
                ? {
                    adapterIds: engine
                      .listAdapters()
                      .filter((a) => a.providerId === options.provider?.trim())
                      .map((a) => a.id),
                  }
                : {}),
              ...(limit !== undefined ? { limit } : {}),
            });
        if (options.json) {
          console.log(
            JSON.stringify(
              { ok: results.every((r) => r.ok), results },
              null,
              2,
            ),
          );
        } else if (results.length === 0) {
          console.log("No connected OAuth providers to sync.");
        } else {
          for (const r of results) {
            console.log(
              `${r.ok ? "ok" : "FAIL"}\t${r.adapterId}\titems=${r.itemsSynced}${r.error ? `\t${r.error}` : ""}`,
            );
          }
        }
        finalizeExit(results.every((r) => r.ok) ? 0 : 1);
      } finally {
        store.close();
      }
    },
  );

syncCmd
  .command("harvest")
  .description(
    "Harvest knowledge records from MCP tools declared in .hooman/sync-sources.json.",
  )
  .option("--source <id>", "Run a specific MCP sync source id.")
  .option("--json", "Output raw JSON.", false)
  .action(async (options: { source?: string; json: boolean }) => {
    const { KnowledgeStore } = await import("./core/knowledge/index.js");
    const { knowledgeDbPath } = await import("./core/utils/paths.js");
    const { harvestMcpSources, loadMcpSyncSources, syncStateJsonPath } =
      await import("./core/sync/index.js");
    const cwd = process.cwd();
    const config = loadMcpSyncSources(cwd);
    const enabledSources = config.sources.filter(
      (source) => source.enabled !== false,
    );
    if (enabledSources.length === 0) {
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              results: [],
              totalSources: 0,
              succeededSources: 0,
              failedSources: 0,
              totalItemsSynced: 0,
              harvestedAt: new Date().toISOString(),
            },
            null,
            2,
          ),
        );
      } else {
        console.log(
          "No enabled MCP sync sources found in .hooman/sync-sources.json.",
        );
      }
      finalizeExit(0);
      return;
    }

    const manager = createMcpManager(createRuntimeMcpConfig());
    const store = new KnowledgeStore(knowledgeDbPath("project", cwd));
    try {
      const sourceId = options.source?.trim();
      const summary = await harvestMcpSources({
        cwd,
        sink: store,
        statePath: syncStateJsonPath(cwd),
        ...(sourceId ? { sourceIds: [sourceId] } : {}),
        callTool: (serverName, toolName, args) =>
          manager.callServerTool(serverName, {
            name: toolName,
            arguments: args,
          }),
      });
      if (options.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else if (summary.results.length === 0) {
        console.log("No matching MCP sync sources to harvest.");
      } else {
        for (const r of summary.results) {
          console.log(
            `${r.ok ? "ok" : "FAIL"}\t${r.sourceId}\t${r.serverName}:${r.toolName}\titems=${r.itemsSynced}${r.error ? `\t${r.error}` : ""}`,
          );
        }
      }
      finalizeExit(summary.failedSources === 0 ? 0 : 1);
    } finally {
      store.close();
      await manager.disconnect().catch(() => undefined);
    }
  });

const workflowCmd = program
  .command("workflow")
  .description("List and run declarative workflows under .hooman/workflows/.");

workflowCmd
  .command("list")
  .description("List available workflows in the current workspace.")
  .action(() => {
    const items = loadWorkflows();
    if (items.length === 0) {
      console.log("No workflows found under .hooman/workflows/.");
    } else {
      for (const w of items) {
        console.log(
          `${w.id}\t${w.definition.name}\t${w.definition.description ?? ""}`,
        );
      }
    }
    finalizeExit(0);
  });

workflowCmd
  .command("run")
  .description("Execute a declarative workflow.")
  .argument("<name>", "Workflow id or name.")
  .action(async (name: string) => {
    const found = findWorkflow(name);
    if (!found) {
      console.error(`Workflow "${name}" not found.`);
      finalizeExit(1);
      return;
    }
    const result = await runWorkflow(found.definition, { cwd: process.cwd() });
    console.log(JSON.stringify(result, null, 2));
    finalizeExit(result.ok ? 0 : 1);
  });

const packCmd = program
  .command("pack")
  .description("Install, list, and verify versioned organization packs.");

packCmd
  .command("install")
  .description("Install a pack from a local directory or git URL.")
  .argument("<source>", "Local path or git URL.")
  .action((source: string) => {
    const entry = installPack(source, process.cwd());
    console.log(
      `Installed pack "${entry.name}@${entry.version}" (${entry.installedFiles.length} files, sha256=${entry.digest.slice(0, 12)}).`,
    );
    finalizeExit(0);
  });

packCmd
  .command("list")
  .description("List installed packs in the current workspace.")
  .action(() => {
    const entries = listInstalledPacks(process.cwd());
    if (entries.length === 0) {
      console.log("No packs installed.");
    } else {
      for (const e of entries) {
        console.log(`${e.name}\t${e.version}\t${e.source}`);
      }
    }
    finalizeExit(0);
  });

packCmd
  .command("verify")
  .description(
    "Verify installed pack file checksums against .hooman/packs.lock.json.",
  )
  .action(() => {
    const results = verifyInstalledPacks(process.cwd());
    let allOk = true;
    for (const r of results) {
      console.log(
        `${r.ok ? "ok" : "FAIL"}\t${r.name}${r.reason ? `\t${r.reason}` : ""}`,
      );
      if (!r.ok) {
        allOk = false;
      }
    }
    finalizeExit(allOk ? 0 : 1);
  });

packCmd
  .command("check")
  .description(
    "Check installed pack freshness against local/remote sources and optionally auto-sync stale packs.",
  )
  .option("--apply", "Automatically re-install stale packs.", false)
  .option("--json", "Output raw JSON.", false)
  .action((options: { apply: boolean; json: boolean }) => {
    const cwd = process.cwd();
    if (options.apply) {
      const result = autoSyncInstalledPacks({ cwd, apply: true });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.checked.length === 0) {
        console.log("No packs installed.");
      } else {
        for (const item of result.checked) {
          console.log(
            `${item.status}\t${item.id}@${item.version}${item.latestVersion && item.latestVersion !== item.version ? ` -> ${item.latestVersion}` : ""}${item.reason ? `\t${item.reason}` : ""}`,
          );
        }
        if (result.updated.length > 0) {
          console.log(
            `Auto-updated ${result.updated.length} pack(s): ${result.updated.map((u) => `${u.id}@${u.newVersion}`).join(", ")}.`,
          );
        }
        if (result.failed.length > 0) {
          for (const fail of result.failed) {
            console.error(
              `Failed to update pack "${fail.id}": ${fail.error ?? "unknown error"}`,
            );
          }
        }
      }
      finalizeExit(result.failed.length === 0 ? 0 : 1);
      return;
    }

    const items = checkPackFreshness({ cwd });
    if (options.json) {
      console.log(JSON.stringify({ packs: items }, null, 2));
    } else if (items.length === 0) {
      console.log("No packs installed.");
    } else {
      for (const item of items) {
        console.log(
          `${item.status}\t${item.id}@${item.version}${item.latestVersion && item.latestVersion !== item.version ? ` -> ${item.latestVersion}` : ""}${item.reason ? `\t${item.reason}` : ""}`,
        );
      }
    }
    finalizeExit(0);
  });

program
  .command("init-org")
  .description(
    "Scaffold a universal organization/enterprise .hooman/ workspace.",
  )
  .option("--name <org>", "Organization name.", "Organization")
  .option("--preset <preset>", "Preset: engineering, ops, or full.", "full")
  .option("--overwrite", "Overwrite existing scaffold files.", false)
  .action((options: { name: string; preset: string; overwrite: boolean }) => {
    const preset = (
      ["engineering", "ops", "full"].includes(options.preset)
        ? options.preset
        : "full"
    ) as OrgPreset;
    const res = initOrgWorkspace({
      targetDir: process.cwd(),
      orgName: options.name,
      preset,
      overwrite: Boolean(options.overwrite),
    });
    console.log(
      `Initialized "${options.name}" (${preset}): ${res.createdFiles.length} file(s) created, ${res.detectedRepos.length} child repo(s) detected.`,
    );
    finalizeExit(0);
  });

const hooksCmd = program
  .command("hooks")
  .description("Manage project lifecycle hook trust and Git guard hooks.");

hooksCmd
  .command("trust")
  .description("Trust the current workspace's .hooman/hooks.json digest.")
  .action(() => {
    const filePath = localHooksJsonPath();
    const digest = trustProjectHooks(filePath);
    console.log(`Trusted ${filePath} (sha256=${digest.slice(0, 12)}).`);
    finalizeExit(0);
  });

hooksCmd
  .command("install-git")
  .description(
    "Install Hooman-managed pre-commit and pre-push Git hooks (chaining any existing hooks).",
  )
  .option("--dry-run", "Preview changes without modifying Git hooks.", false)
  .option("--json", "Output raw JSON.", false)
  .action((options: { dryRun: boolean; json: boolean }) => {
    const result = installGitHooks({
      cwd: process.cwd(),
      dryRun: Boolean(options.dryRun),
    });
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      finalizeExit(result.ok ? 0 : 1);
      return;
    }
    if (!result.ok) {
      console.error(result.error ?? "Failed to install Git hooks.");
      finalizeExit(1);
      return;
    }
    for (const entry of result.hooks) {
      console.log(
        `${entry.action}\t${entry.hook}\t${entry.path}${entry.chainedBackupPath ? `\t(chained: ${entry.chainedBackupPath})` : ""}`,
      );
    }
    finalizeExit(0);
  });

hooksCmd
  .command("scan-staged")
  .description("Scan staged Git diff lines for leaked secrets.")
  .option("--json", "Output raw JSON.", false)
  .action((options: { json: boolean }) => {
    const result = scanStagedDiffForSecrets(process.cwd());
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      finalizeExit(result.ok ? 0 : 1);
      return;
    }
    if (!result.ok) {
      if (result.error) {
        console.error(`[hooman] ${result.error}`);
      } else {
        console.error(
          "[hooman] Blocked commit: potential secret(s) found in staged diff:",
        );
        for (const finding of result.findings) {
          const loc =
            finding.line !== undefined
              ? `${finding.file}:${finding.line}`
              : finding.file;
          console.error(
            `  - ${loc}: ${finding.name} (${finding.redactedSample})`,
          );
        }
        console.error(
          "[hooman] Remove the secret or set HOOMAN_SKIP_HOOKS=1 for an emergency override.",
        );
      }
      finalizeExit(1);
      return;
    }
    console.log(
      `Staged secret scan passed (${result.scannedFiles} file(s) scanned).`,
    );
    finalizeExit(0);
  });

function extractAgentReplyText(response: unknown): string {
  if (!response || typeof response !== "object") {
    return "";
  }
  const value = response as {
    lastMessage?: { content?: unknown[] };
    message?: { content?: unknown[] };
  };
  const blocks = value.lastMessage?.content ?? value.message?.content ?? [];
  return blocks
    .map((block) => {
      if (!block || typeof block !== "object") {
        return "";
      }
      const text = (block as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("")
    .trim();
}

async function runGroundedKnowledgeFallback(
  cwd: string,
  message: string,
): Promise<string> {
  const { KnowledgeStore } = await import("./core/knowledge/index.js");
  const { knowledgeDbPath } = await import("./core/utils/paths.js");
  const store = new KnowledgeStore(knowledgeDbPath("project", cwd));
  try {
    const search = store.search(message, { limit: 5 });
    if (!search.grounded || search.hits.length === 0) {
      return (
        search.message ??
        "I don't have verified information on that yet. Try saving meeting notes in Chief of Staff or connecting your tools under Connectors."
      );
    }
    return [
      "Grounded answer from company knowledge:",
      "",
      ...search.hits.map(
        (h) =>
          `• [${h.record.type} · ${h.record.authority}] ${h.record.title}: ${h.record.compiledTruth} (source: ${h.record.source})`,
      ),
    ].join("\n");
  } finally {
    store.close();
  }
}

function createConsoleChatRunner(
  cwd: string,
): (input: { message: string; mode: string }) => Promise<string> {
  const sessionId = crypto.randomUUID();
  return async ({ message, mode }) => {
    const { getCockpitSetupStatus } = await import("./console/index.js");
    const status = getCockpitSetupStatus({ cwd });
    if (!status.hasModel) {
      return runGroundedKnowledgeFallback(cwd, message);
    }

    const resolvedMode: SessionMode = isKnownSessionMode(mode) ? mode : "ask";

    let manager: { disconnect: () => Promise<void> } | null = null;
    try {
      const runtimeConfig = createRuntimeConfig();
      const booted = await bootstrap(
        "default",
        {
          userId: "console",
          sessionId,
          yolo: false,
          mode: resolvedMode,
        },
        false,
        runtimeConfig,
      );
      manager = booted.mcp.manager;
      try {
        const response = await runWithAgentMemoryScope(booted.agent, () =>
          booted.agent.invoke(message),
        );
        const text = extractAgentReplyText(response);
        if (text) {
          return text;
        }
      } finally {
        try {
          await flushAgentMemory(booted.agent);
        } catch {}
      }
    } catch {
      // Fall back gracefully to grounded local knowledge when live inference is unavailable.
    } finally {
      try {
        await manager?.disconnect();
      } catch {}
    }

    return runGroundedKnowledgeFallback(cwd, message);
  };
}

function createConsoleDigestDeliverer() {
  return async (input: {
    channel: "slack" | "teams" | "email";
    webhookUrl: string;
    title: string;
    markdown: string;
  }): Promise<{ ok: boolean; status?: number; error?: string }> => {
    const { deliverChiefOfStaffDigest } =
      await import("./core/chief-of-staff/index.js");
    const result = await deliverChiefOfStaffDigest({
      channel: input.channel,
      webhookUrl: input.webhookUrl,
      title: input.title,
      markdown: input.markdown,
    });
    return {
      ok: result.ok,
      ...(result.statusCode !== undefined ? { status: result.statusCode } : {}),
      ...(result.error !== undefined ? { error: result.error } : {}),
    };
  };
}

program
  .command("console")
  .description("Start the local self-hosted Enterprise Operator Web Console.")
  .option("--host <host>", "Host interface to bind (default: 127.0.0.1).")
  .option("--port <port>", "Port to bind on 127.0.0.1.", "4173")
  .action(async (options: { host?: string; port: string }) => {
    const { createConsoleServer } = await import("./console/index.js");
    const cwd = process.cwd();
    const host =
      options.host?.trim() ||
      process.env.HOOMAN_CONSOLE_HOST?.trim() ||
      "127.0.0.1";
    const port =
      Number.parseInt(
        options.port || process.env.HOOMAN_CONSOLE_PORT || "4173",
        10,
      ) || 4173;
    const srv = createConsoleServer({
      cwd,
      host,
      port,
      runChatTurn: createConsoleChatRunner(cwd),
      deliverDigest: createConsoleDigestDeliverer(),
    });
    const bound = await srv.start();
    console.log(
      `Hooman Operator Console listening at http://${bound.host}:${bound.port}`,
    );
    await new Promise<void>((resolve) => {
      const stop = () => resolve();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    await srv.close();
    finalizeExit(0);
  });

program
  .command("cockpit")
  .description(
    "Zero-terminal CEO Business Cockpit: auto-initializes workspace if needed, launches the Operator Console, and opens it in your browser.",
  )
  .option(
    "--name <org>",
    "Organization name when initializing.",
    "Organization",
  )
  .option("--host <host>", "Host interface to bind (default: 127.0.0.1).")
  .option("--port <port>", "Port to bind on 127.0.0.1.", "4173")
  .option("--no-open", "Start the Cockpit without opening a browser window.")
  .action(
    async (options: {
      name: string;
      host?: string;
      port: string;
      open: boolean;
    }) => {
      const { existsSync } = await import("node:fs");
      const { join } = await import("node:path");
      const cwd = process.cwd();
      if (!existsSync(join(cwd, ".hooman"))) {
        initOrgWorkspace({
          targetDir: cwd,
          orgName: options.name,
          preset: "full",
        });
      }
      const { createConsoleServer } = await import("./console/index.js");
      const { openExternalBrowser } = await import("./core/utils/browser.js");
      const host =
        options.host?.trim() ||
        process.env.HOOMAN_CONSOLE_HOST?.trim() ||
        "127.0.0.1";
      const port =
        Number.parseInt(
          options.port || process.env.HOOMAN_CONSOLE_PORT || "4173",
          10,
        ) || 4173;
      const srv = createConsoleServer({
        cwd,
        host,
        port,
        runChatTurn: createConsoleChatRunner(cwd),
        deliverDigest: createConsoleDigestDeliverer(),
      });
      const bound = await srv.start();
      const url = `http://${bound.host}:${bound.port}`;
      console.log(`Hooman CEO Cockpit running at ${url}`);
      if (options.open !== false) {
        await openExternalBrowser(url).catch(() => {});
      }
      await new Promise<void>((resolve) => {
        const stop = () => resolve();
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      await srv.close();
      finalizeExit(0);
    },
  );

program
  .command("install-app")
  .description(
    "Install a zero-terminal desktop launcher shortcut for the Hooman CEO Cockpit.",
  )
  .addOption(
    new Option(
      "--platform <platform>",
      "Target platform override (win32, darwin, or linux).",
    ).choices(["win32", "darwin", "linux"]),
  )
  .option("--port <port>", "Localhost port for Hooman Cockpit.", "4173")
  .option("--workspace <dir>", "Workspace directory for Hooman Cockpit.")
  .option("--output-dir <dir>", "Custom output directory for generated files.")
  .option("--name <name>", "Display name for the desktop application shortcut.")
  .option(
    "--no-autostart",
    "Do not install a macOS LaunchAgent for silent login autostart.",
  )
  .option(
    "--dry-run",
    "Preview launcher files to create without writing anything to disk.",
    false,
  )
  .action(
    async (options: {
      platform?: "win32" | "darwin" | "linux";
      port: string;
      workspace?: string;
      outputDir?: string;
      name?: string;
      autostart: boolean;
      dryRun: boolean;
    }) => {
      const { installDesktopLauncher } = await import("./desktop/index.js");
      const port = Number.parseInt(options.port, 10) || 4173;
      const result = installDesktopLauncher({
        ...(options.platform ? { platform: options.platform } : {}),
        port,
        cliPath: fileURLToPath(import.meta.url),
        workspaceDir: options.workspace ?? process.cwd(),
        ...(options.outputDir ? { outputDir: options.outputDir } : {}),
        ...(options.name ? { appName: options.name } : {}),
        installAutoStart: options.autostart !== false,
        dryRun: Boolean(options.dryRun),
      });
      console.log(
        `${result.dryRun ? "[dry-run] Planned" : "Installed"} Hooman desktop launcher (${result.platform}) at ${result.primaryPath}`,
      );
      console.log(`Cockpit URL: ${result.url}`);
      console.log(`Files (${result.files.length}):`);
      for (const file of result.files) {
        console.log(`  - [${file.kind}] ${file.path}`);
      }
      if (result.instructions.length > 0) {
        console.log("Next steps:");
        for (const step of result.instructions) {
          console.log(`  ${step}`);
        }
      }
      finalizeExit(0);
    },
  );

program
  .command("eval")
  .description("Run a deterministic harness evaluation suite JSON file.")
  .argument("<file>", "Path to EvalSuite JSON file.")
  .action(async (file: string) => {
    const { EvalSuiteSchema, runEvalSuite } =
      await import("./core/evals/index.js");
    const suite = EvalSuiteSchema.parse(
      JSON.parse(readFileSync(join(process.cwd(), file), "utf8")),
    );
    const report = await runEvalSuite(suite.cases, async (c) => ({
      output: c.prompt,
    }));
    console.log(JSON.stringify(report, null, 2));
    finalizeExit(0);
  });

program
  .command("retro")
  .description(
    "Generate a compounding harness retro report from ledger.sqlite.",
  )
  .option("--since <days>", "Lookback window in days.", "7")
  .action(async (options: { since: string }) => {
    const { ExecutionLedger } = await import("./core/governance/index.js");
    const { generateHarnessRetro } = await import("./core/evals/index.js");
    const sinceDays = Number.parseInt(options.since, 10) || 7;
    const ledger = new ExecutionLedger();
    try {
      const retro = generateHarnessRetro(ledger, { sinceDays });
      console.log(retro.markdown);
    } finally {
      ledger.close();
      finalizeExit(0);
    }
  });

const jobCmd = program
  .command("job")
  .description("Manage durable multi-day autonomous outcome jobs.");

jobCmd
  .command("list")
  .description("List autonomous jobs in the current workspace.")
  .option("--status <status>", "Filter by job status.")
  .option("--json", "Output raw JSON.", false)
  .action(async (options: { status?: string; json: boolean }) => {
    const { JOB_STATUSES, JobStore, jobsDbPath } =
      await import("./core/jobs/index.js");
    const store = new JobStore(jobsDbPath(process.cwd()));
    try {
      const status =
        options.status &&
        (JOB_STATUSES as readonly string[]).includes(options.status)
          ? (options.status as (typeof JOB_STATUSES)[number])
          : undefined;
      const jobs = store.listJobs({
        ...(status ? { status } : {}),
        limit: 100,
      });
      if (options.json) {
        console.log(JSON.stringify({ jobs }, null, 2));
      } else if (jobs.length === 0) {
        console.log("No autonomous jobs found.");
      } else {
        for (const j of jobs) {
          console.log(
            `${j.id}\t${j.status}\t$${j.spentUsd.toFixed(2)}/$${j.maxBudgetUsd.toFixed(2)}\t${j.title}`,
          );
        }
      }
      finalizeExit(0);
    } finally {
      store.close();
    }
  });

jobCmd
  .command("create")
  .description("Create a durable multi-day autonomous job.")
  .argument("<goal>", "Outcome goal for the job.")
  .option("--title <title>", "Short title for the job.")
  .option("--budget <usd>", "Hard max budget cap in USD.", "5")
  .option("--metric <key>", "Optional KPI metric key to track.")
  .option("--run", "Advance the job immediately after creation.", false)
  .option("--json", "Output raw JSON.", false)
  .action(
    async (
      goal: string,
      options: {
        title?: string;
        budget: string;
        metric?: string;
        run: boolean;
        json: boolean;
      },
    ) => {
      const { JobRunner, JobStore, jobsDbPath } =
        await import("./core/jobs/index.js");
      const maxBudgetUsd = Number(options.budget);
      if (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd < 0) {
        console.error("Invalid --budget: expected a non-negative number.");
        finalizeExit(1);
        return;
      }
      const store = new JobStore(jobsDbPath(process.cwd()));
      try {
        let details = store.createJob({
          title: options.title?.trim() || goal.trim().slice(0, 80),
          goal: goal.trim(),
          maxBudgetUsd,
          ...(options.metric?.trim()
            ? { kpiTarget: { metricKey: options.metric.trim() } }
            : {}),
        });
        if (options.run) {
          const runner = new JobRunner({ store });
          details = (await runner.runJobOnce(details.job.id)) ?? details;
        }
        if (options.json) {
          console.log(JSON.stringify(details, null, 2));
        } else {
          console.log(
            `Created job ${details.job.id} (${details.job.status}) — ${details.job.title} [budget $${details.job.maxBudgetUsd.toFixed(2)}]`,
          );
          for (const step of details.steps) {
            console.log(
              `  ${step.seq}. [${step.status}] ${step.title} (${step.kind})`,
            );
          }
        }
        finalizeExit(0);
      } finally {
        store.close();
      }
    },
  );

jobCmd
  .command("tick")
  .description("Advance all due autonomous jobs right now.")
  .option("--now <iso>", "Override current ISO timestamp for schedule checks.")
  .option("--json", "Output raw JSON.", false)
  .action(async (options: { now?: string; json: boolean }) => {
    const { JobRunner, JobStore, jobsDbPath } =
      await import("./core/jobs/index.js");
    const store = new JobStore(jobsDbPath(process.cwd()));
    try {
      const runner = new JobRunner({ store });
      const tick = await runner.tick(options.now?.trim() || undefined);
      if (options.json) {
        console.log(JSON.stringify(tick, null, 2));
      } else if (tick.processed === 0) {
        console.log("No due jobs to process.");
      } else {
        for (const r of tick.results) {
          console.log(
            `${r.jobId}\t${r.status}${r.error ? `\t${r.error}` : ""}`,
          );
        }
      }
      finalizeExit(0);
    } finally {
      store.close();
    }
  });

const kpiCmd = program
  .command("kpi")
  .description(
    "Track 5-lever SaaS/SME value-creation KPIs and export Board/LP turnaround reports.",
  );

kpiCmd
  .command("record")
  .description("Record a baseline or current KPI data point.")
  .argument("<metricKey>", "Standard or custom metric key (e.g. mrr_usd).")
  .argument("<value>", "Numeric value.")
  .option("--baseline", "Mark this data point as the Day 1 baseline.", false)
  .option("--lever <lever>", "KPI lever (required for custom metrics).")
  .option("--label <label>", "Human-readable label (optional).")
  .option("--unit <unit>", "Unit (usd, pct, count, ratio, hours, minutes).")
  .option(
    "--direction <dir>",
    "Direction: higher_is_better or lower_is_better.",
  )
  .option("--notes <notes>", "Optional note for this snapshot.")
  .option("--json", "Output raw JSON.", false)
  .action(
    async (
      metricKey: string,
      rawValue: string,
      options: {
        baseline: boolean;
        lever?: string;
        label?: string;
        unit?: string;
        direction?: string;
        notes?: string;
        json: boolean;
      },
    ) => {
      const value = Number(rawValue);
      if (!Number.isFinite(value)) {
        console.error(`Invalid numeric value "${rawValue}".`);
        finalizeExit(1);
        return;
      }
      const { kpiDbPath, KpiStore } = await import("./core/kpi/index.js");
      const store = new KpiStore(kpiDbPath(process.cwd()));
      try {
        const point = store.recordMetric({
          metricKey: metricKey.trim(),
          value,
          isBaseline: Boolean(options.baseline),
          ...(options.lever
            ? {
                lever: options.lever as Parameters<
                  typeof store.recordMetric
                >[0]["lever"],
              }
            : {}),
          ...(options.label ? { label: options.label } : {}),
          ...(options.unit ? { unit: options.unit } : {}),
          ...(options.direction
            ? {
                direction: options.direction as Parameters<
                  typeof store.recordMetric
                >[0]["direction"],
              }
            : {}),
          ...(options.notes ? { notes: options.notes } : {}),
        });
        if (options.json) {
          console.log(JSON.stringify(point, null, 2));
        } else {
          console.log(
            `Recorded ${point.isBaseline ? "baseline " : ""}${point.metricKey} (${point.label}) = ${point.value} ${point.unit}`,
          );
        }
        finalizeExit(0);
      } finally {
        store.close();
      }
    },
  );

kpiCmd
  .command("scorecard")
  .description("Display the live 5-lever turnaround scorecard.")
  .option("--org <name>", "Organization name.", "Organization")
  .option("--days <days>", "Lookback period in days.", "30")
  .option("--hourly-rate <usd>", "Blended team hourly rate in USD.", "75")
  .option("--json", "Output raw JSON.", false)
  .action(
    async (options: {
      org: string;
      days: string;
      hourlyRate: string;
      json: boolean;
    }) => {
      const { kpiDbPath, KpiStore } = await import("./core/kpi/index.js");
      const { ledgerDbPath } = await import("./core/utils/paths.js");
      const periodDays = Number.parseInt(options.days, 10) || 30;
      const hourlyRateUsd = Number(options.hourlyRate) || 75;
      const store = new KpiStore(kpiDbPath(process.cwd()));
      try {
        const scorecard = store.computeScorecard({
          orgName: options.org,
          ledgerDb: ledgerDbPath(),
          periodDays,
          hourlyRateUsd,
        });
        if (options.json) {
          console.log(JSON.stringify(scorecard, null, 2));
        } else {
          const roi =
            scorecard.aiRoi.roiMultiple !== null
              ? `${scorecard.aiRoi.roiMultiple.toFixed(2)}x`
              : "N/A";
          console.log(
            `${scorecard.orgName} — Turnaround Scorecard (${scorecard.periodDays}d)`,
          );
          console.log(
            `AI Spend: $${scorecard.aiRoi.aiSpendUsd.toFixed(2)} | Margin Impact: $${scorecard.aiRoi.estimatedMarginImpactUsd.toFixed(2)} | ROI: ${roi}`,
          );
          for (const lever of scorecard.levers) {
            console.log(
              `  ${lever.label}: ${lever.trackedCount} tracked (▲ ${lever.improvedCount}, ▼ ${lever.regressedCount})`,
            );
          }
        }
        finalizeExit(0);
      } finally {
        store.close();
      }
    },
  );

kpiCmd
  .command("report")
  .description(
    "Generate the Board / LP Value-Creation & Margin Turnaround Report.",
  )
  .option("--org <name>", "Organization name.", "Organization")
  .option("--days <days>", "Lookback period in days.", "30")
  .option("--hourly-rate <usd>", "Blended team hourly rate in USD.", "75")
  .option("--json", "Output JSON { scorecard, markdown }.", false)
  .action(
    async (options: {
      org: string;
      days: string;
      hourlyRate: string;
      json: boolean;
    }) => {
      const { generateTurnaroundReport, kpiDbPath, KpiStore } =
        await import("./core/kpi/index.js");
      const { JobStore, jobsDbPath } = await import("./core/jobs/index.js");
      const { ledgerDbPath } = await import("./core/utils/paths.js");
      const { existsSync } = await import("node:fs");
      const cwd = process.cwd();
      const periodDays = Number.parseInt(options.days, 10) || 30;
      const hourlyRateUsd = Number(options.hourlyRate) || 75;
      let activeJobsSummary;
      const jPath = jobsDbPath(cwd);
      if (existsSync(jPath)) {
        const jStore = new JobStore(jPath);
        try {
          const jobs = jStore.listJobs({ limit: 50 });
          if (jobs.length > 0) {
            activeJobsSummary = jobs.map((j) => ({
              id: j.id,
              name: j.title,
              schedule: j.nextRunAt ?? "on-demand",
              status: j.status,
              lastRunAt: j.updatedAt,
              summary: `${j.goal} ($${j.spentUsd.toFixed(2)}/$${j.maxBudgetUsd.toFixed(2)})`,
            }));
          }
        } finally {
          jStore.close();
        }
      }
      const store = new KpiStore(kpiDbPath(cwd));
      try {
        const report = generateTurnaroundReport({
          kpiStore: store,
          orgName: options.org,
          ledgerDb: ledgerDbPath(),
          periodDays,
          hourlyRateUsd,
          ...(activeJobsSummary ? { activeJobsSummary } : {}),
        });
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(report.markdown);
        }
        finalizeExit(0);
      } finally {
        store.close();
      }
    },
  );

// Default Strands SDK logger for every command (warn+ on stderr); the
// commands above additionally re-route or silence global `console` output
// per surface — utility commands (sessions/config --debug/mcp) keep stdout intact.
patchSdkLogger();

// No args: first-run onboarding when config.json is missing, otherwise chat.
if (process.argv.slice(2).length === 0) {
  if (!hasOnboardingConfig()) {
    quietChatLogs();
    if (!(await onboard())) {
      finalizeExit(1);
    } else {
      await program.parseAsync([...process.argv, "chat"]);
    }
  } else {
    await program.parseAsync([...process.argv, "chat"]);
  }
} else {
  await program.parseAsync(process.argv);
}
