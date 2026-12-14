import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, tool } from "@strands-agents/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  authorizeAction,
  BudgetCircuitBreaker,
  createGovernancePlugin,
  ExecutionLedger,
  hasPermission,
  ORG_ROLES,
  RBAC_ACTIONS,
  resolveActorRole,
  sanitizeChildEnv,
  type OrgRole,
  type RbacAction,
} from "../src/core/governance/index.js";
import { buildShellChildEnv } from "../src/core/shell/index.js";
import { Config } from "../src/core/config.js";
import {
  createSubagentRegistry,
  createSubagentTools,
  LAUNCH_SUBAGENTS_PARALLEL_TOOL_NAME,
} from "../src/core/subagents/index.js";
import { emitSubagentUsage } from "../src/core/subagents/usage.js";
import {
  computeUsageCostUsd,
  type ResolvedLlmMetadata,
} from "../src/core/utils/metadata.js";
import { markTotalInclusiveInputUsage } from "../src/core/utils/usage.js";
import { ScriptedTestModel } from "./helpers/scripted-model.js";

const tempDirs: string[] = [];
const originalDailyBudget = process.env.HOOMAN_DAILY_BUDGET_USD;

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (originalDailyBudget === undefined) {
    delete process.env.HOOMAN_DAILY_BUDGET_USD;
  } else {
    process.env.HOOMAN_DAILY_BUDGET_USD = originalDailyBudget;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("enterprise governance: ExecutionLedger, real v1.63.3 costUsd, BudgetCircuitBreaker & RBAC", () => {
  it("configures SQLite busy_timeout=5000, records events, aggregates daily spend, and trips circuit breakers at 80% / 100%", () => {
    const dir = createTempDir("hooman-ledger-");
    const dbPath = join(dir, "ledger.sqlite");
    const ledger = new ExecutionLedger(dbPath);
    try {
      expect(ledger.getBusyTimeoutMs()).toBe(5000);

      const today = new Date().toISOString().slice(0, 10);
      ledger.record({
        profileId: "ops",
        actor: "alice",
        eventType: "usage",
        inputTokens: 1000,
        outputTokens: 500,
        costUsd: 4.0,
      });

      const breaker = new BudgetCircuitBreaker(ledger);
      expect(
        breaker.checkDailyBudget({
          capUsd: 10,
          profileId: "ops",
          datePrefix: today,
        }).status,
      ).toBe("ok");

      ledger.record({
        profileId: "ops",
        actor: "alice",
        eventType: "usage",
        costUsd: 4.5,
      });
      expect(
        breaker.checkDailyBudget({
          capUsd: 10,
          profileId: "ops",
          datePrefix: today,
        }).status,
      ).toBe("warning");

      ledger.record({
        profileId: "ops",
        actor: "alice",
        eventType: "usage",
        costUsd: 2.0,
      });
      expect(
        breaker.checkDailyBudget({
          capUsd: 10,
          profileId: "ops",
          datePrefix: today,
        }).status,
      ).toBe("exceeded");
    } finally {
      ledger.close();
    }
  });

  it("wires real v1.63.3 computeUsageCostUsd (including cache tiers & subagents) into GovernancePlugin and enforces HOOMAN_DAILY_BUDGET_USD", async () => {
    const dir = createTempDir("hooman-gov-plugin-");
    const dbPath = join(dir, "live-ledger.sqlite");
    process.env.HOOMAN_DAILY_BUDGET_USD = "1.00";

    const metadata: ResolvedLlmMetadata = {
      name: "claude-sonnet-4-6",
      context: 200_000,
      costs: {
        inputPerM: 3,
        cacheReadPerM: 0.3,
        cacheWritePerM: 3.75,
        outputPerM: 15,
      },
      modality: {
        text: true,
        image: true,
        pdf: true,
        audio: false,
        video: false,
      },
    };

    // Turn 1: 100k input ($0.30) + 100k cache read ($0.03) + 40k output ($0.60) = $0.93
    const expectedTurn1Cost = computeUsageCostUsd(
      {
        inputTokens: 100_000,
        cacheReadInputTokens: 100_000,
        outputTokens: 40_000,
      },
      metadata.costs!,
    );
    expect(expectedTurn1Cost).toBeCloseTo(0.93, 6);

    const pingTool = tool({
      name: "ping",
      description: "ping",
      inputSchema: z.object({}),
      callback: () => "pong",
    });

    // Test total-inclusive model accounting too: 200k total input where 100k is cacheRead -> 100k uncached + 100k cacheRead!
    const model = new ScriptedTestModel([
      {
        toolCall: { name: "ping", input: {} },
        usage: {
          inputTokens: 100_000,
          cacheReadInputTokens: 50_000,
          outputTokens: 20_000,
        },
      },
      {
        text: "Turn 1 complete",
        usage: {
          inputTokens: 100_000,
          cacheReadInputTokens: 50_000,
          outputTokens: 20_000,
        },
      },
      {
        text: "Turn 2 should never run",
        usage: { inputTokens: 1_000, outputTokens: 1_000 },
      },
    ]);
    markTotalInclusiveInputUsage(model);
    // With total-inclusive subtraction:
    // raw accumulatedUsage: inputTokens=200k, cacheReadInputTokens=100k, outputTokens=40k
    // toAdditiveUsage subtracts 100k cacheRead -> uncached input=100k, cacheRead=100k, output=40k -> exact $0.93!

    const agent = new Agent({
      model,
      appState: { sessionId: "sess-budget-1", userId: "declan" },
      tools: [pingTool],
      plugins: [
        createGovernancePlugin({
          dbPath,
          resolveMetadata: () => metadata,
        }),
      ],
      printer: false,
    });

    await agent.invoke("run turn 1");

    // Also emit subagent usage ($0.10: 20k output at $5/M) pushing daily spend from $0.93 -> $1.03 (>= $1.00 cap)!
    await emitSubagentUsage(agent, {
      kind: "research",
      modelName: "haiku-fast",
      usage: { inputTokens: 0, outputTokens: 20_000, totalTokens: 20_000 },
      metadata: {
        ...metadata,
        name: "haiku-fast",
        costs: { inputPerM: 1, outputPerM: 5 },
      },
    });

    const checkLedger = new ExecutionLedger(dbPath);
    try {
      const spend = checkLedger.spendForDay({ actor: "declan" });
      expect(spend.costUsd).toBeCloseTo(1.03, 5);
      const usageRows = checkLedger.query({ eventType: "usage" });
      expect(usageRows).toHaveLength(2);
    } finally {
      checkLedger.close();
    }

    // Turn 2 must halt in BeforeInvocationEvent before calling the model again!
    const callsBeforeTurn2 = model.callCount;
    await expect(agent.invoke("run turn 2")).rejects.toThrow(
      /Daily budget cap exceeded/,
    );
    expect(model.callCount).toBe(callsBeforeTurn2);

    // Opening a brand-new session with a DIFFERENT sessionId/userId (as in ACP/daemon)
    // MUST NOT reset or bypass HOOMAN_DAILY_BUDGET_USD!
    const secondSessionModel = new ScriptedTestModel([
      { text: "New session should also be halted" },
    ]);
    const secondSessionAgent = new Agent({
      model: secondSessionModel,
      appState: { sessionId: "sess-budget-2", userId: "ephemeral-session-2" },
      plugins: [
        createGovernancePlugin({
          dbPath,
          resolveMetadata: () => metadata,
        }),
      ],
      printer: false,
    });
    await expect(
      secondSessionAgent.invoke("try bypassing budget in new session"),
    ).rejects.toThrow(/Daily budget cap exceeded/);
    expect(secondSessionModel.callCount).toBe(0);

    const verifyHalt = new ExecutionLedger(dbPath);
    try {
      const halts = verifyHalt.query({ eventType: "budget_halt" });
      expect(halts).toHaveLength(2);
    } finally {
      verifyHalt.close();
    }

    // Mid-turn parallel subagent fan-out MUST abort remaining queued tasks once daily cap is crossed!
    const fanoutDbPath = join(dir, "fanout-ledger.sqlite");
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        name: "Hooman",
        providers: [{ name: "openai", provider: "openai", options: {} }],
        llms: [
          {
            name: "sonnet",
            provider: "openai",
            options: { model: "claude-sonnet-4-6" },
            default: true,
          },
        ],
      }),
    );
    const cfg = new Config(cfgPath);
    const subRegistry = createSubagentRegistry(cfg, {
      knownTools: [],
      userAgentsDir: join(dir, "no-u"),
      projectAgentsDir: join(dir, "no-p"),
    });
    let spawnedChildModels = 0;
    const subTools = createSubagentTools({
      parent: "Hooman",
      registry: subRegistry,
      tools: [],
      modelNames: ["sonnet"],
      createModel: () => {
        spawnedChildModels++;
        // Each subagent spends 80k output tokens at $15/M = $1.20 (> $1.00 cap)!
        return new ScriptedTestModel([
          {
            text: `subagent-${spawnedChildModels}`,
            usage: { inputTokens: 0, outputTokens: 80_000 },
          },
        ]);
      },
      resolveModality: async () => null,
      resolveMetadata: async () => metadata,
    });
    const parallelTool = subTools.find(
      (t) => t.name === LAUNCH_SUBAGENTS_PARALLEL_TOOL_NAME,
    )!;
    const parentAgent = new Agent({
      model: new ScriptedTestModel([{ text: "parent" }]),
      appState: { sessionId: "fanout-sess", userId: "declan" },
      plugins: [
        createGovernancePlugin({
          dbPath: fanoutDbPath,
          dailyBudgetUsd: 1.0,
          resolveMetadata: () => metadata,
        }),
      ],
      tools: [parallelTool],
      printer: false,
    });
    await parentAgent.initialize();

    const fanoutResult = String(
      await parallelTool.invoke(
        {
          maxConcurrency: 1,
          tasks: [
            { kind: "research", query: "Task 1 ($1.20)" },
            { kind: "research", query: "Task 2 (should halt)" },
            { kind: "research", query: "Task 3 (should halt)" },
          ],
        },
        { agent: parentAgent } as never,
      ),
    );
    // Task 1 ran and crossed $1.00; Tasks 2 & 3 aborted BEFORE creating/calling child models!
    expect(spawnedChildModels).toBe(1);
    expect(fanoutResult).toContain("Task 2 (research) — failed");
    expect(fanoutResult).toContain("Daily budget cap exceeded");
  });

  it("enforces RBAC role matrix, people.json resolution, and child shell secret sanitization", () => {
    const expected: Record<OrgRole, readonly RbacAction[]> = {
      viewer: ["view_ledger", "read_knowledge"],
      operator: [
        "view_ledger",
        "read_knowledge",
        "invoke_profile",
        "run_workflow",
      ],
      approver: [
        "view_ledger",
        "read_knowledge",
        "invoke_profile",
        "run_workflow",
        "approve_tool",
      ],
      admin: [...RBAC_ACTIONS],
    };

    for (const role of ORG_ROLES) {
      for (const action of RBAC_ACTIONS) {
        expect(hasPermission(role, action)).toBe(
          expected[role].includes(action),
        );
      }
    }

    const dir = createTempDir("hooman-rbac-");
    // Without people.json, defaults to defaultRole ("admin").
    expect(resolveActorRole({ actor: "local", cwd: dir })).toBe("admin");

    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify({
        members: [
          {
            id: "ops@acme.com",
            name: "Ops",
            role: "operator",
            channelIds: ["U123SLACK"],
            scopes: ["operator"],
          },
        ],
      }),
    );

    // With people.json present, unknown actors default conservatively to "viewer".
    expect(resolveActorRole({ actor: "stranger@acme.com", cwd: dir })).toBe(
      "viewer",
    );
    expect(resolveActorRole({ actor: "U123SLACK", cwd: dir })).toBe("operator");
    expect(
      authorizeAction({
        actor: "stranger@acme.com",
        action: "manage_policy",
        cwd: dir,
      }).allowed,
    ).toBe(false);

    const clean = sanitizeChildEnv(
      {
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "secret-1",
        HOOMAN_HOME: "/home/user/.hooman",
        STRIPE_SECRET: ["sk_live_", "abc"].join(""),
        ALLOWED_TOKEN: "ok",
      },
      ["ALLOWED_TOKEN"],
    );
    expect(clean.PATH).toBe("/usr/bin");
    expect(clean.ALLOWED_TOKEN).toBe("ok");
    expect(clean.ANTHROPIC_API_KEY).toBeUndefined();
    expect(clean.HOOMAN_HOME).toBeUndefined();
    expect(clean.STRIPE_SECRET).toBeUndefined();

    const shellEnv = buildShellChildEnv({
      PATH: "/usr/bin",
      OPENAI_API_KEY: ["sk-", "secret"].join(""),
    });
    expect(shellEnv.OPENAI_API_KEY).toBeUndefined();
  });
});
