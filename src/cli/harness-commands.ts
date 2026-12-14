import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "commander";
import {
  installGitHooks,
  scanStagedDiffForSecrets,
  trustProjectHooks,
} from "../core/hooks/index.js";
import type { KnowledgeViewerContext } from "../core/knowledge/schema.js";
import {
  autoSyncInstalledPacks,
  checkPackFreshness,
  installPack,
  listInstalledPacks,
  verifyInstalledPacks,
} from "../core/packs/index.js";
import {
  evaluatePolicy,
  loadEffectivePolicy,
  PolicyFileSchema,
} from "../core/policy/index.js";
import {
  localHooksJsonPath,
  localPolicyJsonPath,
} from "../core/utils/paths.js";
import { registerControlPlaneCommands } from "./control-plane-commands.js";
import { registerSyncCommands } from "./sync-commands.js";
import { registerWorkflowCommands } from "./workflow-commands.js";

export type CliCommandHost = {
  finalizeExit: (code: number) => void;
  redirectLogs: () => void;
};

function buildCliViewerContext(options: {
  actor?: string;
  role?: string;
  admin?: boolean;
}): KnowledgeViewerContext | undefined {
  const actor = options.actor?.trim() || undefined;
  const role = options.role?.trim() || undefined;
  const isAdmin = Boolean(options.admin);
  if (!actor && !role && !isAdmin) {
    return undefined;
  }
  return {
    ...(actor ? { actor } : {}),
    ...(role ? { role } : {}),
    ...(isAdmin ? { isAdmin: true } : {}),
  };
}

/**
 * Modular registrar for Slice 1 harness CLI commands (`knowledge`, `pack`,
 * `hooks`, `policy`), keeping `src/cli.ts` conflict-free against upstream merges.
 */
export function registerHarnessCommands(
  program: Command,
  host: CliCommandHost,
): void {
  const { finalizeExit, redirectLogs } = host;

  // --- hooman knowledge ---
  const knowledge = program
    .command("knowledge")
    .description("Manage Hooman's local hybrid knowledge & decision store.");

  knowledge
    .command("search")
    .description("Search local grounded knowledge records and decisions.")
    .argument("<query>", "Search query.")
    .option("--limit <count>", "Maximum hits to return.")
    .option("--actor <actor>", "Viewer actor identity for ACL evaluation.")
    .option("--role <role>", "Viewer RBAC role for ACL evaluation.")
    .option("--admin", "Evaluate search with admin ACL privileges.", false)
    .action(
      async (
        query: string,
        options: {
          limit?: string;
          actor?: string;
          role?: string;
          admin?: boolean;
        },
      ) => {
        const { KnowledgeStore, resolveTrustedViewerContext } =
          await import("../core/knowledge/index.js");
        const cliViewer = buildCliViewerContext(options);
        const viewer = resolveTrustedViewerContext({ viewer: cliViewer });
        const limit = options.limit
          ? Number.parseInt(options.limit, 10)
          : undefined;
        const store = new KnowledgeStore();
        try {
          const res = store.search(query, {
            ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
            ...(viewer ? { viewer } : {}),
          });
          console.log(JSON.stringify(res, null, 2));
          finalizeExit(0);
        } finally {
          store.close();
        }
      },
    );

  knowledge
    .command("sync")
    .description("Export or import Markdown knowledge vault files.")
    .argument("<direction>", "export or import")
    .argument("<dir>", "Target vault directory.")
    .option("--actor <actor>", "Viewer actor identity for ACL-filtered export.")
    .option("--role <role>", "Viewer RBAC role for ACL-filtered export.")
    .option("--admin", "Evaluate export with admin ACL privileges.", false)
    .action(
      async (
        direction: string,
        dir: string,
        options: { actor?: string; role?: string; admin?: boolean },
      ) => {
        const { KnowledgeStore, resolveTrustedViewerContext } =
          await import("../core/knowledge/index.js");
        const cliViewer = buildCliViewerContext(options);
        const viewer = resolveTrustedViewerContext({ viewer: cliViewer });
        const store = new KnowledgeStore();
        try {
          if (direction === "export") {
            const count = store.exportMarkdownVault(
              dir,
              viewer ? { viewer } : undefined,
            );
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
      },
    );

  knowledge
    .command("mcp")
    .description("Run Hooman's knowledge brain as a stdio MCP server.")
    .option("--db <path>", "Override SQLite database path.")
    .option("--actor <actor>", "Trusted viewer actor identity.")
    .option("--role <role>", "Trusted viewer RBAC role.")
    .option("--admin", "Grant trusted admin viewer access.", false)
    .action(
      async (options: {
        db?: string;
        actor?: string;
        role?: string;
        admin?: boolean;
      }) => {
        redirectLogs();
        const { startKnowledgeMcpServer } =
          await import("../core/knowledge/index.js");
        const viewer = buildCliViewerContext(options);
        await startKnowledgeMcpServer({
          ...(options.db?.trim() ? { dbPath: options.db.trim() } : {}),
          ...(viewer ? { viewer } : {}),
        });
      },
    );

  // --- hooman pack ---
  const packCmd = program
    .command("pack")
    .description("Install, list, and verify versioned organization packs.");

  packCmd
    .command("install")
    .description("Install a pack from a local directory or git URL.")
    .argument("<source>", "Local path or git URL.")
    .option(
      "--overwrite",
      "Overwrite pre-existing .hooman/policy.json or .hooman/hooks.json.",
      false,
    )
    .option(
      "--merge",
      "Merge pack policy/hooks rules additively into existing .hooman files.",
      false,
    )
    .action(
      (source: string, options: { overwrite: boolean; merge: boolean }) => {
        const entry = installPack(source, process.cwd(), {
          overwrite: Boolean(options.overwrite),
          merge: Boolean(options.merge),
        });
        console.log(
          `Installed pack "${entry.name}@${entry.version}" (${entry.installedFiles.length} files, sha256=${entry.digest.slice(0, 12)}).`,
        );
        finalizeExit(0);
      },
    );

  packCmd
    .command("list")
    .description("List installed packs in the current workspace.")
    .option("--json", "Output raw JSON.", false)
    .action((options: { json: boolean }) => {
      const entries = listInstalledPacks(process.cwd());
      if (options.json) {
        console.log(JSON.stringify({ packs: entries }, null, 2));
      } else if (entries.length === 0) {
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
    .option("--json", "Output raw JSON.", false)
    .action((options: { json: boolean }) => {
      const results = verifyInstalledPacks(process.cwd());
      const allOk = results.every((r) => r.ok);
      if (options.json) {
        console.log(JSON.stringify({ ok: allOk, results }, null, 2));
      } else if (results.length === 0) {
        console.log("No packs installed.");
      } else {
        for (const r of results) {
          console.log(
            `${r.ok ? "ok" : "FAIL"}\t${r.name}${r.reason ? `\t${r.reason}` : ""}`,
          );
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
    .option(
      "--overwrite",
      "Allow overwriting locally modified policy/hooks when --apply is set.",
      false,
    )
    .option(
      "--merge",
      "Additively merge policy/hooks when --apply encounters local changes.",
      false,
    )
    .option("--json", "Output raw JSON.", false)
    .action(
      (options: {
        apply: boolean;
        overwrite: boolean;
        merge: boolean;
        json: boolean;
      }) => {
        const cwd = process.cwd();
        if (options.apply) {
          const result = autoSyncInstalledPacks({
            cwd,
            apply: true,
            overwrite: Boolean(options.overwrite),
            merge: Boolean(options.merge),
          });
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
      },
    );

  // --- hooman hooks ---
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

  // --- hooman policy ---
  const policyCmd = program
    .command("policy")
    .description("Inspect, validate, and test merged tool security policies.");

  policyCmd
    .command("inspect")
    .description(
      "Show the merged effective policy (managed + project .hooman/policy.json + user ~/.hooman/policy.json).",
    )
    .action(() => {
      const effective = loadEffectivePolicy({ cwd: process.cwd() });
      console.log(JSON.stringify(effective, null, 2));
      finalizeExit(0);
    });

  policyCmd
    .command("validate")
    .description("Validate a policy.json file against Hooman's policy schema.")
    .argument(
      "[file]",
      "Optional path to policy JSON file (defaults to .hooman/policy.json).",
    )
    .action((file?: string) => {
      const target = file?.trim()
        ? resolve(process.cwd(), file.trim())
        : localPolicyJsonPath(process.cwd());
      if (!existsSync(target)) {
        console.error(`Policy file not found: ${target}`);
        finalizeExit(1);
        return;
      }
      try {
        const parsed = PolicyFileSchema.parse(
          JSON.parse(readFileSync(target, "utf8")),
        );
        console.log(
          `Valid policy file: ${target} (deny=${parsed.deny?.length ?? 0}, requireApproval=${parsed.requireApproval?.length ?? 0}, secretScan=${parsed.secretScan?.enabled === true ? "on" : "off"}).`,
        );
        finalizeExit(0);
      } catch (err) {
        console.error(
          `Invalid policy file ${target}: ${err instanceof Error ? err.message : String(err)}`,
        );
        finalizeExit(1);
      }
    });

  policyCmd
    .command("check")
    .description("Evaluate a tool invocation against the effective policy.")
    .argument("<tool>", "Tool name (e.g. shell, edit_file).")
    .option("--input <json>", "JSON tool input object.", "{}")
    .option("--json", "Output raw JSON.", false)
    .action((toolName: string, options: { input: string; json: boolean }) => {
      let parsedInput: unknown;
      try {
        parsedInput = JSON.parse(options.input);
      } catch {
        parsedInput = options.input;
      }
      const effective = loadEffectivePolicy({ cwd: process.cwd() });
      const decision = evaluatePolicy(toolName.trim(), parsedInput, effective);
      if (options.json) {
        console.log(JSON.stringify(decision, null, 2));
      } else if (decision.decision === "allow") {
        console.log(`allow\t${toolName.trim()}`);
      } else {
        console.log(
          `${decision.decision}\t${toolName.trim()}\t${decision.reason}`,
        );
      }
      finalizeExit(decision.decision === "deny" ? 1 : 0);
    });

  // --- Slices 2, 3, and 5 modular CLI commands ---
  registerSyncCommands(program, host);
  registerWorkflowCommands(program, host);
  registerControlPlaneCommands(program, host);
}
