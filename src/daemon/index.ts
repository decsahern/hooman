import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { stderr } from "node:process";
import type {
  ContentBlock,
  SessionNotification,
  SetSessionConfigOptionRequest,
} from "@agentclientprotocol/sdk";
import {
  CONFIG_ID_EFFORT,
  CONFIG_ID_MODE,
  CONFIG_ID_MODEL,
  CONFIG_ID_YOLO,
} from "../acp/session-config.js";
import type { ChannelOrigin } from "../core/approvals/channel-ask.js";
import {
  BudgetCircuitBreaker,
  ExecutionLedger,
  isLedgerEnabled,
  resolveDailyBudgetUsd,
} from "../core/governance/index.js";
import { KnowledgeStore } from "../core/knowledge/index.js";
import { HOOMAN_CHANNEL } from "../core/mcp/index.js";
import type {
  ChannelMessage,
  ChannelSubscription,
  Manager as McpManager,
} from "../core/mcp/index.js";
import {
  createKnowledgeStoreSink,
  harvestMcpSources,
  loadMcpSyncSources,
  syncSourcesJsonPath,
  syncStateJsonPath,
  type McpToolCaller,
} from "../core/sync/index.js";
import { knowledgeDbPath } from "../core/utils/paths.js";
import {
  decideApprovalAndResume,
  loadWorkflows,
  runWorkflow,
  workflowsDbPath as defaultWorkflowsDbPath,
  type WorkflowExecutorDeps,
} from "../core/workflows/index.js";
import type { AcpDaemonClient } from "./acp-client.js";
import { attachmentPathsToAcpBlocks } from "./attachments.js";
import {
  createSlackRiverServer,
  type SlackApprovalDecisionHandler,
  type SlackRiverServer,
} from "./channels/index.js";
import type { DaemonDashboardStore } from "./dashboard/store.js";
import type { DaemonMcpProxyServer } from "./mcproxy/index.js";
import {
  ensureProfileWorktree,
  evaluateChannelPolicy,
  loadDaemonProfiles,
  localProfilesPath,
  routeProfileForChannel,
  type DaemonProfile,
} from "./profiles/index.js";
import { KeyedTurnQueue } from "./queue.js";
import type { DaemonSessionRegistry } from "./session-registry.js";
import {
  createWebhookServer,
  CronTriggerScheduler,
  type CronLoopHandle,
  type WebhookRouteConfig,
  type WebhookTriggerServer,
} from "./triggers/index.js";

export type DaemonCliOverrides = {
  mode?: string;
  model?: string;
  effort?: string;
  yolo?: boolean;
};

export type DaemonExtraCronJob = {
  id: string;
  schedule: string;
  enabled?: boolean;
  maxRunsPerWeek?: number;
  /** Custom async callback (e.g. Slice 3 workflow `scheduleCron` runner). */
  onFire?: (context: {
    id: string;
    schedule: string;
    firedAt: Date;
    cwd: string;
  }) => Promise<void> | void;
  /** Optional prompt to enqueue as a profile-scoped daemon turn when `onFire` is omitted. */
  prompt?: string;
  profileId?: string;
  draftOnly?: boolean;
};

export type DaemonPeriodicHook = {
  id: string;
  intervalMs: number;
  runImmediately?: boolean;
  enabled?: boolean;
  run: (context: {
    cwd: string;
    manager: McpManager;
    debug: (text: string) => void;
  }) => Promise<void> | void;
};

export type DaemonSlackOptions = {
  host?: string;
  port?: number;
  signingSecret?: string;
  botToken?: string;
  defaultProfileId?: string;
  knowledgeDb?: string;
  peoplePath?: string;
  fetchImpl?: typeof fetch;
};

export type DaemonWebhookOptions = {
  host?: string;
  port?: number;
  enabled?: boolean;
};

export type DaemonMcpSyncOptions = {
  enabled?: boolean;
  intervalMs?: number;
  runImmediately?: boolean;
  knowledgeDb?: string;
  callTool?: McpToolCaller;
};

export type DaemonRuntimeHandle = {
  profiles: readonly DaemonProfile[];
  webhookAddress?: { host: string; port: number };
  slackAddress?: { host: string; port: number };
  tickCrons: (now?: Date) => Promise<string[]>;
  waitForIdle: () => Promise<void>;
  stop: () => void;
};

export type RunDaemonOptions = {
  manager: McpManager;
  acpClient: AcpDaemonClient;
  registry: DaemonSessionRegistry;
  mcpServer: DaemonMcpProxyServer;
  cwd: string;
  /** Fallback external-session component when a notification carries no `hooman/session`. */
  session?: string;
  cliOverrides: DaemonCliOverrides;
  debug?: boolean;
  /** When set, diagnostics route into the dashboard instead of raw stderr writes. */
  dashboard?: DaemonDashboardStore;
  /** Optional static profile list; when omitted, profiles are loaded from `profilesDir` / `.hooman/profiles`. */
  profiles?: readonly DaemonProfile[];
  /** Custom directory containing `.hooman/profiles/*.json`. */
  profilesDir?: string;
  /** Optional SQLite path override for `ExecutionLedger` budget enforcement. */
  ledgerDbPath?: string;
  /** Optional SQLite path override for durable `WorkflowStore` / `ApprovalInbox`. */
  workflowsDbPath?: string;
  /** Optional executor overrides for scheduled workflow crons and resumed approval runs. */
  workflowDeps?: Omit<WorkflowExecutorDeps, "store" | "cwd" | "dbPath">;
  /** Automatically schedule discovered `.hooman/workflows/*` carrying `scheduleCron` (default `true`). */
  enableWorkflowCrons?: boolean;
  /** Include `~/.hooman/workflows` when discovering scheduled workflow crons (default `true`). */
  includeUserWorkflows?: boolean;
  /** Optional background MCP sync harvester settings (`.hooman/sync-sources.json`). */
  mcpSync?: DaemonMcpSyncOptions;
  /** Pluggable interactive approval decision handler for Slack `@river` `[Approve]` / `[Reject]` cards (defaults to Slice 3 SQLite `ApprovalInbox` + `resumeWorkflowRun`; pass `null` to disable). */
  approvalDecider?: SlackApprovalDecisionHandler | null;
  /** Pluggable external cron jobs (e.g. Slice 3 workflow `scheduleCron` entries). */
  extraCronJobs?: readonly DaemonExtraCronJob[];
  /** Pluggable background periodic loops (e.g. Slice 2 `harvestMcpSources`). */
  periodicHooks?: readonly DaemonPeriodicHook[];
  /** Cron scheduler polling interval in milliseconds (defaults to 15_000ms). */
  cronTickIntervalMs?: number;
  /** Optional webhook server bind settings (defaults to `127.0.0.1:0` when webhook triggers exist). */
  webhook?: DaemonWebhookOptions;
  /** Optional Slack `@river` bridge settings (overrides `HOOMAN_SLACK_*` env vars). */
  slack?: DaemonSlackOptions;
  /** Optional abort signal for programmatic shutdown in tests and embedded hosts. */
  signal?: AbortSignal;
  /** Invoked once channels, crons, webhooks, and Slack servers are bound and ready. */
  onReady?: (handle: DaemonRuntimeHandle) => void;
};

export function resolveExternalKey(
  message: ChannelMessage,
  cliSessionFallback?: string,
  profile?: DaemonProfile,
): string {
  const { server, channel } = message.meta.subscription;
  const raw = message.meta.session?.trim() || cliSessionFallback?.trim();
  const baseKey = raw ? `${server}:${channel}:${raw}` : `${server}:${channel}`;
  return profile ? `profile:${profile.id}:${baseKey}` : baseKey;
}

function resolveUserId(message: ChannelMessage, externalKey: string): string {
  const raw = message.meta.user?.trim();
  return raw ? `${message.meta.subscription.server}:${raw}` : externalKey;
}

function buildOrigin(message: ChannelMessage): ChannelOrigin {
  return {
    server: message.meta.subscription.server,
    ...(message.meta.source ? { source: message.meta.source } : {}),
    ...(message.meta.user ? { user: message.meta.user } : {}),
    ...(message.meta.session ? { session: message.meta.session } : {}),
    ...(message.meta.thread ? { thread: message.meta.thread } : {}),
  };
}

async function toPromptBlocks(
  message: ChannelMessage,
): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [{ type: "text", text: message.prompt }];
  if (message.attachments.length > 0) {
    blocks.push(...(await attachmentPathsToAcpBlocks(message.attachments)));
  }
  return blocks;
}

function formatSubscriptions(
  subscriptions: readonly ChannelSubscription[],
): string {
  if (subscriptions.length === 0) {
    return "none";
  }
  const servers = [
    ...new Set(subscriptions.map((subscription) => subscription.server)),
  ].sort((left, right) => left.localeCompare(right));
  return `${servers.length} MCP server(s): ${servers.join(", ")}`;
}

async function applySessionConfiguration(
  acpClient: AcpDaemonClient,
  sessionId: string,
  overrides: DaemonCliOverrides,
  profile?: DaemonProfile,
): Promise<{ mode?: string; model?: string }> {
  const effectiveMode = overrides.mode ?? profile?.mode;
  const effectiveModel = overrides.model ?? profile?.model;

  if (effectiveMode) {
    if (typeof acpClient.setSessionMode === "function") {
      await acpClient.setSessionMode({
        sessionId,
        modeId: effectiveMode,
      });
    } else {
      await acpClient.setConfigOption({
        sessionId,
        configId: CONFIG_ID_MODE,
        value: effectiveMode,
      });
    }
  }

  const requests: SetSessionConfigOptionRequest[] = [];
  if (effectiveModel) {
    requests.push({
      sessionId,
      configId: CONFIG_ID_MODEL,
      value: effectiveModel,
    });
  }
  if (overrides.effort) {
    requests.push({
      sessionId,
      configId: CONFIG_ID_EFFORT,
      value: overrides.effort,
    });
  }
  if (overrides.yolo) {
    requests.push({
      sessionId,
      configId: CONFIG_ID_YOLO,
      type: "boolean",
      value: true,
    });
  }

  for (const request of requests) {
    await acpClient.setConfigOption(request);
  }

  return {
    ...(effectiveMode ? { mode: effectiveMode } : {}),
    ...(effectiveModel ? { model: effectiveModel } : {}),
  };
}

function enforceTurnBudget(params: {
  profile?: DaemonProfile;
  ledgerDbPath?: string;
  sessionKey: string;
  actor: string;
  debug: (text: string) => void;
}): void {
  if (!isLedgerEnabled()) {
    return;
  }

  const profileCapUsd = params.profile?.dailyBudgetUsd;
  const globalCapUsd = resolveDailyBudgetUsd();
  if (profileCapUsd === undefined && globalCapUsd === undefined) {
    return;
  }

  const ledger = new ExecutionLedger(params.ledgerDbPath);
  try {
    const breaker = new BudgetCircuitBreaker(ledger);

    if (profileCapUsd !== undefined && params.profile) {
      const check = breaker.checkDailyBudget({
        capUsd: profileCapUsd,
        profileId: params.profile.id,
      });
      if (check.status === "warning") {
        params.debug(
          `budget warning [profile=${params.profile.id}]: ${check.message}`,
        );
      } else if (check.status === "exceeded") {
        ledger.record({
          sessionId: params.sessionKey,
          profileId: params.profile.id,
          actor: params.actor,
          eventType: "budget_halt",
          decision: check.message,
        });
        throw new Error(
          `Profile "${params.profile.id}" halted: ${check.message}`,
        );
      }
    }

    if (globalCapUsd !== undefined) {
      const check = breaker.checkDailyBudget({ capUsd: globalCapUsd });
      if (check.status === "warning") {
        params.debug(`global budget warning: ${check.message}`);
      } else if (check.status === "exceeded") {
        ledger.record({
          sessionId: params.sessionKey,
          ...(params.profile ? { profileId: params.profile.id } : {}),
          actor: params.actor,
          eventType: "budget_halt",
          decision: check.message,
        });
        throw new Error(check.message);
      }
    }
  } finally {
    ledger.close();
  }
}

function formatWebhookPrompt(
  promptTemplate: string | undefined,
  triggerId: string,
  payloadText: string,
): string {
  const template = promptTemplate?.trim();
  if (!template) {
    return `Inbound webhook trigger "${triggerId}" received:\n\n${payloadText}`;
  }
  if (template.includes("${payload}")) {
    return template.replaceAll("${payload}", payloadText);
  }
  return payloadText.trim()
    ? `${template}\n\nPayload:\n${payloadText}`
    : template;
}

type TurnOutcome =
  | { ok: true; acpSessionId: string; replyText: string }
  | { ok: false; skipped?: boolean; error?: string };

/**
 * Builds the default Slack `@river` interactive `[Approve]` / `[Reject]` handler
 * backed by Slice 3's SQLite `ApprovalInbox` and `resumeWorkflowRun()`.
 */
export function createDefaultDaemonApprovalDecider(params: {
  cwd: string;
  workflowsDbPath?: string;
  ledgerDbPath?: string;
  workflowDeps?: Omit<WorkflowExecutorDeps, "store" | "cwd" | "dbPath">;
  debug?: (text: string) => void;
}): SlackApprovalDecisionHandler {
  const wfDbPath = params.workflowsDbPath ?? defaultWorkflowsDbPath(params.cwd);
  return async (input) => {
    if (wfDbPath !== ":memory:" && !existsSync(wfDbPath)) {
      return {
        ok: false,
        found: false,
        error: `Approval item "${input.approvalId}" was not found or was already decided.`,
      };
    }
    const { approval, run } = await decideApprovalAndResume(
      input.approvalId,
      input.decision,
      {
        ...params.workflowDeps,
        cwd: params.cwd,
        dbPath: wfDbPath,
        ...(params.ledgerDbPath ? { ledgerDbPath: params.ledgerDbPath } : {}),
        decidedBy: input.decidedBy,
        decisionNote: input.note,
        actor: input.actor,
      },
    );
    if (!approval) {
      return {
        ok: false,
        found: false,
        error: `Approval item "${input.approvalId}" was not found or was already decided.`,
      };
    }
    if (run) {
      params.debug?.(
        `resumed workflow [${run.workflowId}] after Slack ${input.decision} by ${input.actor} -> status=${run.status}`,
      );
    }
    const verb = input.approved ? "Approved" : "Rejected";
    const runSuffix = run ? ` — workflow "${run.name}" ${run.status}.` : ".";
    return {
      ok: true,
      found: true,
      title: approval.title,
      status: approval.status === "rejected" ? "rejected" : "approved",
      summary: `${verb} by ${input.actor}${runSuffix}`,
      text: `${verb} "${approval.title}" (${input.actor})${runSuffix}`,
    };
  };
}

/**
 * Discovers workflows with `scheduleCron` and wraps them as daemon cron jobs.
 */
export function createWorkflowScheduleCronJobs(params: {
  cwd: string;
  workflowsDbPath?: string;
  ledgerDbPath?: string;
  includeUser?: boolean;
  workflowDeps?: Omit<WorkflowExecutorDeps, "store" | "cwd" | "dbPath">;
  debug?: (text: string) => void;
}): DaemonExtraCronJob[] {
  const wfDbPath = params.workflowsDbPath ?? defaultWorkflowsDbPath(params.cwd);
  const discovered = loadWorkflows({
    cwd: params.cwd,
    includeUser: params.includeUser ?? true,
  });
  const jobs: DaemonExtraCronJob[] = [];
  for (const wf of discovered) {
    const schedule = wf.scheduleCron?.trim();
    if (!schedule) {
      continue;
    }
    jobs.push({
      id: `workflow:${wf.id}`,
      schedule,
      onFire: async ({ cwd: fireCwd }) => {
        const result = await runWorkflow(wf.definition, {
          ...params.workflowDeps,
          cwd: fireCwd,
          workflowId: wf.id,
          dbPath: wfDbPath,
          ...(params.ledgerDbPath ? { ledgerDbPath: params.ledgerDbPath } : {}),
          actor: `cron:workflow:${wf.id}`,
        });
        params.debug?.(
          `scheduled workflow [${wf.id}] completed with status=${result.status} (runId=${result.runId})`,
        );
      },
    });
  }
  return jobs;
}

/**
 * Builds a periodic background hook for Slice 2's declarative MCP harvester.
 */
export function createMcpHarvestPeriodicHook(
  options?: DaemonMcpSyncOptions,
): DaemonPeriodicHook {
  const intervalMs = Math.max(250, options?.intervalMs ?? 15 * 60_000);
  return {
    id: "mcp-sync-harvest",
    intervalMs,
    runImmediately: options?.runImmediately ?? false,
    enabled: options?.enabled ?? true,
    run: async ({ cwd, manager, debug }) => {
      if (!existsSync(syncSourcesJsonPath(cwd))) {
        return;
      }
      const config = loadMcpSyncSources(cwd);
      const enabledSources = config.sources.filter((s) => s.enabled !== false);
      if (enabledSources.length === 0) {
        return;
      }
      const store = new KnowledgeStore(
        options?.knowledgeDb ?? knowledgeDbPath("project", cwd),
      );
      try {
        const summary = await harvestMcpSources({
          cwd,
          sources: config.sources,
          sink: createKnowledgeStoreSink(store),
          statePath: syncStateJsonPath(cwd),
          ...(options?.callTool
            ? { callTool: options.callTool }
            : { mcpManager: manager }),
        });
        debug(
          `mcp sync harvested ${summary.totalItemsSynced} item(s) across ${summary.succeededSources}/${summary.totalSources} source(s)`,
        );
      } finally {
        store.close();
      }
    },
  };
}

export async function main(options: RunDaemonOptions): Promise<void> {
  const dashboard = options.dashboard;
  function debug(text: string): void {
    if (dashboard) {
      dashboard.addDiagnostic(text);
    } else {
      stderr.write(`[daemon] ${text}\n`);
    }
  }

  const profilesDir = options.profilesDir ?? localProfilesPath(options.cwd);
  function currentProfiles(): readonly DaemonProfile[] {
    if (options.profiles) {
      return options.profiles;
    }
    return loadDaemonProfiles(profilesDir, {
      onInvalidProfile: (filePath, err) => {
        const msg = err instanceof Error ? err.message : String(err);
        debug(`skipping invalid profile ${filePath}: ${msg}`);
      },
    });
  }

  const initialProfiles = currentProfiles();
  if (initialProfiles.length > 0) {
    debug(
      `loaded ${initialProfiles.length} daemon profile(s): ${initialProfiles.map((p) => `${p.id}[${p.mode}/${p.isolation}]`).join(", ")}`,
    );
  }

  const channels = [HOOMAN_CHANNEL];
  debug(`starting daemon for channel(s): ${channels.join(", ")}`);
  dashboard?.setChannels(channels);

  const queue = new KeyedTurnQueue();
  const appliedSessionConfig = new Map<
    string,
    { mode?: string; model?: string }
  >();

  async function resolveSessionCwd(profile?: DaemonProfile): Promise<string> {
    const baseCwd = profile?.cwd
      ? resolve(options.cwd, profile.cwd)
      : options.cwd;
    if (profile?.isolation === "worktree") {
      return ensureProfileWorktree(baseCwd, profile.id, { onError: debug });
    }
    return baseCwd;
  }

  async function ensureAcpSession(
    externalKey: string,
    userId: string,
    origin: ChannelOrigin,
    profile?: DaemonProfile,
  ): Promise<string> {
    if (options.registry.hasRuntime(externalKey)) {
      options.registry.markBusy(externalKey);
      const existingSessionId = options.registry.acpSessionIdFor(externalKey)!;
      const desiredMode = options.cliOverrides.mode ?? profile?.mode;
      const desiredModel = options.cliOverrides.model ?? profile?.model;
      const previous = appliedSessionConfig.get(externalKey);
      if (previous?.mode !== desiredMode || previous?.model !== desiredModel) {
        const applied = await applySessionConfiguration(
          options.acpClient,
          existingSessionId,
          options.cliOverrides,
          profile,
        );
        appliedSessionConfig.set(externalKey, applied);
      }
      return existingSessionId;
    }

    const sessionCwd = await resolveSessionCwd(profile);
    const meta: Record<string, unknown> = {
      "hooman/userId": userId,
      "hooman/origin": origin,
      ...(profile ? { "hooman/profileId": profile.id } : {}),
    };

    const persisted = options.registry.persistedAcpSessionId(externalKey);
    let acpSessionId: string;
    if (persisted) {
      try {
        await options.acpClient.resumeSession({
          sessionId: persisted,
          cwd: sessionCwd,
          mcpServers: [options.mcpServer],
          meta,
        });
        acpSessionId = persisted;
      } catch {
        debug(
          `resume failed for ${externalKey} (${persisted}); creating a replacement session`,
        );
        const created = await options.acpClient.newSession({
          cwd: sessionCwd,
          mcpServers: [options.mcpServer],
          meta,
        });
        acpSessionId = created.sessionId;
        await options.registry.persistBinding({
          externalKey,
          acpSessionId,
          cwd: sessionCwd,
          userId,
        });
      }
    } else {
      const created = await options.acpClient.newSession({
        cwd: sessionCwd,
        mcpServers: [options.mcpServer],
        meta,
      });
      acpSessionId = created.sessionId;
      await options.registry.persistBinding({
        externalKey,
        acpSessionId,
        cwd: sessionCwd,
        userId,
      });
    }

    const applied = await applySessionConfiguration(
      options.acpClient,
      acpSessionId,
      options.cliOverrides,
      profile,
    );
    appliedSessionConfig.set(externalKey, applied);

    options.registry.registerActive({
      externalKey,
      acpSessionId,
      cwd: sessionCwd,
      userId,
      origin,
    });
    return acpSessionId;
  }

  async function runTurn(
    message: ChannelMessage,
    profile?: DaemonProfile,
  ): Promise<TurnOutcome> {
    const tag = `${message.meta.subscription.server}:${message.meta.subscription.channel}`;
    const externalKey = resolveExternalKey(message, options.session, profile);
    const userId = resolveUserId(message, externalKey);
    const origin = buildOrigin(message);

    if (options.registry.isShuttingDown) {
      return { ok: false, skipped: true };
    }

    try {
      enforceTurnBudget({
        profile,
        ledgerDbPath: options.ledgerDbPath,
        sessionKey: externalKey,
        actor: userId,
        debug,
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      debug(`budget circuit breaker → ${externalKey}: ${text}`);
      dashboard?.onSessionSetupFailed(externalKey, text);
      return { ok: false, error: text };
    }

    await options.registry.acquireSlot(externalKey);
    if (options.registry.isShuttingDown) {
      options.registry.releaseFailedSlot(externalKey);
      return { ok: false, skipped: true };
    }
    options.registry.updateOrigin(externalKey, origin);

    debug(
      `dequeued → ${tag} session=${externalKey} user=${userId}${profile ? ` profile=${profile.id}` : ""}`,
    );
    if (options.debug) {
      debug(`raw → ${JSON.stringify(message.meta)}`);
    }
    dashboard?.onDequeued(
      externalKey,
      userId,
      origin,
      message.prompt,
      queue.length(externalKey),
    );

    let acpSessionId: string;
    try {
      acpSessionId = await ensureAcpSession(
        externalKey,
        userId,
        origin,
        profile,
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      debug(`session setup failed → ${externalKey}: ${text}`);
      dashboard?.onSessionSetupFailed(externalKey, text);
      // No runtime was ever registered for this attempt, so `markIdle` would
      // find nothing and the acquired slot would leak — release it directly.
      options.registry.releaseFailedSlot(externalKey);
      return { ok: false, error: text };
    }
    dashboard?.onSessionReady(externalKey, acpSessionId);

    const chunks: string[] = [];
    const unsubscribeUpdates =
      typeof options.acpClient.subscribeSessionUpdates === "function"
        ? options.acpClient.subscribeSessionUpdates(
            acpSessionId,
            (notification: SessionNotification) => {
              const update = notification.update;
              if (
                update.sessionUpdate === "agent_message_chunk" &&
                update.content.type === "text"
              ) {
                chunks.push(update.content.text);
              }
            },
          )
        : undefined;

    try {
      debug(
        `invoking agent → ${tag} session=${externalKey} acp=${acpSessionId}`,
      );
      const prompt = await toPromptBlocks(message);
      const response = await options.acpClient.prompt({
        sessionId: acpSessionId,
        prompt,
        meta: {
          "hooman/origin": origin,
          ...(profile ? { "hooman/profileId": profile.id } : {}),
        },
      });
      debug(
        `completed → ${tag} session=${externalKey} acp=${acpSessionId} stopReason=${response.stopReason}`,
      );
      const maybeText = (response as { text?: unknown }).text;
      const fallbackText = typeof maybeText === "string" ? maybeText : "";
      const replyText = chunks.length > 0 ? chunks.join("") : fallbackText;
      return { ok: true, acpSessionId, replyText };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      debug(
        `turn failed → ${tag} session=${externalKey} acp=${acpSessionId}: ${text}`,
      );
      dashboard?.onPromptFailed(externalKey, text);
      return { ok: false, error: text };
    } finally {
      unsubscribeUpdates?.();
      options.registry.markIdle(externalKey, queue.length(externalKey) > 1);
    }
  }

  function enqueueProfileTurn(
    message: ChannelMessage,
    profile?: DaemonProfile,
  ): Promise<TurnOutcome> {
    const key = resolveExternalKey(message, options.session, profile);
    return new Promise<TurnOutcome>((resolveTurn) => {
      queue.push(key, async () => {
        const outcome = await runTurn(message, profile);
        resolveTurn(outcome);
      });
      dashboard?.onEnqueued(key, queue.length(key));
    });
  }

  // 1. Ingress Path 1: MCP channel notifications
  const handle = await options.manager.subscribeToChannels(
    channels,
    (message) => {
      const profiles = currentProfiles();
      let matchedProfile: DaemonProfile | undefined;
      if (profiles.length > 0) {
        const channelId = message.meta.subscription.channel;
        const isDm =
          message.meta.source?.toLowerCase() === "dm" ||
          channelId.startsWith("D");
        const routed = routeProfileForChannel(profiles, channelId, { isDm });
        const gate = evaluateChannelPolicy(routed?.channelPolicy, {
          channelId,
          isDm,
        });
        if (!gate.allowed) {
          debug(`blocked notification → ${channelId}: ${gate.reason}`);
          return;
        }
        matchedProfile = routed ?? undefined;
      }
      debug(
        `received notification → ${message.meta.subscription.server}:${message.meta.subscription.channel}${matchedProfile ? ` (profile=${matchedProfile.id})` : ""}`,
      );
      void enqueueProfileTurn(message, matchedProfile);
    },
  );
  debug(`subscribed → ${formatSubscriptions(handle.subscriptions)}`);

  // 2. Ingress Path 2: Profile crons + pluggable external crons (`extraCronJobs`)
  const cronScheduler = new CronTriggerScheduler();
  cronScheduler.registerProfileTriggers(
    initialProfiles,
    ({ profile, trigger }) => {
      const rawPrompt =
        trigger.prompt ??
        (trigger.workflow ? `/workflow run ${trigger.workflow}` : "");
      if (!rawPrompt) {
        return;
      }
      const promptText = trigger.draftOnly
        ? `[Draft only — do not publish externally without approval]\n${rawPrompt}`
        : rawPrompt;
      const syntheticMsg: ChannelMessage = {
        prompt: promptText,
        attachments: [],
        meta: {
          subscription: { server: "cron", channel: profile.id },
          source: "cron",
          session: `${profile.id}:${trigger.id}`,
        },
      };
      void enqueueProfileTurn(syntheticMsg, profile);
    },
  );

  if (options.enableWorkflowCrons !== false) {
    const workflowCronJobs = createWorkflowScheduleCronJobs({
      cwd: options.cwd,
      ...(options.workflowsDbPath
        ? { workflowsDbPath: options.workflowsDbPath }
        : {}),
      ...(options.ledgerDbPath ? { ledgerDbPath: options.ledgerDbPath } : {}),
      includeUser: options.includeUserWorkflows ?? true,
      ...(options.workflowDeps ? { workflowDeps: options.workflowDeps } : {}),
      debug,
    });
    for (const wfJob of workflowCronJobs) {
      cronScheduler.registerJob({
        id: wfJob.id,
        schedule: wfJob.schedule,
        enabled: true,
        onFire: async (firedAt) => {
          await wfJob.onFire?.({
            id: wfJob.id,
            schedule: wfJob.schedule,
            firedAt,
            cwd: options.cwd,
          });
        },
      });
    }
  }

  for (const extraJob of options.extraCronJobs ?? []) {
    if (extraJob.enabled === false) {
      continue;
    }
    cronScheduler.registerJob({
      id: `extra:${extraJob.id}`,
      schedule: extraJob.schedule,
      enabled: extraJob.enabled ?? true,
      ...(extraJob.maxRunsPerWeek !== undefined
        ? { maxRunsPerWeek: extraJob.maxRunsPerWeek }
        : {}),
      onFire: async (firedAt) => {
        if (extraJob.onFire) {
          await extraJob.onFire({
            id: extraJob.id,
            schedule: extraJob.schedule,
            firedAt,
            cwd: options.cwd,
          });
          return;
        }
        const rawPrompt = extraJob.prompt?.trim();
        if (!rawPrompt) {
          return;
        }
        const profiles = currentProfiles();
        const targetProfile = extraJob.profileId
          ? profiles.find((p) => p.id === extraJob.profileId)
          : profiles[0];
        const promptText = extraJob.draftOnly
          ? `[Draft only — do not publish externally without approval]\n${rawPrompt}`
          : rawPrompt;
        const syntheticMsg: ChannelMessage = {
          prompt: promptText,
          attachments: [],
          meta: {
            subscription: {
              server: "cron",
              channel: targetProfile?.id ?? extraJob.id,
            },
            source: "cron",
            session: `${targetProfile?.id ?? "cron"}:${extraJob.id}`,
          },
        };
        await enqueueProfileTurn(syntheticMsg, targetProfile);
      },
    });
  }

  let cronLoop: CronLoopHandle | null = null;
  if (cronScheduler.registeredJobCount > 0) {
    debug(
      `started cron scheduler (${cronScheduler.registeredJobCount} active job(s))`,
    );
    cronLoop = cronScheduler.start({
      intervalMs: options.cronTickIntervalMs ?? 15_000,
      onError: (jobId, err) => {
        const msg = err instanceof Error ? err.message : String(err);
        debug(`cron job [${jobId}] failed: ${msg}`);
      },
    });
  }

  // 3. Ingress Path 3: Inbound HTTP webhooks (`127.0.0.1` default, HMAC-SHA256 when secret configured)
  const webhookRoutes: WebhookRouteConfig[] = [];
  if (options.webhook?.enabled !== false) {
    for (const profile of initialProfiles) {
      for (const wh of profile.webhookTriggers ?? []) {
        if (wh.enabled === false) {
          continue;
        }
        webhookRoutes.push({
          id: wh.id,
          path: wh.path,
          ...(wh.secret !== undefined ? { secret: wh.secret } : {}),
          ...(wh.secretEnv !== undefined ? { secretEnv: wh.secretEnv } : {}),
          profile,
          profileId: profile.id,
          ...(wh.promptTemplate !== undefined
            ? { promptTemplate: wh.promptTemplate }
            : {}),
        });
      }
    }
  }

  let webhookServer: WebhookTriggerServer | null = null;
  let webhookAddress: { host: string; port: number } | undefined;
  if (webhookRoutes.length > 0) {
    webhookServer = createWebhookServer({
      routes: webhookRoutes,
      host:
        options.webhook?.host ??
        process.env.HOOMAN_WEBHOOK_HOST?.trim() ??
        "127.0.0.1",
      port:
        options.webhook?.port ??
        (process.env.HOOMAN_WEBHOOK_PORT?.trim()
          ? Number.parseInt(process.env.HOOMAN_WEBHOOK_PORT.trim(), 10)
          : 0),
      onEvent: ({ path, route, profile, body, rawBody }) => {
        const targetProfile =
          profile ??
          initialProfiles.find((p) => p.id === route.profileId) ??
          undefined;
        const payloadText =
          typeof body === "string"
            ? body
            : JSON.stringify(body, null, 2) || rawBody;
        const triggerId = route.id ?? path;
        const promptText = formatWebhookPrompt(
          route.promptTemplate,
          triggerId,
          payloadText,
        );
        const channelName = targetProfile?.id ?? triggerId;
        const syntheticMsg: ChannelMessage = {
          prompt: promptText,
          attachments: [],
          meta: {
            subscription: {
              server: "webhook",
              channel: channelName,
            },
            source: "webhook",
            session: `${channelName}:${triggerId}`,
          },
        };
        void enqueueProfileTurn(syntheticMsg, targetProfile);
      },
    });
    webhookAddress = await webhookServer.start();
    debug(
      `webhook trigger receiver listening on http://${webhookAddress.host}:${webhookAddress.port}`,
    );
  }

  // 4. Ingress Path 4: `<100ms`-Acked Slack `@river` Events & Interactivity bridge
  let slackRiverServer: SlackRiverServer | null = null;
  let slackAddress: { host: string; port: number } | undefined;
  const slackSigningSecret =
    options.slack?.signingSecret?.trim() ||
    process.env.HOOMAN_SLACK_SIGNING_SECRET?.trim();
  const slackBotToken =
    options.slack?.botToken?.trim() ||
    process.env.HOOMAN_SLACK_BOT_TOKEN?.trim();

  if (slackSigningSecret && slackBotToken) {
    const slackHost =
      options.slack?.host?.trim() ||
      process.env.HOOMAN_SLACK_HOST?.trim() ||
      "127.0.0.1";
    const envSlackPort = process.env.HOOMAN_SLACK_PORT?.trim();
    const parsedEnvPort = envSlackPort
      ? Number.parseInt(envSlackPort, 10)
      : 4174;
    const slackPort =
      options.slack?.port !== undefined
        ? options.slack.port
        : Number.isInteger(parsedEnvPort) && parsedEnvPort >= 0
          ? parsedEnvPort
          : 4174;

    const effectiveApprovalDecider: SlackApprovalDecisionHandler | undefined =
      options.approvalDecider === undefined
        ? createDefaultDaemonApprovalDecider({
            cwd: options.cwd,
            ...(options.workflowsDbPath
              ? { workflowsDbPath: options.workflowsDbPath }
              : {}),
            ...(options.ledgerDbPath
              ? { ledgerDbPath: options.ledgerDbPath }
              : {}),
            ...(options.workflowDeps
              ? { workflowDeps: options.workflowDeps }
              : {}),
            debug,
          })
        : (options.approvalDecider ?? undefined);

    slackRiverServer = createSlackRiverServer({
      host: slackHost,
      port: slackPort,
      signingSecret: slackSigningSecret,
      botToken: slackBotToken,
      cwd: options.cwd,
      ...(options.slack?.peoplePath
        ? { peoplePath: options.slack.peoplePath }
        : {}),
      profiles: currentProfiles,
      ...(options.slack?.defaultProfileId
        ? { defaultProfileId: options.slack.defaultProfileId }
        : {}),
      knowledgeDb:
        options.slack?.knowledgeDb ?? knowledgeDbPath("project", options.cwd),
      ...(options.slack?.fetchImpl
        ? { fetchImpl: options.slack.fetchImpl }
        : {}),
      onMention: async (input) => {
        const syntheticMsg: ChannelMessage = {
          prompt: input.prompt,
          attachments: [],
          meta: {
            subscription: { server: "slack", channel: input.channelId },
            source: input.isDm ? "dm" : "slack",
            user: input.actor,
            session: input.threadTs
              ? `${input.channelId}:${input.threadTs}`
              : input.channelId,
            ...(input.threadTs ? { thread: input.threadTs } : {}),
          },
        };
        const outcome = await enqueueProfileTurn(syntheticMsg, input.profile);
        if (!outcome.ok) {
          return outcome.error ? `Turn halted: ${outcome.error}` : undefined;
        }
        return outcome.replyText;
      },
      ...(effectiveApprovalDecider
        ? { onApprovalDecision: effectiveApprovalDecider }
        : {}),
      onError: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        debug(`slack river error: ${msg}`);
      },
    });
    slackAddress = await slackRiverServer.start();
    debug(
      `slack river bot listening on http://${slackAddress.host}:${slackAddress.port}`,
    );
  }

  // 5. Pluggable periodic hooks (including Slice 2 MCP harvester background sync)
  const periodicTimers: NodeJS.Timeout[] = [];
  const periodicInFlight = new Set<Promise<void>>();
  let stopping = false;

  const rawEnvSyncInterval = process.env.HOOMAN_DAEMON_SYNC_INTERVAL_MS?.trim();
  const parsedEnvSyncInterval = rawEnvSyncInterval
    ? Number.parseInt(rawEnvSyncInterval, 10)
    : undefined;
  const envSyncIntervalMs =
    parsedEnvSyncInterval !== undefined &&
    Number.isFinite(parsedEnvSyncInterval) &&
    parsedEnvSyncInterval > 0
      ? parsedEnvSyncInterval
      : undefined;

  const effectivePeriodicHooks: DaemonPeriodicHook[] = [
    ...(options.periodicHooks ?? []),
  ];
  if (
    options.mcpSync?.enabled !== false &&
    !effectivePeriodicHooks.some((h) => h.id === "mcp-sync-harvest") &&
    (options.mcpSync !== undefined ||
      envSyncIntervalMs !== undefined ||
      existsSync(syncSourcesJsonPath(options.cwd)))
  ) {
    effectivePeriodicHooks.push(
      createMcpHarvestPeriodicHook({
        ...options.mcpSync,
        intervalMs:
          options.mcpSync?.intervalMs ?? envSyncIntervalMs ?? 15 * 60_000,
      }),
    );
  }

  for (const hook of effectivePeriodicHooks) {
    if (hook.enabled === false) {
      continue;
    }
    const intervalMs = Math.max(250, hook.intervalMs);
    let running = false;
    const executeHook = () => {
      if (stopping || running) {
        return;
      }
      running = true;
      const task = Promise.resolve()
        .then(() =>
          hook.run({
            cwd: options.cwd,
            manager: options.manager,
            debug,
          }),
        )
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          debug(`periodic hook [${hook.id}] failed: ${msg}`);
        })
        .finally(() => {
          running = false;
          periodicInFlight.delete(task);
        });
      periodicInFlight.add(task);
    };

    if (hook.runImmediately) {
      executeHook();
    }
    const timer = setInterval(executeHook, intervalMs);
    timer.unref?.();
    periodicTimers.push(timer);
    debug(`started periodic hook [${hook.id}] (interval=${intervalMs}ms)`);
  }

  let triggerStop!: () => void;
  const stopper = new Promise<void>((resolveStop) => {
    let settled = false;
    triggerStop = () => {
      if (settled) {
        return;
      }
      settled = true;
      resolveStop();
    };
  });

  const onProcessSignal = () => triggerStop();
  process.once("SIGINT", onProcessSignal);
  process.once("SIGTERM", onProcessSignal);
  if (options.signal) {
    if (options.signal.aborted) {
      triggerStop();
    } else {
      options.signal.addEventListener("abort", onProcessSignal, { once: true });
    }
  }

  async function waitForIdle(): Promise<void> {
    if (slackRiverServer) {
      await slackRiverServer.waitForIdle();
    }
    await queue.drain();
    if (periodicInFlight.size > 0) {
      await Promise.allSettled([...periodicInFlight]);
    }
  }

  options.onReady?.({
    profiles: initialProfiles,
    ...(webhookAddress ? { webhookAddress } : {}),
    ...(slackAddress ? { slackAddress } : {}),
    tickCrons: (now?: Date) =>
      cronScheduler.tick(now, (jobId, err) => {
        const msg = err instanceof Error ? err.message : String(err);
        debug(`cron job [${jobId}] failed: ${msg}`);
      }),
    waitForIdle,
    stop: triggerStop,
  });

  try {
    await stopper;
  } finally {
    stopping = true;
    process.off("SIGINT", onProcessSignal);
    process.off("SIGTERM", onProcessSignal);
    options.signal?.removeEventListener("abort", onProcessSignal);
    debug("stopping daemon");
    dashboard?.setDraining(true);
    for (const timer of periodicTimers) {
      clearInterval(timer);
    }
    cronLoop?.stop();
    if (slackRiverServer) {
      await slackRiverServer.close();
    }
    if (webhookServer) {
      await webhookServer.close();
    }
    handle.unsubscribe();
    await queue.drain();
    if (periodicInFlight.size > 0) {
      await Promise.allSettled([...periodicInFlight]);
    }
    await options.registry.shutdown();
  }
}
