import type { Command } from "commander";
import { KnowledgeStore } from "../core/knowledge/index.js";
import {
  createMcpManager,
  type Manager as McpManager,
} from "../core/mcp/index.js";
import { createRuntimeMcpConfig } from "../core/runtime-config.js";
import {
  createKnowledgeStoreSink,
  harvestMcpSources,
  loadMcpSyncSources,
  loadSyncState,
  mcpSourceWatermarkKey,
  redactSecretsInText,
  syncSourcesJsonPath,
  syncStateJsonPath,
  type McpHarvestSummary,
  type McpServerToolManager,
  type McpToolCaller,
  type SyncKnowledgeSink,
} from "../core/sync/index.js";
import { knowledgeDbPath } from "../core/utils/paths.js";
import type { CliCommandHost } from "./harness-commands.js";

export type SyncCommandMcpHandle = McpServerToolManager & {
  disconnect?: () => Promise<void>;
};

export type SyncCommandDependencies = {
  cwd?: () => string;
  dbPath?: (cwd: string) => string;
  callTool?: McpToolCaller;
  createManager?: (cwd: string) => SyncCommandMcpHandle;
};

function createDefaultMcpHandle(cwd: string): McpManager {
  return createMcpManager(createRuntimeMcpConfig(cwd));
}

/**
 * Modular registrar for Slice 2 declarative MCP sync commands
 * (`hooman sync harvest` and `hooman sync status`).
 */
export function registerSyncCommands(
  program: Command,
  host: CliCommandHost,
  deps?: SyncCommandDependencies,
): void {
  const { finalizeExit } = host;
  const resolveCwd = () => deps?.cwd?.() ?? process.cwd();

  const syncCmd = program
    .command("sync")
    .description(
      "Inspect declarative MCP sync status and harvest knowledge records.",
    );

  syncCmd
    .command("harvest")
    .description(
      "Harvest knowledge records from MCP tools declared in .hooman/sync-sources.json.",
    )
    .option("--source <id>", "Harvest only a specific MCP sync source id.")
    .option(
      "--dry-run",
      "Preview harvested items without writing to KnowledgeStore or sync-state.json.",
      false,
    )
    .option(
      "--reset-cursor",
      "Ignore saved cursor watermark and run a full harvest.",
      false,
    )
    .option("--json", "Output raw JSON.", false)
    .action(
      async (options: {
        source?: string;
        dryRun?: boolean;
        resetCursor?: boolean;
        json?: boolean;
      }) => {
        const cwd = resolveCwd();
        const dryRun = Boolean(options.dryRun);
        const resetCursor = Boolean(options.resetCursor);
        const jsonOutput = Boolean(options.json);
        const sourceId = options.source?.trim() || undefined;

        let config;
        try {
          config = loadMcpSyncSources(cwd);
        } catch (err) {
          const msg = redactSecretsInText(
            err instanceof Error ? err.message : String(err),
          );
          if (jsonOutput) {
            console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
          } else {
            console.error(`Failed to load MCP sync sources: ${msg}`);
          }
          finalizeExit(1);
          return;
        }

        const matchingSources = config.sources.filter((src) => {
          if (src.enabled === false) {
            return false;
          }
          if (sourceId && src.id !== sourceId) {
            return false;
          }
          return true;
        });

        if (matchingSources.length === 0) {
          const emptySummary: McpHarvestSummary = {
            results: [],
            totalSources: 0,
            succeededSources: 0,
            failedSources: 0,
            totalItemsSynced: 0,
            totalLinksCreated: 0,
            dryRun,
            harvestedAt: new Date().toISOString(),
          };
          if (jsonOutput) {
            console.log(JSON.stringify(emptySummary, null, 2));
          } else if (sourceId) {
            console.log(
              `No enabled MCP sync source matching "${sourceId}" found in .hooman/sync-sources.json.`,
            );
          } else {
            console.log(
              "No enabled MCP sync sources found in .hooman/sync-sources.json.",
            );
          }
          finalizeExit(0);
          return;
        }

        let store: KnowledgeStore | undefined;
        let manager: SyncCommandMcpHandle | undefined;

        try {
          const sink: SyncKnowledgeSink = dryRun
            ? { upsertRecord: () => undefined }
            : (() => {
                store = new KnowledgeStore(
                  deps?.dbPath?.(cwd) ?? knowledgeDbPath("project", cwd),
                );
                return createKnowledgeStoreSink(store);
              })();

          if (!deps?.callTool) {
            manager = deps?.createManager?.(cwd) ?? createDefaultMcpHandle(cwd);
          }

          const summary = await harvestMcpSources({
            cwd,
            sources: config.sources,
            sink,
            statePath: syncStateJsonPath(cwd),
            ...(sourceId ? { sourceIds: [sourceId] } : {}),
            dryRun,
            resetCursor,
            ...(deps?.callTool
              ? { callTool: deps.callTool }
              : { mcpManager: manager! }),
          });

          if (jsonOutput) {
            console.log(JSON.stringify(summary, null, 2));
          } else {
            for (const r of summary.results) {
              const prefix = summary.dryRun ? "[dry-run] " : "";
              const linksPart =
                r.linksCreated > 0 ? `\tlinks=${r.linksCreated}` : "";
              const cursorPart = r.cursor ? `\tcursor=${r.cursor}` : "";
              const errPart = r.error ? `\t${r.error}` : "";
              console.log(
                `${prefix}${r.ok ? "ok" : "FAIL"}\t${r.sourceId}\t${r.serverName}:${r.toolName}\titems=${r.itemsSynced}${linksPart}${cursorPart}${errPart}`,
              );
            }
          }
          finalizeExit(summary.failedSources === 0 ? 0 : 1);
        } catch (err) {
          const msg = redactSecretsInText(
            err instanceof Error ? err.message : String(err),
          );
          if (jsonOutput) {
            console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
          } else {
            console.error(`MCP sync harvest failed: ${msg}`);
          }
          finalizeExit(1);
        } finally {
          store?.close();
          if (manager?.disconnect) {
            await manager.disconnect().catch(() => undefined);
          }
        }
      },
    );

  syncCmd
    .command("status")
    .description(
      "Show configured MCP sync sources and incremental sync watermarks.",
    )
    .option("--json", "Output raw JSON.", false)
    .action((options: { json?: boolean }) => {
      const cwd = resolveCwd();
      const jsonOutput = Boolean(options.json);
      const sourcesPath = syncSourcesJsonPath(cwd);
      const statePath = syncStateJsonPath(cwd);

      try {
        const config = loadMcpSyncSources(cwd);
        const state = loadSyncState(statePath, cwd);

        const sources = config.sources.map((src) => {
          const watermarkKey = mcpSourceWatermarkKey(src.id);
          const watermark = state.connectors[watermarkKey] ?? null;
          return {
            id: src.id,
            serverName: src.serverName,
            toolName: src.toolName,
            enabled: src.enabled !== false,
            entityType: src.entityType ?? "note",
            visibility: src.visibility ?? "org",
            ...(src.allowedRoles ? { allowedRoles: src.allowedRoles } : {}),
            ...(src.allowedActors ? { allowedActors: src.allowedActors } : {}),
            watermarkKey,
            watermark,
          };
        });

        if (jsonOutput) {
          console.log(
            JSON.stringify(
              {
                sourcesPath,
                statePath,
                sources,
                state,
              },
              null,
              2,
            ),
          );
          finalizeExit(0);
          return;
        }

        if (
          sources.length === 0 &&
          Object.keys(state.connectors).length === 0
        ) {
          console.log(
            "No MCP sync sources configured in .hooman/sync-sources.json.",
          );
          finalizeExit(0);
          return;
        }

        for (const src of sources) {
          const wm = src.watermark;
          const enabledLabel = src.enabled ? "enabled" : "disabled";
          const summary = wm?.lastError
            ? `error: ${wm.lastError}`
            : wm?.lastSyncedAt
              ? `last=${wm.lastSyncedAt} items=${wm.itemsSynced}${wm.cursor ? ` cursor=${wm.cursor}` : ""}`
              : "never synced";
          console.log(
            `${src.id}\t${src.serverName}:${src.toolName}\t${enabledLabel}\tvisibility=${src.visibility}\t${summary}`,
          );
        }
        finalizeExit(0);
      } catch (err) {
        const msg = redactSecretsInText(
          err instanceof Error ? err.message : String(err),
        );
        if (jsonOutput) {
          console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
        } else {
          console.error(`Failed to inspect MCP sync status: ${msg}`);
        }
        finalizeExit(1);
      }
    });
}
