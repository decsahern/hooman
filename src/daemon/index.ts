import { stderr } from "node:process";
import type {
  ContentBlock,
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
  ExecutionLedger,
  isLedgerEnabled,
  resolveDailyBudgetUsd,
} from "../core/governance/index.js";
import { KnowledgeStore } from "../core/knowledge/index.js";
import {
  loadOAuthTokens,
  SyncEngine,
  syncStateJsonPath,
  type ScheduledSyncHandle,
} from "../core/sync/index.js";
import { knowledgeDbPath } from "../core/utils/paths.js";
import { HOOMAN_CHANNEL } from "../core/mcp/index.js";
import type {
  ChannelMessage,
  ChannelSubscription,
  Manager as McpManager,
} from "../core/mcp/index.js";
import type { AcpDaemonClient } from "./acp-client.js";
import { attachmentPathsToAcpBlocks } from "./attachments.js";
import type { DaemonDashboardStore } from "./dashboard/store.js";
import type { DaemonMcpProxyServer } from "./mcproxy/index.js";
import {
  evaluateChannelPolicy,
  loadDaemonProfiles,
  routeProfileForChannel,
} from "./profiles/index.js";
import {
  createWebhookServer,
  CronTriggerScheduler,
  type WebhookRouteConfig,
} from "./triggers/index.js";
import { KeyedTurnQueue } from "./queue.js";
import type { DaemonSessionRegistry } from "./session-registry.js";

export type DaemonCliOverrides = {
  mode?: string;
  model?: string;
  effort?: string;
  yolo?: boolean;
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
};

function resolveExternalKey(
  message: ChannelMessage,
  cliSessionFallback?: string,
): string {
  const { server, channel } = message.meta.subscription;
  const raw = message.meta.session?.trim() || cliSessionFallback?.trim();
  return raw ? `${server}:${channel}:${raw}` : `${server}:${channel}`;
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

async function applyCliOverrides(
  acpClient: AcpDaemonClient,
  sessionId: string,
  overrides: DaemonCliOverrides,
): Promise<void> {
  const requests: SetSessionConfigOptionRequest[] = [];
  if (overrides.mode) {
    requests.push({
      sessionId,
      configId: CONFIG_ID_MODE,
      value: overrides.mode,
    });
  }
  if (overrides.model) {
    requests.push({
      sessionId,
      configId: CONFIG_ID_MODEL,
      value: overrides.model,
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

  const channels = [HOOMAN_CHANNEL];
  debug(`starting daemon for channel(s): ${channels.join(", ")}`);
  dashboard?.setChannels(channels);

  const queue = new KeyedTurnQueue();

  async function ensureAcpSession(
    externalKey: string,
    userId: string,
    origin: ChannelOrigin,
  ): Promise<string> {
    if (options.registry.hasRuntime(externalKey)) {
      options.registry.markBusy(externalKey);
      return options.registry.acpSessionIdFor(externalKey)!;
    }

    const meta = { "hooman/userId": userId, "hooman/origin": origin };
    const persisted = options.registry.persistedAcpSessionId(externalKey);
    let acpSessionId: string;
    if (persisted) {
      try {
        await options.acpClient.resumeSession({
          sessionId: persisted,
          cwd: options.cwd,
          mcpServers: [options.mcpServer],
          meta,
        });
        acpSessionId = persisted;
      } catch {
        debug(
          `resume failed for ${externalKey} (${persisted}); creating a replacement session`,
        );
        const created = await options.acpClient.newSession({
          cwd: options.cwd,
          mcpServers: [options.mcpServer],
          meta,
        });
        acpSessionId = created.sessionId;
        await options.registry.persistBinding({
          externalKey,
          acpSessionId,
          cwd: options.cwd,
          userId,
        });
      }
    } else {
      const created = await options.acpClient.newSession({
        cwd: options.cwd,
        mcpServers: [options.mcpServer],
        meta,
      });
      acpSessionId = created.sessionId;
      await options.registry.persistBinding({
        externalKey,
        acpSessionId,
        cwd: options.cwd,
        userId,
      });
    }

    await applyCliOverrides(
      options.acpClient,
      acpSessionId,
      options.cliOverrides,
    );
    options.registry.registerActive({
      externalKey,
      acpSessionId,
      cwd: options.cwd,
      userId,
      origin,
    });
    return acpSessionId;
  }

  async function runTurn(message: ChannelMessage): Promise<void> {
    const tag = `${message.meta.subscription.server}:${message.meta.subscription.channel}`;
    const externalKey = resolveExternalKey(message, options.session);
    const userId = resolveUserId(message, externalKey);
    const origin = buildOrigin(message);

    if (options.registry.isShuttingDown) {
      return;
    }
    await options.registry.acquireSlot(externalKey);
    if (options.registry.isShuttingDown) {
      return;
    }
    options.registry.updateOrigin(externalKey, origin);

    debug(`dequeued → ${tag} session=${externalKey} user=${userId}`);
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
      acpSessionId = await ensureAcpSession(externalKey, userId, origin);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      debug(`session setup failed → ${externalKey}: ${text}`);
      dashboard?.onSessionSetupFailed(externalKey, text);
      // No runtime was ever registered for this attempt, so `markIdle` would
      // find nothing and the acquired slot would leak — release it directly.
      options.registry.releaseFailedSlot(externalKey);
      return;
    }
    dashboard?.onSessionReady(externalKey, acpSessionId);

    try {
      debug(
        `invoking agent → ${tag} session=${externalKey} acp=${acpSessionId}`,
      );
      const prompt = await toPromptBlocks(message);
      const response = await options.acpClient.prompt({
        sessionId: acpSessionId,
        prompt,
        meta: { "hooman/origin": origin },
      });
      debug(
        `completed → ${tag} session=${externalKey} acp=${acpSessionId} stopReason=${response.stopReason}`,
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      debug(
        `turn failed → ${tag} session=${externalKey} acp=${acpSessionId}: ${text}`,
      );
      dashboard?.onPromptFailed(externalKey, text);
    } finally {
      options.registry.markIdle(externalKey, queue.length(externalKey) > 1);
    }
  }

  const handle = await options.manager.subscribeToChannels(
    channels,
    (message) => {
      const profiles = loadDaemonProfiles(
        options.cwd ? `${options.cwd}/.hooman/profiles` : undefined,
      );
      if (profiles.length > 0) {
        const channelId = message.meta.subscription.channel;
        const profile = routeProfileForChannel(profiles, channelId);
        const isDm =
          message.meta.source?.toLowerCase() === "dm" ||
          channelId.startsWith("D");
        const gate = evaluateChannelPolicy(profile?.channelPolicy, {
          channelId,
          isDm,
        });
        if (!gate.allowed) {
          debug(`blocked notification → ${channelId}: ${gate.reason}`);
          return;
        }
      }
      debug(
        `received notification → ${message.meta.subscription.server}:${message.meta.subscription.channel}`,
      );
      const key = resolveExternalKey(message, options.session);
      queue.push(key, () => runTurn(message));
      dashboard?.onEnqueued(key, queue.length(key));
    },
  );
  debug(`subscribed → ${formatSubscriptions(handle.subscriptions)}`);

  // Live Cron & Webhook Trigger Bus from `.hooman/profiles/*.json`
  const profiles = loadDaemonProfiles(
    options.cwd ? `${options.cwd}/.hooman/profiles` : undefined,
  );
  const cronScheduler = new CronTriggerScheduler();
  let cronTimer: NodeJS.Timeout | null = null;
  let harnessMetricsTimer: NodeJS.Timeout | null = null;
  const activeCronTriggers = profiles.flatMap((profile) =>
    (profile.triggers?.cron ?? [])
      .filter((t) => t.enabled)
      .map((trigger) => ({ profile, trigger })),
  );

  const profileBudgetSum = profiles.reduce(
    (sum, profile) => sum + (profile.dailyBudgetUsd ?? 0),
    0,
  );
  const effectiveDailyBudgetUsd =
    resolveDailyBudgetUsd() ??
    (profileBudgetSum > 0 ? profileBudgetSum : undefined);

  function refreshHarnessMetrics(): void {
    if (!dashboard) {
      return;
    }
    let todaySpendUsd = 0;
    let policyDenials = 0;
    let hookBlocks = 0;
    if (isLedgerEnabled()) {
      let ledger: ExecutionLedger | null = null;
      try {
        ledger = new ExecutionLedger();
        todaySpendUsd = ledger.spendForDay({}).costUsd;
        const todayStartIso = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
        policyDenials = ledger.query({
          sinceIso: todayStartIso,
          eventType: "policy_deny",
          limit: 1000,
        }).length;
        hookBlocks = ledger.query({
          sinceIso: todayStartIso,
          eventType: "hook_block",
          limit: 1000,
        }).length;
      } catch {
        // Harness telemetry is best-effort and must never interrupt daemon loops.
      } finally {
        try {
          ledger?.close();
        } catch {
          // ignore
        }
      }
    }
    dashboard.setHarnessMetrics({
      todaySpendUsd,
      dailyBudgetUsd: effectiveDailyBudgetUsd,
      policyDenials,
      hookBlocks,
      activeProfiles: profiles.map((profile) => profile.id),
      scheduledCrons: activeCronTriggers.length,
    });
  }

  if (dashboard) {
    refreshHarnessMetrics();
    harnessMetricsTimer = setInterval(refreshHarnessMetrics, 5_000);
    harnessMetricsTimer.unref?.();
  }
  if (activeCronTriggers.length > 0) {
    debug(`started cron trigger loop (${activeCronTriggers.length} enabled)`);
    cronTimer = setInterval(() => {
      const now = new Date();
      for (const { profile, trigger } of activeCronTriggers) {
        if (!cronScheduler.shouldRun(trigger, now)) {
          continue;
        }
        const rawPrompt =
          trigger.prompt ??
          (trigger.workflow ? `/workflow run ${trigger.workflow}` : "");
        if (!rawPrompt) {
          continue;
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
        const key = resolveExternalKey(syntheticMsg, options.session);
        queue.push(key, () => runTurn(syntheticMsg));
        dashboard?.onEnqueued(key, queue.length(key));
      }
    }, 60_000);
    cronTimer.unref?.();
  }

  const webhookRoutes: Array<
    WebhookRouteConfig & { profileId: string; promptTemplate: string }
  > = [];
  for (const profile of profiles) {
    for (const wh of profile.triggers?.webhooks ?? []) {
      const secret = process.env[wh.secretEnv]?.trim();
      if (secret) {
        webhookRoutes.push({
          path: wh.path,
          secret,
          profileId: profile.id,
          promptTemplate: wh.promptTemplate,
        });
      }
    }
  }
  const webhookServer =
    webhookRoutes.length > 0
      ? createWebhookServer({
          routes: webhookRoutes.map(({ path, secret }) => ({ path, secret })),
          onEvent: ({ path, body, rawBody }) => {
            const matched = webhookRoutes.find((r) => r.path === path);
            if (!matched) {
              return;
            }
            const payloadText =
              typeof body === "string"
                ? body
                : JSON.stringify(body, null, 2) || rawBody;
            const syntheticMsg: ChannelMessage = {
              prompt: matched.promptTemplate.replaceAll(
                "${payload}",
                payloadText,
              ),
              attachments: [],
              meta: {
                subscription: {
                  server: "webhook",
                  channel: matched.profileId,
                },
                source: "webhook",
                session: `${matched.profileId}:${path}`,
              },
            };
            const key = resolveExternalKey(syntheticMsg, options.session);
            queue.push(key, () => runTurn(syntheticMsg));
            dashboard?.onEnqueued(key, queue.length(key));
          },
        })
      : null;
  if (webhookServer) {
    const bound = await webhookServer.start();
    debug(
      `webhook trigger receiver listening on http://${bound.host}:${bound.port}`,
    );
  }

  // Optional scheduled background sync when OAuth connections exist or HOOMAN_SYNC_INTERVAL_MS is set
  let scheduledSync: ScheduledSyncHandle | null = null;
  let syncKnowledgeStore: KnowledgeStore | null = null;
  const rawSyncInterval = process.env.HOOMAN_SYNC_INTERVAL_MS?.trim();
  const syncExplicitlyDisabled =
    rawSyncInterval === "0" ||
    rawSyncInterval?.toLowerCase() === "false" ||
    rawSyncInterval?.toLowerCase() === "off";
  if (!syncExplicitlyDisabled) {
    const parsedInterval = rawSyncInterval
      ? Number.parseInt(rawSyncInterval, 10)
      : NaN;
    const hasExplicitInterval =
      Number.isFinite(parsedInterval) && parsedInterval > 0;
    const hasOAuthConnections =
      Object.keys(loadOAuthTokens()).length > 0 ||
      Boolean(
        process.env.NANGO_SECRET_KEY?.trim() &&
        process.env.NANGO_PROVIDER_CONFIG_KEY?.trim() &&
        process.env.NANGO_CONNECTION_ID?.trim(),
      );
    if (hasExplicitInterval || hasOAuthConnections) {
      const intervalMs = hasExplicitInterval ? parsedInterval : 15 * 60 * 1000;
      try {
        syncKnowledgeStore = new KnowledgeStore(
          knowledgeDbPath("project", options.cwd),
        );
        const syncEngine = new SyncEngine({
          store: syncKnowledgeStore,
          statePath: syncStateJsonPath(options.cwd),
        });
        scheduledSync = syncEngine.startScheduledSync({
          intervalMs,
          runImmediately: false,
          onResult: (results) => {
            if (results.length === 0) {
              return;
            }
            const totalItems = results.reduce(
              (sum, r) => sum + r.itemsSynced,
              0,
            );
            const failed = results.filter((r) => !r.ok).length;
            debug(
              `background sync cycle completed: ${totalItems} item(s) across ${results.length} adapter(s)${failed > 0 ? `, ${failed} error(s)` : ""}`,
            );
          },
          onError: (err) => {
            const msg = err instanceof Error ? err.message : String(err);
            debug(`background sync cycle error: ${msg}`);
          },
        });
        debug(`started background sync loop (interval=${intervalMs}ms)`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        debug(`failed to start background sync loop: ${msg}`);
        try {
          syncKnowledgeStore?.close();
        } catch {
          // ignore
        }
        syncKnowledgeStore = null;
      }
    }
  }

  const stopper = new Promise<void>((resolve) => {
    const shutdown = () => resolve();
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

  try {
    await stopper;
  } finally {
    debug("stopping daemon");
    dashboard?.setDraining(true);
    if (cronTimer) {
      clearInterval(cronTimer);
    }
    if (harnessMetricsTimer) {
      clearInterval(harnessMetricsTimer);
    }
    if (scheduledSync) {
      scheduledSync.stop();
    }
    if (syncKnowledgeStore) {
      try {
        syncKnowledgeStore.close();
      } catch {
        // ignore
      }
    }
    if (webhookServer) {
      await webhookServer.close();
    }
    handle.unsubscribe();
    await queue.drain();
    await options.registry.shutdown();
  }
}
