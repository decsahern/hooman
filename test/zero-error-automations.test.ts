import { execFileSync } from "node:child_process";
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
import { afterEach, describe, expect, it } from "vitest";
import {
  ExecutionLedger,
  generateAutoCompoundProposals,
  normalizeCompoundReason,
} from "../src/core/governance/index.js";
import {
  HOOMAN_MANAGED_HOOK_MARKER,
  getGitHooksStatus,
  installGitHooks,
  resolveGitRepoDirs,
  runPrePushChecks,
  scanStagedDiffForSecrets,
  trustProjectHooks,
} from "../src/core/hooks/index.js";
import {
  autoSyncInstalledPacks,
  checkPackFreshness,
  installPack,
  readPacksLock,
} from "../src/core/packs/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init"], { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
    stdio: "pipe",
  });
  execFileSync("git", ["config", "user.name", "Test Engineer"], {
    cwd: dir,
    stdio: "pipe",
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Git hooks installer & staged secret scanner", () => {
  it("installs POSIX shims, supports dryRun, reports status, and is idempotent", () => {
    const repoDir = makeTempDir("hooman-git-hooks-");
    initGitRepo(repoDir);

    const beforeStatus = getGitHooksStatus({ cwd: repoDir });
    expect(beforeStatus.isGitRepo).toBe(true);
    expect(beforeStatus.allInstalled).toBe(false);

    // Dry run must not write files.
    const dryRes = installGitHooks({ cwd: repoDir, dryRun: true });
    expect(dryRes.ok).toBe(true);
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.hooks.map((h) => h.action)).toEqual([
      "would_install",
      "would_install",
    ]);
    expect(existsSync(join(repoDir, ".git", "hooks", "pre-commit"))).toBe(
      false,
    );

    // Actual install.
    const installRes = installGitHooks({ cwd: repoDir });
    expect(installRes.ok).toBe(true);
    expect(installRes.hooks.map((h) => h.action)).toEqual([
      "installed",
      "installed",
    ]);

    const preCommitPath = join(repoDir, ".git", "hooks", "pre-commit");
    const prePushPath = join(repoDir, ".git", "hooks", "pre-push");
    const preCommitRaw = readFileSync(preCommitPath, "utf8");
    const prePushRaw = readFileSync(prePushPath, "utf8");

    expect(preCommitRaw.startsWith("#!/usr/bin/env sh\n")).toBe(true);
    expect(preCommitRaw).toContain(HOOMAN_MANAGED_HOOK_MARKER);
    expect(preCommitRaw).toContain("HOOMAN_SKIP_HOOKS");
    expect(preCommitRaw).not.toContain("\r\n");

    expect(prePushRaw.startsWith("#!/usr/bin/env sh\n")).toBe(true);
    expect(prePushRaw).toContain(HOOMAN_MANAGED_HOOK_MARKER);
    expect(prePushRaw).toContain("PR_REVIEW_LESSONS.md");
    expect(prePushRaw).toContain(".hooman");
    expect(prePushRaw).not.toContain("\r\n");

    const afterStatus = getGitHooksStatus({ cwd: repoDir });
    expect(afterStatus.isGitRepo).toBe(true);
    expect(afterStatus.allInstalled).toBe(true);
    expect(afterStatus.hooks.every((h) => h.managedByHooman)).toBe(true);
    expect(afterStatus.hooks.every((h) => !h.hasChainedBackup)).toBe(true);

    // Idempotent reinstall.
    const reinstallRes = installGitHooks({ cwd: repoDir });
    expect(reinstallRes.ok).toBe(true);
    expect(reinstallRes.hooks.map((h) => h.action)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    expect(existsSync(`${preCommitPath}.pre-hooman`)).toBe(false);
  });

  it("chains pre-existing non-Hooman hooks safely and preserves backup on reinstall", () => {
    const repoDir = makeTempDir("hooman-git-chain-");
    initGitRepo(repoDir);

    const hooksDir = join(repoDir, ".git", "hooks");
    mkdirSync(hooksDir, { recursive: true });
    const legacyScript = '#!/usr/bin/env sh\necho "legacy pre-commit"\n';
    const preCommitPath = join(hooksDir, "pre-commit");
    writeFileSync(preCommitPath, legacyScript, "utf8");

    const res = installGitHooks({ cwd: repoDir, hooks: ["pre-commit"] });
    expect(res.ok).toBe(true);
    expect(res.hooks).toHaveLength(1);
    expect(res.hooks[0]?.action).toBe("chained_and_installed");
    expect(res.hooks[0]?.chainedBackupPath).toBe(`${preCommitPath}.pre-hooman`);

    expect(readFileSync(`${preCommitPath}.pre-hooman`, "utf8")).toBe(
      legacyScript,
    );
    expect(readFileSync(preCommitPath, "utf8")).toContain(
      "pre-commit.pre-hooman",
    );

    const status = getGitHooksStatus({ cwd: repoDir });
    const preCommitStatus = status.hooks.find((h) => h.hook === "pre-commit");
    expect(preCommitStatus?.managedByHooman).toBe(true);
    expect(preCommitStatus?.hasChainedBackup).toBe(true);

    // Reinstall must stay unchanged and never clobber the original backup.
    const second = installGitHooks({ cwd: repoDir, hooks: ["pre-commit"] });
    expect(second.hooks[0]?.action).toBe("unchanged");
    expect(readFileSync(`${preCommitPath}.pre-hooman`, "utf8")).toBe(
      legacyScript,
    );
  });

  it("supports worktree .git files pointing to a gitdir with commondir", () => {
    const rootDir = makeTempDir("hooman-git-worktree-");
    const commonGitDir = join(rootDir, "main-repo", ".git");
    const worktreeGitDir = join(commonGitDir, "worktrees", "wt-1");
    const worktreeDir = join(rootDir, "wt-1");

    mkdirSync(join(commonGitDir, "hooks"), { recursive: true });
    mkdirSync(worktreeGitDir, { recursive: true });
    mkdirSync(worktreeDir, { recursive: true });

    writeFileSync(join(worktreeGitDir, "commondir"), "../..\n", "utf8");
    writeFileSync(
      join(worktreeDir, ".git"),
      `gitdir: ${worktreeGitDir}\n`,
      "utf8",
    );

    const resolved = resolveGitRepoDirs(worktreeDir);
    expect(resolved?.hooksDir).toBe(join(commonGitDir, "hooks"));

    const res = installGitHooks({ cwd: worktreeDir });
    expect(res.ok).toBe(true);
    expect(existsSync(join(commonGitDir, "hooks", "pre-commit"))).toBe(true);
    expect(existsSync(join(commonGitDir, "hooks", "pre-push"))).toBe(true);
  });

  it("returns ok: false cleanly outside of a git repository", () => {
    const nonGitDir = makeTempDir("hooman-not-git-");
    expect(getGitHooksStatus({ cwd: nonGitDir }).isGitRepo).toBe(false);
    const res = installGitHooks({ cwd: nonGitDir });
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
  });

  it("scans staged diffs and catches synthetic AWS/API keys without leaking raw values", () => {
    const repoDir = makeTempDir("hooman-secret-scan-");
    initGitRepo(repoDir);

    // Clean staged file passes.
    writeFileSync(
      join(repoDir, "clean.ts"),
      'export const greeting = "hello world";\n',
      "utf8",
    );
    execFileSync("git", ["add", "clean.ts"], { cwd: repoDir, stdio: "pipe" });
    const cleanScan = scanStagedDiffForSecrets(repoDir);
    expect(cleanScan.ok).toBe(true);
    expect(cleanScan.findings).toHaveLength(0);
    expect(cleanScan.scannedFiles).toBe(1);

    // Construct synthetic secrets via concatenation so this test file itself
    // does not contain literal credential patterns.
    const fakeAwsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const fakeGhToken = ["ghp_", "1234567890abcdefghij1234567890"].join("");

    writeFileSync(
      join(repoDir, "config.ts"),
      [
        "export const cfg = {",
        `  awsKey: "${fakeAwsKey}",`,
        `  ghToken: "${fakeGhToken}",`,
        "};",
        "",
      ].join("\n"),
      "utf8",
    );
    execFileSync("git", ["add", "config.ts"], { cwd: repoDir, stdio: "pipe" });

    const dirtyScan = scanStagedDiffForSecrets(repoDir);
    expect(dirtyScan.ok).toBe(false);
    expect(dirtyScan.findings).toHaveLength(2);
    expect(dirtyScan.findings[0]?.file).toBe("config.ts");
    expect(dirtyScan.findings[0]?.line).toBe(2);
    expect(dirtyScan.findings[0]?.name).toBe("AWS Access Key");
    expect(dirtyScan.findings[0]?.redactedSample).not.toContain(fakeAwsKey);
    expect(dirtyScan.findings[1]?.name).toBe("GitHub Token");
    expect(dirtyScan.findings[1]?.redactedSample).not.toContain(fakeGhToken);
  });

  it("enforces project hook trust in runPrePushChecks and detects PR_REVIEW_LESSONS.md", async () => {
    const repoDir = makeTempDir("hooman-prepush-");
    const trustStorePath = join(repoDir, "trusted-hooks.json");
    mkdirSync(join(repoDir, ".hooman"), { recursive: true });
    writeFileSync(
      join(repoDir, "PR_REVIEW_LESSONS.md"),
      "# Lessons\n- Always run typecheck\n",
      "utf8",
    );

    const hooksFile = join(repoDir, ".hooman", "hooks.json");
    writeFileSync(
      hooksFile,
      JSON.stringify(
        {
          Stop: [
            {
              id: "echo-ok",
              command: 'node -e "process.exit(0)"',
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    // Untrusted hooks are skipped rather than executed.
    const untrustedRes = await runPrePushChecks({
      cwd: repoDir,
      trustStorePath,
    });
    expect(untrustedRes.ok).toBe(true);
    expect(untrustedRes.lessonsFile).toBe(
      join(repoDir, "PR_REVIEW_LESSONS.md"),
    );
    expect(untrustedRes.untrustedHooksPath).toBe(hooksFile);
    expect(untrustedRes.results).toHaveLength(0);

    // Once trusted, Stop hooks execute and pass.
    trustProjectHooks(hooksFile, { storePath: trustStorePath });
    const trustedRes = await runPrePushChecks({
      cwd: repoDir,
      trustStorePath,
    });
    expect(trustedRes.ok).toBe(true);
    expect(trustedRes.untrustedHooksPath).toBeUndefined();
    expect(trustedRes.results).toHaveLength(1);
    expect(trustedRes.results[0]?.passed).toBe(true);
  });
});

describe("Pack freshness checker & auto-sync", () => {
  it("detects modified local packs and auto-updates .hooman/packs.lock.json", () => {
    const packDir = makeTempDir("hooman-pack-src-");
    const targetDir = makeTempDir("hooman-pack-target-");

    // Create a local pack with manifest, policy, and skill.
    mkdirSync(join(packDir, "skills", "review"), { recursive: true });
    writeFileSync(
      join(packDir, "hooman-pack.json"),
      JSON.stringify(
        {
          name: "acme-engineering-pack",
          version: "1.0.0",
          policyFile: "policy.json",
          skillsDir: "skills",
        },
        null,
        2,
      ),
      "utf8",
    );
    writeFileSync(
      join(packDir, "policy.json"),
      JSON.stringify({ secretScan: { enabled: true } }, null, 2),
      "utf8",
    );
    writeFileSync(
      join(packDir, "skills", "review", "SKILL.md"),
      "# Review Skill v1\n",
      "utf8",
    );

    // Install initial pack.
    const initialLock = installPack(packDir, targetDir);
    expect(initialLock.version).toBe("1.0.0");

    // Immediately fresh.
    const fresh1 = checkPackFreshness({ cwd: targetDir });
    expect(fresh1).toHaveLength(1);
    expect(fresh1[0]).toMatchObject({
      id: "acme-engineering-pack",
      version: "1.0.0",
      status: "up_to_date",
      currentHash: initialLock.digest,
      latestHash: initialLock.digest,
    });

    // Modify pack source (policy + version bump).
    writeFileSync(
      join(packDir, "hooman-pack.json"),
      JSON.stringify(
        {
          name: "acme-engineering-pack",
          version: "1.1.0",
          policyFile: "policy.json",
          skillsDir: "skills",
        },
        null,
        2,
      ),
      "utf8",
    );
    writeFileSync(
      join(packDir, "policy.json"),
      JSON.stringify(
        {
          secretScan: { enabled: true, blockOnMatch: true },
          deny: [{ tool: "shell", pattern: "*rm -rf /*" }],
        },
        null,
        2,
      ),
      "utf8",
    );

    // Freshness check detects stale pack.
    const stale = checkPackFreshness({ cwd: targetDir });
    expect(stale[0]?.status).toBe("update_available");
    expect(stale[0]?.currentHash).toBe(initialLock.digest);
    expect(stale[0]?.latestHash).not.toBe(initialLock.digest);

    // Dry check (apply: false) makes no changes.
    const drySync = autoSyncInstalledPacks({ cwd: targetDir, apply: false });
    expect(drySync.applied).toBe(false);
    expect(drySync.updated).toHaveLength(0);
    expect(
      readPacksLock(targetDir).packs["acme-engineering-pack"]?.version,
    ).toBe("1.0.0");

    // Apply sync re-installs and updates lockfile + target policy.json.
    const appliedSync = autoSyncInstalledPacks({ cwd: targetDir, apply: true });
    expect(appliedSync.applied).toBe(true);
    expect(appliedSync.failed).toHaveLength(0);
    expect(appliedSync.updated).toHaveLength(1);
    expect(appliedSync.updated[0]).toMatchObject({
      id: "acme-engineering-pack",
      previousVersion: "1.0.0",
      newVersion: "1.1.0",
      status: "updated",
    });

    const updatedLock = readPacksLock(targetDir).packs["acme-engineering-pack"];
    expect(updatedLock?.version).toBe("1.1.0");
    expect(updatedLock?.digest).not.toBe(initialLock.digest);
    expect(
      readFileSync(join(targetDir, ".hooman", "policy.json"), "utf8"),
    ).toContain("rm -rf /");

    // Re-checking freshness now reports up_to_date.
    const fresh2 = checkPackFreshness({ cwd: targetDir });
    expect(fresh2[0]?.status).toBe("up_to_date");
    expect(fresh2[0]?.currentHash).toBe(fresh2[0]?.latestHash);
  });

  it("reports unknown cleanly when local pack source is missing", () => {
    const packDir = makeTempDir("hooman-pack-gone-");
    const targetDir = makeTempDir("hooman-pack-target-gone-");

    writeFileSync(
      join(packDir, "hooman-pack.json"),
      JSON.stringify({ name: "temp-pack", version: "1.0.0" }),
      "utf8",
    );
    installPack(packDir, targetDir);
    rmSync(packDir, { recursive: true, force: true });

    const res = checkPackFreshness({ cwd: targetDir });
    expect(res).toHaveLength(1);
    expect(res[0]?.status).toBe("unknown");
    expect(res[0]?.reason).toContain("not found");
  });
});

describe("Auto-compound proposal generator", () => {
  it("returns empty array when ledger file does not exist", () => {
    const dir = makeTempDir("hooman-missing-ledger-");
    const dbPath = join(dir, "does-not-exist.sqlite");
    expect(generateAutoCompoundProposals({ ledgerDb: dbPath })).toEqual([]);
    expect(existsSync(dbPath)).toBe(false);
  });

  it("clusters repeated policy_deny, hook_block, and failed tool_call events into proposals", () => {
    const dir = makeTempDir("hooman-ledger-compound-");
    const dbPath = join(dir, "ledger.sqlite");
    const ledger = new ExecutionLedger(dbPath);
    const now = Date.now();
    const recentIso = (offsetMs: number) =>
      new Date(now - offsetMs).toISOString();
    const oldIso = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();

    try {
      // Cluster 1: 3x policy_deny on shell (with different timestamps/UUIDs -> normalized into 1 cluster)
      ledger.record({
        actor: "alice@example.com",
        eventType: "policy_deny",
        toolName: "shell",
        decision:
          "Blocked by policy rule: destructive git push --force (req 11111111-1111-1111-1111-111111111111)",
        timestamp: recentIso(3000),
      });
      ledger.record({
        actor: "bob@example.com",
        eventType: "policy_deny",
        toolName: "shell",
        decision:
          "Blocked by policy rule: destructive git push --force (req 22222222-2222-2222-2222-222222222222)",
        timestamp: recentIso(2000),
      });
      ledger.record({
        actor: "alice@example.com",
        eventType: "policy_deny",
        toolName: "shell",
        decision:
          "Blocked by policy rule: destructive git push --force (req 33333333-3333-3333-3333-333333333333)",
        timestamp: recentIso(1000),
      });

      // Cluster 2: 2x hook_block on edit_file (lint failure at different line numbers)
      ledger.record({
        actor: "alice@example.com",
        eventType: "hook_block",
        toolName: "edit_file",
        decision: "ESLint error at src/app.ts:42:5 missing return type",
        timestamp: recentIso(4000),
      });
      ledger.record({
        actor: "carol@example.com",
        eventType: "hook_block",
        toolName: "edit_file",
        decision: "ESLint error at src/app.ts:98:12 missing return type",
        timestamp: recentIso(1500),
      });

      // Cluster 3: 2x failed tool_call on shell
      ledger.record({
        eventType: "tool_call",
        toolName: "shell",
        decision: "failed: missing NODE_ENV",
        timestamp: recentIso(5000),
      });
      ledger.record({
        eventType: "tool_call",
        toolName: "shell",
        decision: "failed: missing NODE_ENV",
        timestamp: recentIso(2500),
      });

      // Ignored: successful tool_call events
      ledger.record({
        eventType: "tool_call",
        toolName: "read_file",
        decision: "executed",
        timestamp: recentIso(1000),
      });
      ledger.record({
        eventType: "tool_call",
        toolName: "read_file",
        decision: "executed",
        timestamp: recentIso(900),
      });

      // Ignored: single-occurrence policy_deny (below minOccurrences=2)
      ledger.record({
        eventType: "policy_deny",
        toolName: "write_file",
        decision: "Blocked once only",
        timestamp: recentIso(800),
      });

      // Ignored: old repeated events outside sinceDays=14
      ledger.record({
        eventType: "hook_block",
        toolName: "shell",
        decision: "Ancient hook failure",
        timestamp: oldIso,
      });
      ledger.record({
        eventType: "hook_block",
        toolName: "shell",
        decision: "Ancient hook failure",
        timestamp: oldIso,
      });
    } finally {
      ledger.close();
    }

    const proposals = generateAutoCompoundProposals({
      ledgerDb: dbPath,
      sinceDays: 14,
      minOccurrences: 2,
    });

    expect(proposals).toHaveLength(3);

    // Sorted by occurrences desc -> 3x policy_deny first.
    expect(proposals[0]).toMatchObject({
      eventType: "policy_deny",
      toolName: "shell",
      occurrences: 3,
      targetFile: ".hooman/policy.json",
      risk: "medium",
    });
    expect(proposals[0]?.id).toMatch(/^compound-[0-9a-f]{12}$/);
    expect(proposals[0]?.suggestedMarkdown).toContain("shell");
    expect(proposals[0]?.sampleActors).toEqual([
      "alice@example.com",
      "bob@example.com",
    ]);

    // 2x hook_block clustered across line numbers -> PR_REVIEW_LESSONS.md, low risk.
    const hookProposal = proposals.find((p) => p.eventType === "hook_block");
    expect(hookProposal).toBeDefined();
    expect(hookProposal).toMatchObject({
      toolName: "edit_file",
      occurrences: 2,
      targetFile: "PR_REVIEW_LESSONS.md",
      risk: "low",
    });

    // 2x failed tool_call -> PR_REVIEW_LESSONS.md, low risk.
    const failedToolProposal = proposals.find(
      (p) => p.eventType === "tool_call",
    );
    expect(failedToolProposal).toBeDefined();
    expect(failedToolProposal).toMatchObject({
      toolName: "shell",
      occurrences: 2,
      targetFile: "PR_REVIEW_LESSONS.md",
      risk: "low",
    });

    // Verify deterministic IDs across repeated calls.
    const proposalsAgain = generateAutoCompoundProposals({
      ledgerDb: dbPath,
      sinceDays: 14,
      minOccurrences: 2,
    });
    expect(proposalsAgain.map((p) => p.id)).toEqual(proposals.map((p) => p.id));

    // Verify reason normalizer helper.
    expect(
      normalizeCompoundReason(
        "Error at file.ts:12:4 at 2026-01-02T03:04:05.000Z",
      ),
    ).toBe("error at file.ts:<line> at <timestamp>");
  });
});
