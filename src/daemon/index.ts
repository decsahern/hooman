import { existsSync } from "node:fs";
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
import {
  JobRunner,
  JobStore,
  jobsDbPath,
  type JobLoopHandle,
} from "../core/jobs/index.js";
import { KnowledgeStore } from "../core/knowledge/index.js";
import {
  autoSyncInstalledPacks,
  checkPackFreshness,
} from "../core/packs/index.js";
import {
  harvestMcpSources,
  loadOAuthTokens,
  SyncEngine,
  syncSourcesJsonPath,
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
import {
  createSlackRiverServer,
  type SlackRiverServer,
} from "./channels/index.js";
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

  // Background durable multi-day JobRunner loop (default 30s, configurable via HOOMAN_JOB_TICK_MS)
  let daemonJobStore: JobStore | null = null;
  let daemonJobRunner: JobRunner | null = null;
  let daemonJobLoop: JobLoopHandle | null = null;
  const rawJobTick = process.env.HOOMAN_JOB_TICK_MS?.trim();
  const jobsExplicitlyDisabled =
    rawJobTick === "0" ||
    rawJobTick?.toLowerCase() === "false" ||
    rawJobTick?.toLowerCase() === "off";
  if (!jobsExplicitlyDisabled) {
    const parsedJobTick = rawJobTick ? Number.parseInt(rawJobTick, 10) : NaN;
    const jobTickIntervalMs =
      Number.isFinite(parsedJobTick) && parsedJobTick > 0
        ? parsedJobTick
        : 30_000;
    try {
      daemonJobStore = new JobStore(jobsDbPath(options.cwd));
      daemonJobRunner = new JobRunner({
        store: daemonJobStore,
        onProgress: ({ job, event }) => {
          debug(`job[${job.id.slice(0, 8)}] ${event.type}: ${event.message}`);
        },
      });
      daemonJobLoop = daemonJobRunner.startLoop({
        intervalMs: jobTickIntervalMs,
        onError: (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          debug(`job runner tick error: ${msg}`);
        },
      });
      debug(`started autonomous job loop (interval=${jobTickIntervalMs}ms)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      debug(`failed to start autonomous job loop: ${msg}`);
      try {
        daemonJobStore?.close();
      } catch {
        // ignore
      }
      daemonJobStore = null;
      daemonJobRunner = null;
    }
  }

  // Native Slack River bot server when signing secret + bot token are configured
  let slackRiverServer: SlackRiverServer | null = null;
  const slackSigningSecret = process.env.HOOMAN_SLACK_SIGNING_SECRET?.trim();
  const slackBotToken = process.env.HOOMAN_SLACK_BOT_TOKEN?.trim();
  if (slackSigningSecret && slackBotToken) {
    const slackHost = process.env.HOOMAN_SLACK_HOST?.trim() || "127.0.0.1";
    const parsedSlackPort = Number.parseInt(
      process.env.HOOMAN_SLACK_PORT?.trim() || "4174",
      10,
    );
    const slackPort =
      Number.isInteger(parsedSlackPort) && parsedSlackPort >= 0
        ? parsedSlackPort
        : 4174;
    slackRiverServer = createSlackRiverServer({
      host: slackHost,
      port: slackPort,
      signingSecret: slackSigningSecret,
      botToken: slackBotToken,
      cwd: options.cwd,
      profiles,
      knowledgeDb: knowledgeDbPath("project", options.cwd),
      ...(daemonJobStore ? { jobStore: daemonJobStore } : {}),
      ...(daemonJobRunner ? { jobRunner: daemonJobRunner } : {}),
    });
    const bound = await slackRiverServer.start();
    debug(`slack river bot listening on http://${bound.host}:${bound.port}`);
  }

  // Non-blocking pack freshness check (and optional auto-update when HOOMAN_PACK_AUTO_UPDATE=1)
  const autoUpdatePacks =
    process.env.HOOMAN_PACK_AUTO_UPDATE?.trim() === "1" ||
    process.env.HOOMAN_PACK_AUTO_UPDATE?.trim().toLowerCase() === "true";
  const packFreshnessTimer = setTimeout(() => {
    try {
      if (autoUpdatePacks) {
        const res = autoSyncInstalledPacks({ cwd: options.cwd, apply: true });
        if (res.checked.length > 0) {
          debug(
            `pack auto-sync checked ${res.checked.length} pack(s): ${res.updated.length} updated, ${res.failed.length} failed`,
          );
        }
      } else {
        const items = checkPackFreshness({ cwd: options.cwd });
        const stale = items.filter(
          (item) => item.status === "update_available",
        );
        if (stale.length > 0) {
          debug(
            `pack freshness check: ${stale.length} of ${items.length} installed pack(s) have updates available (${stale.map((item) => item.id).join(", ")})`,
          );
        } else if (items.length > 0) {
          debug(
            `pack freshness check: ${items.length} installed pack(s) up to date`,
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      debug(`pack freshness check skipped: ${msg}`);
    }
  }, 0);
  packFreshnessTimer.unref?.();

  // Optional scheduled background sync when OAuth connections or .hooman/sync-sources.json exist or HOOMAN_SYNC_INTERVAL_MS is set
  let scheduledSync: ScheduledSyncHandle | null = null;
  let syncKnowledgeStore: KnowledgeStore | null = null;
  let syncStopped = false;
  let mcpHarvestInFlight = false;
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
    const hasMcpSyncSources = existsSync(syncSourcesJsonPath(options.cwd));
    if (hasExplicitInterval || hasOAuthConnections || hasMcpSyncSources) {
      const intervalMs = hasExplicitInterval ? parsedInterval : 15 * 60 * 1000;
      const runMcpHarvestCycle = () => {
        if (
          syncStopped ||
          !syncKnowledgeStore ||
          mcpHarvestInFlight ||
          !existsSync(syncSourcesJsonPath(options.cwd))
        ) {
          return;
        }
        mcpHarvestInFlight = true;
        void harvestMcpSources({
          cwd: options.cwd,
          sink: syncKnowledgeStore,
          statePath: syncStateJsonPath(options.cwd),
          callTool: (serverName, toolName, args) =>
            options.manager.callServerTool(serverName, {
              name: toolName,
              arguments: args,
            }),
        })
          .then((summary) => {
            if (summary.totalSources > 0) {
              debug(
                `mcp harvest cycle completed: ${summary.totalItemsSynced} item(s) across ${summary.totalSources} source(s)${summary.failedSources > 0 ? `, ${summary.failedSources} error(s)` : ""}`,
              );
            }
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            debug(`mcp harvest cycle error: ${msg}`);
          })
          .finally(() => {
            mcpHarvestInFlight = false;
          });
      };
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
            if (results.length > 0) {
              const totalItems = results.reduce(
                (sum, r) => sum + r.itemsSynced,
                0,
              );
              const failed = results.filter((r) => !r.ok).length;
              debug(
                `background sync cycle completed: ${totalItems} item(s) across ${results.length} adapter(s)${failed > 0 ? `, ${failed} error(s)` : ""}`,
              );
            }
            runMcpHarvestCycle();
          },
          onError: (err) => {
            const msg = err instanceof Error ? err.message : String(err);
            debug(`background sync cycle error: ${msg}`);
            runMcpHarvestCycle();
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
    clearTimeout(packFreshnessTimer);
    if (cronTimer) {
      clearInterval(cronTimer);
    }
    if (harnessMetricsTimer) {
      clearInterval(harnessMetricsTimer);
    }
    syncStopped = true;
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
    if (slackRiverServer) {
      await slackRiverServer.close();
    }
    if (daemonJobLoop) {
      daemonJobLoop.stop();
    }
    if (daemonJobStore) {
      try {
        daemonJobStore.close();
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
