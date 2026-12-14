import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeTextEmbedding,
  KnowledgeStore,
  setEmbeddingProvider,
} from "../src/core/knowledge/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
}

afterEach(() => {
  setEmbeddingProvider(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("compounding organizational knowledge brain", () => {
  it("configures SQLite busy_timeout=5000 and avoids per-call DDL contention on reopen", () => {
    const dir = createTempDir("hooman-kb-sqlite-");
    const dbPath = join(dir, "knowledge.sqlite");

    const store1 = new KnowledgeStore(dbPath);
    const store2 = new KnowledgeStore(dbPath);
    try {
      expect(store1.getBusyTimeoutMs()).toBe(5000);
      expect(store2.getBusyTimeoutMs()).toBe(5000);

      store1.upsertRecord({
        scope: "project",
        type: "decision",
        title: "Use Node 24 SQLite",
        compiledTruth: "KnowledgeStore runs with busy_timeout 5000ms.",
      });

      // Concurrent reader sees committed WAL row without DDL lock contention.
      const res = store2.search("busy_timeout 5000ms");
      expect(res.grounded).toBe(true);
      expect(res.hits).toHaveLength(1);
    } finally {
      store2.close();
      store1.close();
    }
  });

  it("tracks compiled truth + timeline events and supersedes stale decisions with authority weight", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const oldDecision = store.upsertRecord({
        scope: "org",
        type: "decision",
        title: "Pricing tier limits",
        compiledTruth: "Pro plan includes 100 active links.",
        authority: "member",
        source: "slack:#pricing",
        actor: "member-1",
        tags: ["pricing", "pro"],
      });

      const newDecision = store.upsertRecord({
        scope: "org",
        type: "decision",
        title: "Pricing tier limits (updated)",
        compiledTruth: "Pro plan includes 500 active links effective Dec 2026.",
        authority: "owner",
        supersedesId: oldDecision.id,
        source: "decision:owner-confirmed",
        actor: "declan",
        tags: ["pricing", "pro"],
      });

      const oldEntity = store.getEntityWithTimeline(oldDecision.id);
      expect(oldEntity?.record.status).toBe("superseded");
      expect(oldEntity?.timeline.map((e) => e.eventType)).toEqual([
        "created",
        "superseded",
      ]);

      const searchRes = store.search("Pro plan active links");
      expect(searchRes.grounded).toBe(true);
      expect(searchRes.hits).toHaveLength(1);
      expect(searchRes.hits[0]?.record.id).toBe(newDecision.id);
      expect(searchRes.hits[0]?.citation.authority).toBe("owner");
    } finally {
      store.close();
    }
  });

  it("supports the flag-wrong -> owner-confirm correction loop and returns ungrounded when nothing matches", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const wrong = store.upsertRecord({
        scope: "org",
        type: "company",
        title: "Refund policy",
        compiledTruth: "Refunds are processed within 30 days.",
        authority: "inferred",
        source: "old-doc",
      });

      const flagged = store.flagWrong(
        wrong.id,
        "support-lead",
        "Policy changed to 14 days",
      );
      expect(flagged?.status).toBe("candidate");

      const corrected = store.confirmCorrection({
        recordId: wrong.id,
        correctedTruth: "Refunds are processed within 14 business days.",
        actor: "owner",
      });
      expect(corrected.status).toBe("confirmed");
      expect(corrected.authority).toBe("owner");
      expect(store.getRecord(wrong.id)?.status).toBe("superseded");

      const res = store.search("Refund policy");
      expect(res.grounded).toBe(true);
      expect(res.hits[0]?.record.id).toBe(corrected.id);

      const ungrounded = store.search("mars colony orbital elevator");
      expect(ungrounded.grounded).toBe(false);
      expect(ungrounded.hits).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("prevents 128-dim FNV-1a 3-gram hash collisions from returning false-positive grounded:true unless a real semantic EmbeddingProvider is configured", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const storedText =
        "ternationalization configuration orchestration authorization";
      const collidingQuery =
        "constitutionalization rationalization institutionalization";

      // Verify these two completely distinct strings share character 3-grams
      // ("tion", "iona", "onal", "nali", "aliz", "liza", "izat", "zati", "atio")
      // producing cosine similarity well above 0.3 in the 128-dim FNV-1a hash,
      // while sharing zero words or full-query substrings.
      const vecA = computeTextEmbedding(`System note ${storedText} `);
      const vecB = computeTextEmbedding(collidingQuery);
      expect(cosine(vecA, vecB)).toBeGreaterThan(0.35);

      store.upsertRecord({
        scope: "project",
        type: "note",
        title: "System note",
        compiledTruth: storedText,
      });

      // Without a custom semantic EmbeddingProvider, FTS5 and substring match are
      // empty so FNV-1a 3-gram collision MUST NOT return grounded: true!
      const defaultRes = store.search(collidingQuery);
      expect(defaultRes.grounded).toBe(false);
      expect(defaultRes.hits).toHaveLength(0);

      // When a real semantic EmbeddingProvider is configured, semantic-only vector
      // similarity DOES return grounded hits even without lexical token overlap.
      setEmbeddingProvider((text) => {
        const lower = text.toLowerCase();
        if (lower.includes("automobile") || lower.includes("car")) {
          return [1, 0, 0, 0];
        }
        return [0, 1, 0, 0];
      });

      const semanticStore = new KnowledgeStore(":memory:");
      try {
        const semanticRecord = semanticStore.upsertRecord({
          scope: "project",
          type: "note",
          title: "Fleet guidance",
          compiledTruth: "Every company automobile receives winter tires.",
        });
        const semanticRes = semanticStore.search("electric car maintenance");
        expect(semanticRes.grounded).toBe(true);
        expect(semanticRes.hits[0]?.record.id).toBe(semanticRecord.id);
      } finally {
        semanticStore.close();
      }
    } finally {
      store.close();
    }
  });
});
