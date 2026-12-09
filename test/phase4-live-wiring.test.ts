import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Config } from "../src/core/config.js";
import {
  createGovernancePlugin,
  ExecutionLedger,
} from "../src/core/governance/index.js";
import {
  computeTextEmbedding,
  KnowledgeStore,
} from "../src/core/knowledge/index.js";
import { createSubagentRegistry } from "../src/core/subagents/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("phase 4 live runtime wiring", () => {
  it("computes normalized deterministic embeddings and attaches them automatically on KnowledgeStore upsert", () => {
    const vec = computeTextEmbedding("enterprise billing migration SLA");
    expect(vec.length).toBe(128);
    const norm = Math.sqrt(vec.reduce((sum, x) => sum + x * x, 0));
    expect(norm).toBeCloseTo(1, 2);

    const store = new KnowledgeStore(":memory:");
    try {
      const saved = store.upsertRecord({
        scope: "org",
        type: "decision",
        title: "Enterprise billing SLA",
        compiledTruth: "Enterprise invoices have net-30 payment terms.",
        authority: "owner",
        source: "finance",
      });
      expect(saved.embedding?.length).toBe(128);

      const res = store.search("net-30 enterprise invoice terms");
      expect(res.grounded).toBe(true);
      expect(res.hits[0]?.record.id).toBe(saved.id);
    } finally {
      store.close();
    }
  });

  it("parses isolation: worktree from custom Markdown subagents", () => {
    const dir = mkdtempSync(join(tmpdir(), "hooman-wt-sub-"));
    tempDirs.push(dir);
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        name: "Hooman",
        providers: [
          { name: "openai", provider: "openai", options: { apiKey: "k" } },
        ],
        llms: [
          {
            name: "default",
            provider: "openai",
            options: { model: "gpt-4.1" },
            default: true,
          },
        ],
      }),
    );
    const agentsDir = join(dir, "agents");
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(
      join(agentsDir, "worker.md"),
      `---
id: wt-worker
description: Isolated coding worker
readOnly: false
isolation: worktree
---
Fix bugs safely.`,
    );

    const cfg = new Config(cfgPath);
    const registry = createSubagentRegistry(cfg, {
      userAgentsDir: join(dir, "none"),
      projectAgentsDir: agentsDir,
    });
    expect(registry.byId.get("wt-worker")?.isolation).toBe("worktree");
  });

  it("enforces daily budget circuit breaker inside governance plugin BeforeInvocation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hooman-gov-plugin-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "ledger.sqlite");
    const ledger = new ExecutionLedger(dbPath);
    ledger.record({
      profileId: "exec",
      actor: "alice",
      eventType: "usage",
      costUsd: 5.5,
    });
    ledger.close();

    const plugin = createGovernancePlugin({
      dbPath,
      dailyBudgetUsd: 5.0,
      profileId: "exec",
    });

    const handlers: Array<(ev: unknown) => unknown> = [];
    const fakeAgent = {
      appState: {
        get: (key: string) => (key === "userId" ? "alice" : "sess-1"),
        set: () => {},
      },
      addHook: (_eventClass: unknown, fn: (ev: unknown) => unknown) => {
        handlers.push(fn);
      },
    };
    plugin.initAgent(fakeAgent as never);

    expect(handlers.length).toBeGreaterThanOrEqual(1);
    expect(() => handlers[0]!({ agent: fakeAgent })).toThrow(
      /Daily budget cap exceeded/,
    );
  });
});
