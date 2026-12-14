import { execFileSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadEffectivePolicy } from "../policy/loader.js";
import type { SecretPattern } from "../policy/schema.js";
import { scanToolInputForSecrets } from "../policy/secret-scan.js";
import { loadEffectiveHooks } from "./loader.js";
import { runHookCommand, type HookRunResult } from "./runner.js";

export const HOOMAN_MANAGED_HOOK_MARKER = "# HOOMAN-MANAGED-HOOK";

export const SUPPORTED_GIT_HOOKS = ["pre-commit", "pre-push"] as const;
export type GitHookName = (typeof SUPPORTED_GIT_HOOKS)[number];

export type GitRepoDirs = {
  repoRoot: string;
  gitDir: string;
  hooksDir: string;
};

export type InstallGitHooksOptions = {
  cwd: string;
  hooks?: readonly GitHookName[];
  dryRun?: boolean;
};

export type GitHookInstallAction =
  | "installed"
  | "updated"
  | "unchanged"
  | "chained_and_installed"
  | "would_install"
  | "would_update"
  | "would_chain_and_install";

export type GitHookInstallEntry = {
  hook: GitHookName;
  path: string;
  action: GitHookInstallAction;
  chainedBackupPath?: string;
};

export type InstallGitHooksResult = {
  ok: boolean;
  gitDir: string | null;
  hooksDir: string | null;
  dryRun: boolean;
  hooks: GitHookInstallEntry[];
  error?: string;
};

export type GitHookStatusEntry = {
  hook: GitHookName;
  path: string;
  exists: boolean;
  managedByHooman: boolean;
  hasChainedBackup: boolean;
  chainedBackupPath?: string;
  executable: boolean;
};

export type GitHooksStatusResult = {
  isGitRepo: boolean;
  gitDir: string | null;
  hooksDir: string | null;
  allInstalled: boolean;
  hooks: GitHookStatusEntry[];
};

export type StagedSecretFinding = {
  file: string;
  line?: number;
  name: string;
  redactedSample: string;
};

export type StagedSecretScanResult = {
  ok: boolean;
  findings: StagedSecretFinding[];
  scannedFiles: number;
  error?: string;
};

export type PrePushCheckResult = {
  ok: boolean;
  lessonsFile?: string;
  untrustedHooksPath?: string;
  results: Array<{
    id: string;
    command: string;
    result: HookRunResult;
    passed: boolean;
  }>;
};

/**
 * Resolves the active Git directory and hooks directory starting from `cwd`.
 * Supports standard `.git/` directories as well as Git worktrees and submodules
 * where `.git` is a file pointing to `gitdir: <path>` (with optional `commondir`).
 */
export function resolveGitRepoDirs(cwd: string): GitRepoDirs | null {
  let current = resolve(cwd);

  while (true) {
    const dotGit = join(current, ".git");
    if (existsSync(dotGit)) {
      try {
        const stat = statSync(dotGit);
        if (stat.isDirectory()) {
          const commonDirFile = join(dotGit, "commondir");
          let hooksBase = dotGit;
          if (existsSync(commonDirFile)) {
            const rel = readFileSync(commonDirFile, "utf8").trim();
            if (rel) {
              hooksBase = resolve(dotGit, rel);
            }
          }
          return {
            repoRoot: current,
            gitDir: dotGit,
            hooksDir: join(hooksBase, "hooks"),
          };
        }

        if (stat.isFile()) {
          const raw = readFileSync(dotGit, "utf8");
          const match = raw.match(/^\s*gitdir:\s*(.+?)\s*$/m);
          const gitDirTarget = match?.[1];
          if (!gitDirTarget) {
            return null;
          }
          const resolvedGitDir = resolve(current, gitDirTarget);
          let hooksBase = resolvedGitDir;
          const commonDirFile = join(resolvedGitDir, "commondir");
          if (existsSync(commonDirFile)) {
            const rel = readFileSync(commonDirFile, "utf8").trim();
            if (rel) {
              hooksBase = resolve(resolvedGitDir, rel);
            }
          }
          return {
            repoRoot: current,
            gitDir: resolvedGitDir,
            hooksDir: join(hooksBase, "hooks"),
          };
        }
      } catch {
        return null;
      }
    }

    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function isFileExecutable(filePath: string): boolean {
  if (!existsSync(filePath)) {
    return false;
  }
  if (process.platform === "win32") {
    return true;
  }
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isHoomanManagedHook(content: string): boolean {
  return content.includes(HOOMAN_MANAGED_HOOK_MARKER);
}

function buildLegacyChainSnippet(hookName: GitHookName): string {
  return [
    'HOOK_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
    `LEGACY_HOOK="$HOOK_DIR/${hookName}.pre-hooman"`,
    'if [ -f "$LEGACY_HOOK" ]; then',
    '  if [ -x "$LEGACY_HOOK" ]; then',
    '    "$LEGACY_HOOK" "$@" || exit $?',
    "  else",
    '    sh "$LEGACY_HOOK" "$@" || exit $?',
    "  fi",
    "fi",
  ].join("\n");
}

function buildSkipGuardSnippet(hookName: GitHookName): string {
  return [
    'if [ "${HOOMAN_SKIP_HOOKS:-0}" = "1" ] || [ "${HOOMAN_SKIP_HOOKS:-}" = "true" ]; then',
    `  echo "[hooman] WARNING: HOOMAN_SKIP_HOOKS=1 set — bypassing Hooman ${hookName} checks (emergency escape hatch)." >&2`,
    "  exit 0",
    "fi",
  ].join("\n");
}

function buildPreCommitShim(): string {
  const inlineScanScript = [
    'const { execFileSync } = require("node:child_process");',
    'const { existsSync, readFileSync } = require("node:fs");',
    'const { homedir } = require("node:os");',
    'const { join, resolve } = require("node:path");',
    "const patterns = [",
    '  ["AWS Access Key", /\\bAKIA[0-9A-Z]{16}\\b/],',
    '  ["GitHub Token", /\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\\b/],',
    '  ["GitHub Fine-Grained PAT", /\\bgithub_pat_[A-Za-z0-9_]{20,}\\b/],',
    '  ["Anthropic API Key", /\\bsk-ant-[A-Za-z0-9_-]{20,}\\b/],',
    '  ["OpenAI API Key", /\\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\\b/],',
    '  ["Stripe Live Key", /\\b[sr]k_live_[A-Za-z0-9]{16,}\\b/],',
    '  ["Slack Token", /\\bxox[baprs]-[A-Za-z0-9-]{16,}\\b/],',
    '  ["Private Key PEM", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],',
    '  ["Database URL with Credentials", /\\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\\+srv)?|redis):\\/\\/[^:\\s\\/]+:[^@\\s\\/]+@[^\\s\\/]+/i],',
    "];",
    'const home = (process.env.HOOMAN_HOME || "").trim() || join(homedir(), ".hooman");',
    "const policyPaths = [",
    '  (process.env.HOOMAN_POLICY_PATH || "").trim() || join(home, "managed-policy.json"),',
    '  resolve(process.cwd(), ".hooman", "policy.json"),',
    '  join(home, "policy.json"),',
    "];",
    "for (const p of policyPaths) {",
    "  if (!p || !existsSync(p)) continue;",
    "  try {",
    '    const parsed = JSON.parse(readFileSync(p, "utf8"));',
    "    const custom = parsed && parsed.secretScan && Array.isArray(parsed.secretScan.customPatterns) ? parsed.secretScan.customPatterns : [];",
    "    for (const item of custom) {",
    '      if (item && typeof item.name === "string" && typeof item.pattern === "string") {',
    "        try { patterns.push([item.name, new RegExp(item.pattern)]); } catch {}",
    "      }",
    "    }",
    "  } catch {}",
    "}",
    'const diff = execFileSync("git", ["diff", "--cached", "--unified=0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });',
    'let file = "(staged)";',
    "const hits = [];",
    "for (const line of diff.split(/\\r?\\n/)) {",
    '  if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }',
    '  if (!line.startsWith("+") || line.startsWith("+++ ")) continue;',
    "  const content = line.slice(1);",
    "  for (const [name, rx] of patterns) {",
    "    const m = rx.exec(content);",
    "    if (m) {",
    '      const raw = m[0]; const redacted = raw.length <= 10 ? "***" : raw.slice(0, 4) + "..." + raw.slice(-3);',
    "      hits.push(`${file}: ${name} (${redacted})`);",
    "    }",
    "  }",
    "}",
    "if (hits.length > 0) {",
    '  console.error("[hooman] Blocked commit: potential secret(s) found in staged diff:");',
    '  for (const h of hits) console.error("  - " + h);',
    '  console.error("[hooman] Remove the secret or set HOOMAN_SKIP_HOOKS=1 for an emergency override.");',
    "  process.exit(1);",
    "}",
  ].join("\n");

  return [
    "#!/usr/bin/env sh",
    HOOMAN_MANAGED_HOOK_MARKER,
    "# Hooman pre-commit guard: chains existing hooks and scans staged diffs for secrets.",
    "set -eu",
    "",
    buildLegacyChainSnippet("pre-commit"),
    "",
    buildSkipGuardSnippet("pre-commit"),
    "",
    "if command -v node >/dev/null 2>&1; then",
    "  node - <<'HOOMAN_EOF' || exit $?",
    inlineScanScript,
    "HOOMAN_EOF",
    "elif command -v hooman >/dev/null 2>&1; then",
    "  hooman hooks scan-staged || exit $?",
    "else",
    '  echo "[hooman] WARNING: node not found on PATH; skipping staged secret scan." >&2',
    "fi",
    "",
  ].join("\n");
}

function buildPrePushShim(): string {
  const inlinePrePushScript = [
    'const { createHash } = require("node:crypto");',
    'const { existsSync, readFileSync } = require("node:fs");',
    'const { homedir } = require("node:os");',
    'const { join, resolve } = require("node:path");',
    'const { spawnSync } = require("node:child_process");',
    "",
    "const cwd = process.cwd();",
    'const lessonsCandidates = [join(cwd, "PR_REVIEW_LESSONS.md"), join(cwd, ".hooman", "PR_REVIEW_LESSONS.md")];',
    "const lessonsFile = lessonsCandidates.find((p) => existsSync(p));",
    "if (lessonsFile) {",
    '  const lines = readFileSync(lessonsFile, "utf8").split(/\\r?\\n/).filter((l) => /^\\s*(?:#{1,3}\\s+|[-*]\\s+)/.test(l));',
    "  console.error(`[hooman] Reminder: verify ${lessonsFile} (${lines.length} lesson item(s)) before pushing.`);",
    "}",
    "",
    'const home = (process.env.HOOMAN_HOME || "").trim() || join(homedir(), ".hooman");',
    "const stopHooks = [];",
    'const userHooksPath = join(home, "hooks.json");',
    "if (existsSync(userHooksPath)) {",
    "  try {",
    '    const userParsed = JSON.parse(readFileSync(userHooksPath, "utf8"));',
    "    if (Array.isArray(userParsed && userParsed.Stop)) stopHooks.push(...userParsed.Stop);",
    "  } catch {}",
    "}",
    "",
    'const hooksPath = resolve(cwd, ".hooman", "hooks.json");',
    "if (existsSync(hooksPath)) {",
    '  const trustEnv = (process.env.HOOMAN_TRUST_HOOKS || "").trim().toLowerCase();',
    '  let trusted = trustEnv === "1" || trustEnv === "true";',
    "  if (!trusted) {",
    '    const trustStorePath = join(home, "trusted-hooks.json");',
    "    if (existsSync(trustStorePath)) {",
    "      try {",
    '        const store = JSON.parse(readFileSync(trustStorePath, "utf8"));',
    '        const actual = createHash("sha256").update(readFileSync(hooksPath, "utf8"), "utf8").digest("hex");',
    "        trusted = Boolean(store && store[hooksPath] === actual);",
    "      } catch {",
    "        trusted = false;",
    "      }",
    "    }",
    "  }",
    "  if (!trusted) {",
    '    console.error("[hooman] .hooman/hooks.json is not trusted yet; skipping project Stop verification commands (trust via Hooman or set HOOMAN_TRUST_HOOKS=1).");',
    "  } else {",
    "    try {",
    '      const parsed = JSON.parse(readFileSync(hooksPath, "utf8"));',
    "      if (Array.isArray(parsed && parsed.Stop)) stopHooks.push(...parsed.Stop);",
    "    } catch {}",
    "  }",
    "}",
    "for (const entry of stopHooks) {",
    ,
    '  if (!entry || typeof entry.command !== "string" || !entry.command.trim()) continue;',
    "  const label = entry.id || entry.command;",
    "  const timeout = typeof entry.timeoutMs === 'number' && entry.timeoutMs > 0 ? entry.timeoutMs : 30000;",
    "  console.error(`[hooman] pre-push running Stop hook: ${label}`);",
    "  const res = spawnSync(entry.command, {",
    "    cwd,",
    "    shell: true,",
    "    timeout,",
    '    input: JSON.stringify({ event: "Stop", cwd }) + "\\n",',
    '    stdio: ["pipe", "inherit", "inherit"],',
    '    env: { ...process.env, HOOMAN_HOOK_EVENT: "Stop", HOOMAN_CWD: cwd },',
    "  });",
    "  if (res.error || res.status !== 0) {",
    '    console.error(`[hooman] pre-push blocked: Stop hook "${label}" failed (exit ${res.status ?? "unknown"}).`);',
    "    process.exit(res.status || 1);",
    "  }",
    "}",
  ].join("\n");

  return [
    "#!/usr/bin/env sh",
    HOOMAN_MANAGED_HOOK_MARKER,
    "# Hooman pre-push guard: chains existing hooks, checks PR_REVIEW_LESSONS.md, and runs trusted Stop hooks.",
    "set -eu",
    "",
    buildLegacyChainSnippet("pre-push"),
    "",
    buildSkipGuardSnippet("pre-push"),
    "",
    "if command -v node >/dev/null 2>&1; then",
    "  node - <<'HOOMAN_EOF' || exit $?",
    inlinePrePushScript,
    "HOOMAN_EOF",
    "else",
    '  echo "[hooman] WARNING: node not found on PATH; skipping pre-push verification." >&2',
    "fi",
    "",
  ].join("\n");
}

function renderHookShim(hookName: GitHookName): string {
  return hookName === "pre-commit" ? buildPreCommitShim() : buildPrePushShim();
}

/**
 * Installs POSIX-compatible Hooman Git hook shims (`pre-commit`, `pre-push`)
 * into the repository's `.git/hooks/` directory while preserving and chaining
 * any pre-existing non-Hooman hooks as `<hook>.pre-hooman`.
 */
export function installGitHooks(
  options: InstallGitHooksOptions,
): InstallGitHooksResult {
  const dryRun = options.dryRun === true;
  const requestedHooks: readonly GitHookName[] =
    options.hooks && options.hooks.length > 0
      ? [...new Set(options.hooks)]
      : SUPPORTED_GIT_HOOKS;

  const dirs = resolveGitRepoDirs(options.cwd);
  if (!dirs) {
    return {
      ok: false,
      gitDir: null,
      hooksDir: null,
      dryRun,
      hooks: [],
      error: "Not a git repository (no .git directory or worktree file found).",
    };
  }

  if (!dryRun) {
    mkdirSync(dirs.hooksDir, { recursive: true });
  }

  const entries: GitHookInstallEntry[] = [];

  for (const hookName of requestedHooks) {
    const hookPath = join(dirs.hooksDir, hookName);
    const backupPath = join(dirs.hooksDir, `${hookName}.pre-hooman`);
    const shimContent = renderHookShim(hookName);
    const hasExisting = existsSync(hookPath);

    if (!hasExisting) {
      if (!dryRun) {
        writeFileSync(hookPath, shimContent, "utf8");
        try {
          chmodSync(hookPath, 0o755);
        } catch {
          // Best-effort on Windows/NTFS
        }
      }
      entries.push({
        hook: hookName,
        path: hookPath,
        action: dryRun ? "would_install" : "installed",
        ...(existsSync(backupPath) ? { chainedBackupPath: backupPath } : {}),
      });
      continue;
    }

    const existingContent = readFileSync(hookPath, "utf8");
    if (isHoomanManagedHook(existingContent)) {
      if (existingContent === shimContent) {
        entries.push({
          hook: hookName,
          path: hookPath,
          action: "unchanged",
          ...(existsSync(backupPath) ? { chainedBackupPath: backupPath } : {}),
        });
      } else {
        if (!dryRun) {
          writeFileSync(hookPath, shimContent, "utf8");
          try {
            chmodSync(hookPath, 0o755);
          } catch {
            // Best-effort
          }
        }
        entries.push({
          hook: hookName,
          path: hookPath,
          action: dryRun ? "would_update" : "updated",
          ...(existsSync(backupPath) ? { chainedBackupPath: backupPath } : {}),
        });
      }
      continue;
    }

    // Existing non-Hooman hook: preserve it as <hook>.pre-hooman and chain it.
    if (!dryRun) {
      if (!existsSync(backupPath)) {
        renameSync(hookPath, backupPath);
        try {
          chmodSync(backupPath, 0o755);
        } catch {
          // Best-effort
        }
      }
      writeFileSync(hookPath, shimContent, "utf8");
      try {
        chmodSync(hookPath, 0o755);
      } catch {
        // Best-effort
      }
    }

    entries.push({
      hook: hookName,
      path: hookPath,
      action: dryRun ? "would_chain_and_install" : "chained_and_installed",
      chainedBackupPath: backupPath,
    });
  }

  return {
    ok: true,
    gitDir: dirs.gitDir,
    hooksDir: dirs.hooksDir,
    dryRun,
    hooks: entries,
  };
}

/**
 * Inspects `.git/hooks/` status for Hooman-managed hooks and chained backups.
 */
export function getGitHooksStatus(options: {
  cwd: string;
}): GitHooksStatusResult {
  const dirs = resolveGitRepoDirs(options.cwd);
  if (!dirs) {
    return {
      isGitRepo: false,
      gitDir: null,
      hooksDir: null,
      allInstalled: false,
      hooks: [],
    };
  }

  const hooks: GitHookStatusEntry[] = SUPPORTED_GIT_HOOKS.map((hookName) => {
    const hookPath = join(dirs.hooksDir, hookName);
    const backupPath = join(dirs.hooksDir, `${hookName}.pre-hooman`);
    const exists = existsSync(hookPath);
    const managedByHooman = exists
      ? isHoomanManagedHook(readFileSync(hookPath, "utf8"))
      : false;
    const hasChainedBackup = existsSync(backupPath);
    return {
      hook: hookName,
      path: hookPath,
      exists,
      managedByHooman,
      hasChainedBackup,
      ...(hasChainedBackup ? { chainedBackupPath: backupPath } : {}),
      executable: exists && isFileExecutable(hookPath),
    };
  });

  return {
    isGitRepo: true,
    gitDir: dirs.gitDir,
    hooksDir: dirs.hooksDir,
    allInstalled: hooks.every((h) => h.exists && h.managedByHooman),
    hooks,
  };
}

/**
 * Scans added lines in `git diff --cached` for leaked secrets using Hooman's
 * secret scanner plus any custom patterns configured in `.hooman/policy.json`.
 */
export function scanStagedDiffForSecrets(
  cwd: string,
  options?: { customPatterns?: readonly SecretPattern[] },
): StagedSecretScanResult {
  const resolvedCwd = resolve(cwd);
  let diffOutput: string;
  try {
    diffOutput = execFileSync(
      "git",
      [
        "diff",
        "--cached",
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
      ],
      {
        cwd: resolvedCwd,
        encoding: "utf8",
        maxBuffer: 20 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      findings: [],
      scannedFiles: 0,
      error: `Failed to read staged git diff: ${message}`,
    };
  }

  if (!diffOutput.trim()) {
    return {
      ok: true,
      findings: [],
      scannedFiles: 0,
    };
  }

  let policyPatterns: SecretPattern[] = [];
  try {
    policyPatterns = loadEffectivePolicy({ cwd: resolvedCwd }).secretScan
      .customPatterns;
  } catch {
    policyPatterns = [];
  }
  const customPatterns = [
    ...policyPatterns,
    ...(options?.customPatterns ?? []),
  ];

  const findings: StagedSecretFinding[] = [];
  const scannedFileSet = new Set<string>();
  let currentFile = "(staged)";
  let currentLine: number | undefined;

  for (const rawLine of diffOutput.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6);
      scannedFileSet.add(currentFile);
      currentLine = undefined;
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      currentLine = undefined;
      continue;
    }
    if (rawLine.startsWith("@@ ")) {
      const hunkMatch = rawLine.match(/\+(\d+)(?:,\d+)?/);
      currentLine = hunkMatch?.[1]
        ? Number.parseInt(hunkMatch[1], 10)
        : undefined;
      continue;
    }
    if (rawLine.startsWith("+")) {
      const addedText = rawLine.slice(1);
      const match = scanToolInputForSecrets(
        "git_pre_commit",
        addedText,
        customPatterns,
      );
      if (match) {
        findings.push({
          file: currentFile,
          ...(currentLine !== undefined ? { line: currentLine } : {}),
          name: match.name,
          redactedSample: match.redactedSample,
        });
      }
      if (currentLine !== undefined) {
        currentLine += 1;
      }
    }
  }

  return {
    ok: findings.length === 0,
    findings,
    scannedFiles: scannedFileSet.size,
  };
}

/**
 * Programmatic runner for pre-push checks: checks for `PR_REVIEW_LESSONS.md`
 * and executes trusted `.hooman/hooks.json` `Stop` verification commands.
 */
export async function runPrePushChecks(options: {
  cwd: string;
  trustProject?: boolean;
  trustStorePath?: string;
}): Promise<PrePushCheckResult> {
  const resolvedCwd = resolve(options.cwd);
  const lessonsCandidates = [
    join(resolvedCwd, "PR_REVIEW_LESSONS.md"),
    join(resolvedCwd, ".hooman", "PR_REVIEW_LESSONS.md"),
  ];
  const lessonsFile = lessonsCandidates.find((candidate) =>
    existsSync(candidate),
  );

  const effectiveHooks = loadEffectiveHooks({
    cwd: resolvedCwd,
    trustProject: options.trustProject,
    trustStorePath: options.trustStorePath,
  });

  const results: PrePushCheckResult["results"] = [];
  for (const entry of effectiveHooks.Stop) {
    const result = await runHookCommand(entry, {
      event: "Stop",
      cwd: resolvedCwd,
    });
    const passed = !result.timedOut && result.exitCode === 0;
    results.push({
      id: entry.id ?? entry.command,
      command: entry.command,
      result,
      passed,
    });
  }

  return {
    ok: results.every((r) => r.passed),
    ...(lessonsFile ? { lessonsFile } : {}),
    ...(effectiveHooks.untrustedProjectHooksPath
      ? { untrustedHooksPath: effectiveHooks.untrustedProjectHooksPath }
      : {}),
    results,
  };
}
