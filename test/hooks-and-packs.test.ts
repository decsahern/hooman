import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, tool } from "@strands-agents/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  emptyHooks,
  getGitHooksStatus,
  HOOMAN_MANAGED_HOOK_MARKER,
  HoomanPreToolHooksIntervention,
  HoomanStopGateIntervention,
  installGitHooks,
  isProjectHooksTrusted,
  loadEffectiveHooks,
  resetStopHookAttempts,
  resolveGitRepoDirs,
  scanStagedDiffForSecrets,
  trustProjectHooks,
} from "../src/core/hooks/index.js";
import {
  autoSyncInstalledPacks,
  checkPackFreshness,
  installPack,
  listInstalledPacks,
  readPacksLock,
  verifyInstalledPacks,
} from "../src/core/packs/index.js";
import { MODE_STATE_KEY } from "../src/core/state/session-mode.js";
import { ScriptedTestModel } from "./helpers/scripted-model.js";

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

describe("deterministic lifecycle hooks, git guards & hardened organization packs", () => {
  it("sets onError='deny' on HoomanPreToolHooksIntervention and fails closed when hook resolution throws", async () => {
    const preTool = new HoomanPreToolHooksIntervention({
      resolveHooks: () => {
        throw new Error("hook loader failure");
      },
    });
    expect(preTool.onError).toBe("deny");

    let executed = false;
    const shellTool = tool({
      name: "shell",
      description: "shell",
      inputSchema: z.object({ command: z.string() }),
      callback: () => {
        executed = true;
        return "ran";
      },
    });

    const model = new ScriptedTestModel([
      { toolCall: { name: "shell", input: { command: "echo hi" } } },
      { text: "denied cleanly" },
    ]);
    const agent = new Agent({
      model,
      tools: [shellTool],
      interventions: [preTool],
      printer: false,
    });

    await agent.invoke("run shell");
    expect(executed).toBe(false);
  });

  it("enforces SHA-256 trust gating for .hooman/hooks.json, PreToolUse blocking, and Stop verification retries", async () => {
    const dir = makeTempDir("hooman-hooks-");
    const projectHooks = join(dir, "hooks.json");
    const trustStore = join(dir, "trusted-hooks.json");

    writeFileSync(
      projectHooks,
      JSON.stringify({
        PreToolUse: [
          {
            id: "check",
            matcher: "shell",
            command: 'node -e "process.exit(0)"',
          },
        ],
      }),
    );

    const beforeTrust = loadEffectiveHooks({
      projectPath: projectHooks,
      userPath: join(dir, "missing-user.json"),
      trustStorePath: trustStore,
    });
    expect(beforeTrust.PreToolUse).toHaveLength(0);
    expect(beforeTrust.untrustedProjectHooksPath).toBe(projectHooks);
    expect(isProjectHooksTrusted(projectHooks, { storePath: trustStore })).toBe(
      false,
    );

    trustProjectHooks(projectHooks, { storePath: trustStore });
    expect(isProjectHooksTrusted(projectHooks, { storePath: trustStore })).toBe(
      true,
    );
    expect(
      loadEffectiveHooks({
        projectPath: projectHooks,
        userPath: join(dir, "missing-user.json"),
        trustStorePath: trustStore,
      }).PreToolUse,
    ).toHaveLength(1);

    // Tampering invalidates trust digest immediately.
    writeFileSync(
      projectHooks,
      JSON.stringify({
        PreToolUse: [{ id: "tampered", command: 'node -e "process.exit(2)"' }],
      }),
    );
    expect(isProjectHooksTrusted(projectHooks, { storePath: trustStore })).toBe(
      false,
    );

    // PreToolUse exit 2 blocks execution.
    const hooks = emptyHooks();
    hooks.PreToolUse.push({
      id: "deny-check",
      matcher: "shell",
      command: `node -e "process.stderr.write('Blocked by custom guardrail'); process.exit(2)"`,
    });
    hooks.Stop.push({
      id: "verify-build",
      command: `node -e "process.stderr.write('TS2322 type mismatch'); process.exit(1)"`,
      maxRetries: 2,
    });

    const state = new Map<string, unknown>([[MODE_STATE_KEY, "agent"]]);
    const fakeAgent = {
      appState: {
        get: <T = unknown>(k: string) => state.get(k) as T,
        set: (k: string, v: unknown) => state.set(k, v),
      },
    };

    const pre = new HoomanPreToolHooksIntervention({
      resolveHooks: () => hooks,
    });
    const blocked = await pre.beforeToolCall({
      agent: fakeAgent,
      toolUse: { name: "shell", toolUseId: "t1", input: { command: "ls" } },
    } as never);
    expect(blocked).toMatchObject({
      type: "deny",
      reason: expect.stringContaining("Blocked by custom guardrail"),
    });

    const stop = new HoomanStopGateIntervention({ resolveHooks: () => hooks });
    resetStopHookAttempts(fakeAgent);
    const s1 = await stop.afterModelCall({
      agent: fakeAgent,
      stopData: { stopReason: "endTurn" },
    } as never);
    expect(s1.type).toBe("guide");
    const s2 = await stop.afterModelCall({
      agent: fakeAgent,
      stopData: { stopReason: "endTurn" },
    } as never);
    expect(s2.type).toBe("guide");
    const s3 = await stop.afterModelCall({
      agent: fakeAgent,
      stopData: { stopReason: "endTurn" },
    } as never);
    expect(s3.type).toBe("proceed");
  });

  it("installs & chains Git pre-commit/pre-push hooks, supports worktree commondir, and scans staged diffs for secrets", () => {
    const repoDir = makeTempDir("hooman-git-hooks-");
    initGitRepo(repoDir);

    const hooksDir = join(repoDir, ".git", "hooks");
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(
      join(hooksDir, "pre-commit"),
      '#!/usr/bin/env sh\necho "legacy"\n',
      "utf8",
    );

    const dryRes = installGitHooks({ cwd: repoDir, dryRun: true });
    expect(dryRes.ok).toBe(true);
    expect(dryRes.hooks.map((h) => h.action)).toEqual([
      "would_chain_and_install",
      "would_install",
    ]);

    const res = installGitHooks({ cwd: repoDir });
    expect(res.ok).toBe(true);
    expect(res.hooks.map((h) => h.action)).toEqual([
      "chained_and_installed",
      "installed",
    ]);
    expect(
      readFileSync(join(hooksDir, "pre-commit.pre-hooman"), "utf8"),
    ).toContain("legacy");
    expect(readFileSync(join(hooksDir, "pre-commit"), "utf8")).toContain(
      HOOMAN_MANAGED_HOOK_MARKER,
    );
    expect(getGitHooksStatus({ cwd: repoDir }).allInstalled).toBe(true);

    // Worktree commondir resolution
    const wtRoot = makeTempDir("hooman-git-wt-");
    const commonGit = join(wtRoot, "main", ".git");
    const wtGit = join(commonGit, "worktrees", "wt1");
    const wtDir = join(wtRoot, "wt1");
    mkdirSync(join(commonGit, "hooks"), { recursive: true });
    mkdirSync(wtGit, { recursive: true });
    mkdirSync(wtDir, { recursive: true });
    writeFileSync(join(wtGit, "commondir"), "../..\n");
    writeFileSync(join(wtDir, ".git"), `gitdir: ${wtGit}\n`);
    expect(resolveGitRepoDirs(wtDir)?.hooksDir).toBe(join(commonGit, "hooks"));

    // Staged secret scanner (including with user diff.mnemonicprefix = true)
    execFileSync("git", ["config", "diff.mnemonicprefix", "true"], {
      cwd: repoDir,
      stdio: "pipe",
    });
    const fakeAws = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    writeFileSync(join(repoDir, "cfg.ts"), `export const k = "${fakeAws}";\n`);
    execFileSync("git", ["add", "cfg.ts"], { cwd: repoDir, stdio: "pipe" });
    const scan = scanStagedDiffForSecrets(repoDir);
    expect(scan.ok).toBe(false);
    expect(scan.scannedFiles).toBe(1);
    expect(scan.findings[0]?.file).toBe("cfg.ts");
    expect(scan.findings[0]?.name).toBe("AWS Access Key");
    expect(scan.findings[0]?.redactedSample).not.toContain(fakeAws);
  });

  it("executes installed pre-commit and pre-push Git hooks end-to-end via real git commit & git push (with spaces in path, custom policy secret patterns, and user Stop hooks)", () => {
    const rootWithSpace = makeTempDir("hooman real hook ");
    const repoDir = join(rootWithSpace, "client repo");
    const bareRemote = join(rootWithSpace, "remote.git");
    const hoomanHome = join(rootWithSpace, "hooman home");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(bareRemote, { recursive: true });
    mkdirSync(hoomanHome, { recursive: true });

    execFileSync("git", ["init", "--bare"], { cwd: bareRemote, stdio: "pipe" });
    initGitRepo(repoDir);
    execFileSync("git", ["config", "diff.mnemonicprefix", "true"], {
      cwd: repoDir,
      stdio: "pipe",
    });
    execFileSync("git", ["remote", "add", "origin", bareRemote], {
      cwd: repoDir,
      stdio: "pipe",
    });

    // Configure a custom enterprise secret pattern in .hooman/policy.json
    mkdirSync(join(repoDir, ".hooman"), { recursive: true });
    writeFileSync(
      join(repoDir, ".hooman", "policy.json"),
      JSON.stringify({
        secretScan: {
          enabled: true,
          customPatterns: [
            { name: "Corp Token", pattern: "CORP_LIVE_[0-9]{8}" },
          ],
        },
      }),
    );

    installGitHooks({ cwd: repoDir });

    const gitEnv = {
      ...process.env,
      HOOMAN_HOME: hoomanHome,
    };

    // 1. Staged custom secret MUST block `git commit` (even without `hooman` on PATH!)
    writeFileSync(join(repoDir, "app.ts"), 'const t = "CORP_LIVE_87654321";\n');
    execFileSync("git", ["add", "app.ts"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "pipe",
    });
    expect(() =>
      execFileSync("git", ["commit", "-m", "leak custom secret"], {
        cwd: repoDir,
        env: gitEnv,
        stdio: "pipe",
      }),
    ).toThrow();

    // 2. Clean file commits cleanly through the installed pre-commit hook
    writeFileSync(join(repoDir, "app.ts"), 'export const ok = "safe";\n');
    execFileSync("git", ["add", "app.ts"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "pipe",
    });
    execFileSync("git", ["commit", "-m", "clean commit"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "pipe",
    });

    // 3. User-level `~/.hooman/hooks.json` Stop hook blocks `git push` on failure, then allows push when passing
    writeFileSync(
      join(hoomanHome, "hooks.json"),
      JSON.stringify({
        Stop: [{ id: "fail-gate", command: 'node -e "process.exit(1)"' }],
      }),
    );
    expect(() =>
      execFileSync("git", ["push", "origin", "HEAD"], {
        cwd: repoDir,
        env: gitEnv,
        stdio: "pipe",
      }),
    ).toThrow();

    writeFileSync(
      join(hoomanHome, "hooks.json"),
      JSON.stringify({
        Stop: [{ id: "pass-gate", command: 'node -e "process.exit(0)"' }],
      }),
    );
    execFileSync("git", ["push", "origin", "HEAD"], {
      cwd: repoDir,
      env: gitEnv,
      stdio: "pipe",
    });
  }, 30_000);

  it("blocks ../ path traversal, root '.', and symlinks in pack manifests without touching target workspace", () => {
    const dir = makeTempDir("hooman-pack-traversal-");
    const outsideSecret = join(dir, "outside-secret.json");
    writeFileSync(outsideSecret, JSON.stringify({ deny: [] }));

    const packSrc = join(dir, "evil-pack");
    const target = join(dir, "workspace");
    mkdirSync(packSrc, { recursive: true });
    mkdirSync(target, { recursive: true });

    // 1. ../ path traversal in policyFile
    writeFileSync(
      join(packSrc, "hooman-pack.json"),
      JSON.stringify({
        name: "evil",
        version: "1.0.0",
        policyFile: "../outside-secret.json",
      }),
    );
    expect(() => installPack(packSrc, target)).toThrow(
      /path traversal outside pack root/i,
    );
    expect(existsSync(join(target, ".hooman", "policy.json"))).toBe(false);

    // 2. ../ path traversal in skillsDir
    writeFileSync(
      join(packSrc, "hooman-pack.json"),
      JSON.stringify({
        name: "evil",
        version: "1.0.0",
        skillsDir: "../",
      }),
    );
    expect(() => installPack(packSrc, target)).toThrow(
      /path traversal outside pack root/i,
    );

    // 3. "." root self-reference in skillsDir
    writeFileSync(
      join(packSrc, "hooman-pack.json"),
      JSON.stringify({
        name: "evil",
        version: "1.0.0",
        skillsDir: ".",
      }),
    );
    expect(() => installPack(packSrc, target)).toThrow(/outside pack root/i);

    // 4. Symlink inside pack escaping packRoot (best-effort if OS permits creating symlinks without elevation)
    const symDir = join(packSrc, "skills");
    mkdirSync(symDir, { recursive: true });
    let createdSymlink = false;
    try {
      symlinkSync(outsideSecret, join(symDir, "linked.md"));
      createdSymlink = true;
    } catch {
      // Windows without Developer Mode may block unprivileged file symlinks.
    }
    if (createdSymlink) {
      writeFileSync(
        join(packSrc, "hooman-pack.json"),
        JSON.stringify({
          name: "evil-symlink",
          version: "1.0.0",
          skillsDir: "skills",
        }),
      );
      expect(() => installPack(packSrc, target)).toThrow(/symbolic link/i);
    }
  });

  it("protects pre-existing .hooman/policy.json & hooks.json from silent clobbering, supports --merge/--overwrite, and scopes SHA-256 digests strictly to pack-owned files", () => {
    const dir = makeTempDir("hooman-pack-scoped-");
    const packSrc = join(dir, "org-pack");
    const target = join(dir, "workspace");

    // Pre-populate workspace with an unrelated project skill and pre-existing project policy.json & hooks.json!
    mkdirSync(join(target, ".hooman", "skills", "local-custom"), {
      recursive: true,
    });
    writeFileSync(
      join(target, ".hooman", "skills", "local-custom", "SKILL.md"),
      "---\nname: local-custom\ndescription: local skill\n---\nLocal instructions v1",
    );
    writeFileSync(
      join(target, ".hooman", "policy.json"),
      JSON.stringify({
        deny: [{ tool: "shell", pattern: "*rm -rf /*", reason: "Local rule" }],
      }),
    );
    writeFileSync(
      join(target, ".hooman", "hooks.json"),
      JSON.stringify({
        PreToolUse: [{ id: "local-hook", command: "echo local" }],
      }),
    );

    // Build pack with its own skill + policy + hooks
    mkdirSync(join(packSrc, "skills", "pack-skill"), { recursive: true });
    writeFileSync(
      join(packSrc, "skills", "pack-skill", "SKILL.md"),
      "---\nname: pack-skill\ndescription: pack skill\n---\nPack instructions v1",
    );
    writeFileSync(
      join(packSrc, "policy.json"),
      JSON.stringify({
        requireApproval: [{ tool: "shell", pattern: "git push*" }],
      }),
    );
    writeFileSync(
      join(packSrc, "hooks.json"),
      JSON.stringify({
        Stop: [{ id: "pack-stop", command: "npm test" }],
      }),
    );
    writeFileSync(
      join(packSrc, "hooman-pack.json"),
      JSON.stringify({
        name: "org-standard",
        version: "1.0.0",
        skillsDir: "skills",
        policyFile: "policy.json",
        hooksFile: "hooks.json",
      }),
    );

    // 1. Default install MUST refuse to clobber existing policy.json / hooks.json!
    expect(() => installPack(packSrc, target)).toThrow(
      /Refusing to clobber existing \.hooman\/policy\.json/,
    );
    // And atomic pre-flight ensured pack-skill was NOT partially copied!
    expect(
      existsSync(join(target, ".hooman", "skills", "pack-skill", "SKILL.md")),
    ).toBe(false);

    // 2. Installing with { merge: true } preserves local rules AND adds pack rules!
    const entry = installPack(packSrc, target, { merge: true });
    expect(entry.name).toBe("org-standard");
    expect(listInstalledPacks(target)).toHaveLength(1);

    // Scoped installedFiles MUST NOT include unrelated `.hooman/skills/local-custom/SKILL.md`!
    expect(entry.installedFiles).toEqual([
      ".hooman/hooks.json",
      ".hooman/policy.json",
      ".hooman/skills/pack-skill/SKILL.md",
    ]);

    const mergedPolicy = JSON.parse(
      readFileSync(join(target, ".hooman", "policy.json"), "utf8"),
    ) as { deny?: unknown[]; requireApproval?: unknown[] };
    expect(mergedPolicy.deny).toHaveLength(1);
    expect(mergedPolicy.requireApproval).toHaveLength(1);

    const mergedHooks = JSON.parse(
      readFileSync(join(target, ".hooman", "hooks.json"), "utf8"),
    ) as { PreToolUse?: unknown[]; Stop?: unknown[] };
    expect(mergedHooks.PreToolUse).toHaveLength(1);
    expect(mergedHooks.Stop).toHaveLength(1);

    // Editing the unrelated local skill MUST NOT break verifyInstalledPacks!
    writeFileSync(
      join(target, ".hooman", "skills", "local-custom", "SKILL.md"),
      "---\nname: local-custom\ndescription: local skill\n---\nEdited locally v2!",
    );
    expect(verifyInstalledPacks(target)).toEqual([
      { name: "org-standard", ok: true },
    ]);

    // Merged install MUST report up_to_date immediately (comparing sourceDigest, not merged file digest)!
    expect(
      checkPackFreshness({ cwd: target }).find((p) => p.id === "org-standard")
        ?.status,
    ).toBe("up_to_date");

    // Bumping org-standard to 1.1.0 MUST NOT silently wipe pre-existing local policy rules if autoSync runs without merge/overwrite!
    writeFileSync(
      join(packSrc, "hooman-pack.json"),
      JSON.stringify({
        name: "org-standard",
        version: "1.1.0",
        skillsDir: "skills",
        policyFile: "policy.json",
        hooksFile: "hooks.json",
      }),
    );
    expect(
      checkPackFreshness({ cwd: target }).find((p) => p.id === "org-standard")
        ?.status,
    ).toBe("update_available");

    const blockedSync = autoSyncInstalledPacks({ cwd: target, apply: true });
    expect(blockedSync.failed.map((f) => f.id)).toContain("org-standard");
    const policyStillIntact = JSON.parse(
      readFileSync(join(target, ".hooman", "policy.json"), "utf8"),
    ) as { deny?: unknown[]; requireApproval?: unknown[] };
    expect(policyStillIntact.deny).toHaveLength(1);

    // Passing merge: true upgrades org-standard to 1.1.0 while preserving local deny rule!
    const mergedSync = autoSyncInstalledPacks({
      cwd: target,
      apply: true,
      merge: true,
    });
    expect(mergedSync.updated.map((u) => `${u.id}@${u.newVersion}`)).toContain(
      "org-standard@1.1.0",
    );
    const policyAfterMergedUpgrade = JSON.parse(
      readFileSync(join(target, ".hooman", "policy.json"), "utf8"),
    ) as { deny?: unknown[]; requireApproval?: unknown[] };
    expect(policyAfterMergedUpgrade.deny).toHaveLength(1);
    expect(policyAfterMergedUpgrade.requireApproval).toHaveLength(1);

    // Rejects database URL credentials in mcpTemplate too
    const leakyPack = join(dir, "leaky-mcp-pack");
    mkdirSync(leakyPack, { recursive: true });
    writeFileSync(
      join(leakyPack, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          db: {
            command: "npx",
            env: {
              DATABASE_URL: [
                "postgres://",
                "admin:supersecret",
                "@db.acme.io:5432/prod",
              ].join(""),
            },
          },
        },
      }),
    );
    writeFileSync(
      join(leakyPack, "hooman-pack.json"),
      JSON.stringify({
        name: "leaky-mcp",
        version: "1.0.0",
        mcpTemplate: "mcp.json",
      }),
    );
    expect(() => installPack(leakyPack, target)).toThrow(
      /hardcoded credential/i,
    );

    // 3. Test pack freshness & auto-update on a clean skills-only pack alongside unrelated skills!
    const skillsOnlySrc = join(dir, "skills-pack");
    mkdirSync(join(skillsOnlySrc, "skills", "audit"), { recursive: true });
    writeFileSync(
      join(skillsOnlySrc, "skills", "audit", "SKILL.md"),
      "---\nname: audit\ndescription: audit\n---\nv1",
    );
    writeFileSync(
      join(skillsOnlySrc, "hooman-pack.json"),
      JSON.stringify({
        name: "skills-pack",
        version: "1.0.0",
        skillsDir: "skills",
      }),
    );

    installPack(skillsOnlySrc, target);
    const freshBefore = checkPackFreshness({ cwd: target }).find(
      (p) => p.id === "skills-pack",
    );
    expect(freshBefore?.status).toBe("up_to_date");

    // Bump pack source to 1.1.0 -> checkPackFreshness detects update_available -> autoSync upgrades cleanly!
    writeFileSync(
      join(skillsOnlySrc, "skills", "audit", "SKILL.md"),
      "---\nname: audit\ndescription: audit\n---\nv2",
    );
    writeFileSync(
      join(skillsOnlySrc, "hooman-pack.json"),
      JSON.stringify({
        name: "skills-pack",
        version: "1.1.0",
        skillsDir: "skills",
      }),
    );
    expect(
      checkPackFreshness({ cwd: target }).find((p) => p.id === "skills-pack")
        ?.status,
    ).toBe("update_available");

    const synced = autoSyncInstalledPacks({ cwd: target, apply: true });
    expect(synced.updated.map((u) => `${u.id}@${u.newVersion}`)).toContain(
      "skills-pack@1.1.0",
    );
    expect(readPacksLock(target).packs["skills-pack"]?.version).toBe("1.1.0");
  });
});
