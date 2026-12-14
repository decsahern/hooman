import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Command } from "commander";
import { registerHarnessCommands } from "../src/cli/harness-commands.js";
import { KnowledgeStore } from "../src/core/knowledge/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("modular Slice 1 CLI seam (knowledge, pack, hooks, policy)", () => {
  it("registers knowledge, pack, hooks, and policy command trees cleanly on Commander", () => {
    const program = new Command().name("hooman");
    registerHarnessCommands(program, {
      finalizeExit: () => {},
      redirectLogs: () => {},
    });

    const topNames = program.commands.map((c) => c.name());
    expect(topNames).toEqual([
      "knowledge",
      "pack",
      "hooks",
      "policy",
      "sync",
      "workflow",
      "approvals",
      "cockpit",
      "kpi",
    ]);

    const subcommands = Object.fromEntries(
      program.commands.map((c) => [
        c.name(),
        c.commands.map((sub) => sub.name()),
      ]),
    );
    expect(subcommands.knowledge).toEqual(["search", "sync", "mcp"]);
    expect(subcommands.pack).toEqual(["install", "list", "verify", "check"]);
    expect(subcommands.hooks).toEqual(["trust", "install-git", "scan-staged"]);
    expect(subcommands.policy).toEqual(["inspect", "validate", "check"]);
    expect(subcommands.sync).toEqual(["harvest", "status"]);
    expect(subcommands.workflow).toEqual(["list", "run", "runs", "resume"]);
    expect(subcommands.approvals).toEqual(["list", "approve", "reject"]);
    expect(subcommands.cockpit).toEqual([]);
    expect(subcommands.kpi).toEqual(["scorecard", "record", "import-baseline"]);
  });

  it("executes compiled dist/cli.js end-to-end across policy, pack, hooks, and knowledge commands", () => {
    const cliJs = resolve(process.cwd(), "dist", "cli.js");
    const workDir = createTempDir("hooman-cli-e2e-");
    const homeDir = join(workDir, "hooman-home");
    mkdirSync(join(workDir, ".hooman"), { recursive: true });

    const runCli = (args: string[], expectFail = false): string => {
      try {
        return execFileSync(process.execPath, [cliJs, ...args], {
          cwd: workDir,
          encoding: "utf8",
          env: { ...process.env, HOOMAN_HOME: homeDir },
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        if (expectFail) {
          const e = err as { stdout?: string; stderr?: string };
          return (e.stdout ?? "").trim() || (e.stderr ?? "").trim();
        }
        throw err;
      }
    };

    const helpOut = runCli(["--help"]);
    expect(helpOut).toContain("knowledge");
    expect(helpOut).toContain("pack");
    expect(helpOut).toContain("hooks");
    expect(helpOut).toContain("policy");
    expect(helpOut).toContain("sync");
    expect(helpOut).toContain("workflow");
    expect(helpOut).toContain("approvals");
    expect(helpOut).toContain("cockpit");
    expect(helpOut).toContain("kpi");

    // 1. policy validate & policy check
    writeFileSync(
      join(workDir, ".hooman", "policy.json"),
      JSON.stringify({
        deny: [{ tool: "shell", pattern: "*rm -rf*", reason: "Dangerous rm" }],
      }),
    );
    expect(runCli(["policy", "validate"])).toContain("Valid policy file");
    const denyOut = runCli(
      [
        "policy",
        "check",
        "shell",
        "--input",
        '{"command":"rm -rf /tmp/x"}',
        "--json",
      ],
      true,
    );
    expect(JSON.parse(denyOut)).toMatchObject({
      decision: "deny",
      reason: "Dangerous rm",
    });

    // 2. hooks trust
    writeFileSync(
      join(workDir, ".hooman", "hooks.json"),
      JSON.stringify({ Stop: [{ id: "ok", command: "echo ok" }] }),
    );
    expect(runCli(["hooks", "trust"])).toContain("Trusted");

    // 3. pack install + verify + check
    const packDir = join(workDir, "demo-pack");
    mkdirSync(join(packDir, "skills", "hello"), { recursive: true });
    writeFileSync(
      join(packDir, "skills", "hello", "SKILL.md"),
      "---\nname: hello\ndescription: hello\n---\nHi",
    );
    writeFileSync(
      join(packDir, "hooman-pack.json"),
      JSON.stringify({
        name: "demo-pack",
        version: "1.0.0",
        skillsDir: "skills",
      }),
    );
    expect(runCli(["pack", "install", packDir])).toContain(
      'Installed pack "demo-pack@1.0.0"',
    );
    expect(runCli(["pack", "verify"])).toContain("ok\tdemo-pack");
    expect(runCli(["pack", "check"])).toContain("up_to_date\tdemo-pack@1.0.0");

    // 4. knowledge search & ACL-enforced knowledge sync export
    const kb = new KnowledgeStore(
      join(workDir, ".hooman", "knowledge", "project.sqlite"),
    );
    try {
      kb.upsertRecord({
        type: "note",
        title: "Public CLI note",
        compiledTruth: "Visible to all org members.",
        visibility: "org",
      });
      kb.upsertRecord({
        type: "note",
        title: "Restricted CLI note",
        compiledTruth: "Executive eyes only.",
        visibility: "restricted",
        allowedActors: ["exec@acme.com"],
      });
    } finally {
      kb.close();
    }

    const searchOut = JSON.parse(
      runCli(["knowledge", "search", "nonexistent"]),
    );
    expect(searchOut.grounded).toBe(false);

    const exportDir = join(workDir, "exported-vault");
    const exportOut = runCli([
      "knowledge",
      "sync",
      "export",
      exportDir,
      "--actor",
      "intern@acme.com",
      "--role",
      "viewer",
    ]);
    expect(exportOut).toContain("Exported 1 record(s)");
  }, 120_000);
});
