import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createKnowledgeTools,
  extractCrossToolReferences,
  KNOWLEDGE_GRAPH_TOOL_NAME,
  KnowledgeStore,
  type EntityGraphResult,
} from "../src/core/knowledge/index.js";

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

describe("cross-tool knowledge entity graph & ACL-enforced BFS traversal", () => {
  it("extracts emails, domains, ticket keys, issue refs, and handles deterministically without false positives", () => {
    const refs = extractCrossToolReferences(
      "Customer jane@acme.io opened ZD-456 and ENG-42 (linked to org/repo#128 and #99) with @declan. Uses SHA-256 and UTF-8; personal backup jane@gmail.com.",
    );

    expect(refs.emails.sort()).toEqual(["jane@acme.io", "jane@gmail.com"]);
    expect(refs.domains.sort()).toEqual(["acme.io", "gmail.com"]);
    expect(refs.ticketKeys.sort()).toEqual(["ENG-42", "ZD-456"]);
    expect(refs.issueRefs.sort()).toEqual(["#128", "#99"]);
    expect(refs.handles).toEqual(["@declan"]);
  });

  it("auto-links entities across tools, clamps BFS depth to 0..3, and blocks traversal across restricted bridge nodes", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const n0 = store.upsertRecord({
        type: "note",
        title: "Hop 0",
        compiledTruth: "n0",
      });
      const n1 = store.upsertRecord({
        type: "note",
        title: "Hop 1",
        compiledTruth: "n1",
      });
      const n2 = store.upsertRecord({
        type: "note",
        title: "Hop 2",
        compiledTruth: "n2",
      });
      const n3 = store.upsertRecord({
        type: "note",
        title: "Hop 3",
        compiledTruth: "n3",
      });
      const n4 = store.upsertRecord({
        type: "note",
        title: "Hop 4",
        compiledTruth: "n4",
      });

      store.linkRecords({ fromId: n0.id, toId: n1.id, relation: "related_to" });
      store.linkRecords({ fromId: n1.id, toId: n2.id, relation: "related_to" });
      store.linkRecords({ fromId: n2.id, toId: n3.id, relation: "related_to" });
      store.linkRecords({ fromId: n3.id, toId: n4.id, relation: "related_to" });

      expect(
        store.getEntityGraph(n0.id, { depth: 0 }).nodes.map((n) => n.id),
      ).toEqual([n0.id]);
      expect(
        store
          .getEntityGraph(n0.id, { depth: 2 })
          .nodes.map((n) => n.id)
          .sort(),
      ).toEqual([n0.id, n1.id, n2.id].sort());
      expect(
        store
          .getEntityGraph(n0.id, { depth: 10 })
          .nodes.map((n) => n.id)
          .sort(),
      ).toEqual([n0.id, n1.id, n2.id, n3.id].sort());

      // Restricted bridge node must block traversal to downstream public 2-hop neighbors.
      const pubStart = store.upsertRecord({
        type: "note",
        title: "Public start node",
        compiledTruth: "Accessible to everyone.",
        visibility: "org",
      });
      const secretBridge = store.upsertRecord({
        type: "note",
        title: "Restricted executive bridge",
        compiledTruth: "Only visible to executives.",
        visibility: "restricted",
        allowedActors: ["exec@ourco.com"],
      });
      const pubBehindBridge = store.upsertRecord({
        type: "note",
        title: "Public downstream node",
        compiledTruth: "Only connected via restricted bridge.",
        visibility: "org",
      });

      store.linkRecords({
        fromId: pubStart.id,
        toId: secretBridge.id,
        relation: "related_to",
      });
      store.linkRecords({
        fromId: secretBridge.id,
        toId: pubBehindBridge.id,
        relation: "related_to",
      });

      // Both omitted viewer and unprivileged viewer are blocked at secretBridge.
      expect(
        store.getEntityGraph(pubStart.id, { depth: 2 }).nodes.map((n) => n.id),
      ).toEqual([pubStart.id]);
      expect(
        store
          .getEntityGraph(pubStart.id, {
            depth: 2,
            viewer: { actor: "viewer@ourco.com", role: "viewer" },
          })
          .nodes.map((n) => n.id),
      ).toEqual([pubStart.id]);

      const execGraph = store.getEntityGraph(pubStart.id, {
        depth: 2,
        viewer: { actor: "exec@ourco.com", role: "viewer" },
      });
      expect(execGraph.nodes.map((n) => n.id).sort()).toEqual(
        [pubStart.id, secretBridge.id, pubBehindBridge.id].sort(),
      );
      expect(execGraph.edges).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it("auto-links cross-tool company/ticket/DM records and enforces trusted viewer context on knowledge_graph tool", async () => {
    const dir = createTempDir("hooman-graph-tools-");
    const dbPath = join(dir, "graph.sqlite");

    const store = new KnowledgeStore(dbPath);
    try {
      store.upsertRecord({
        scope: "org",
        type: "company",
        title: "Globex Systems",
        compiledTruth: "Account domain globex.io.",
        source: "crm:hubspot",
        visibility: "org",
      });
      store.upsertRecord({
        scope: "org",
        type: "follow_up",
        title: "PROJ-77 Globex onboarding",
        compiledTruth: "Onboarding checklist for globex.io.",
        source: "linear:PROJ-77",
        visibility: "org",
      });
      store.upsertRecord({
        scope: "org",
        type: "note",
        title: "Executive DM on Globex Systems pricing",
        compiledTruth: "Secret floor price for PROJ-77 at globex.io.",
        source: "slack:D99EXEC",
        visibility: "restricted",
        allowedActors: ["cfo@ourco.com"],
      });
    } finally {
      store.close();
    }

    // Unauthenticated toolset fails closed on the restricted DM even if LLM spoofs viewer.
    const unauthTools = createKnowledgeTools({ dbPath, env: {} });
    const unauthGraph = unauthTools.find(
      (t) => t.name === KNOWLEDGE_GRAPH_TOOL_NAME,
    )!;
    const spoofedRaw = await unauthGraph.invoke({
      idOrQuery: "Globex Systems",
      depth: 2,
      viewer: { actor: "cfo@ourco.com", role: "admin", isAdmin: true },
    } as never);
    const spoofedGraph = JSON.parse(String(spoofedRaw)) as EntityGraphResult;
    expect(spoofedGraph.nodes.map((n) => n.title).sort()).toEqual([
      "Globex Systems",
      "PROJ-77 Globex onboarding",
    ]);

    // Trusted host viewer context for CFO sees all 3 linked nodes.
    const cfoTools = createKnowledgeTools({
      dbPath,
      viewer: { actor: "CFO@ourco.com", role: "viewer" },
    });
    const cfoGraphTool = cfoTools.find(
      (t) => t.name === KNOWLEDGE_GRAPH_TOOL_NAME,
    )!;
    const cfoRaw = await cfoGraphTool.invoke({
      idOrQuery: "Globex Systems",
      depth: 2,
    });
    const cfoGraph = JSON.parse(String(cfoRaw)) as EntityGraphResult;
    expect(cfoGraph.nodes.map((n) => n.title).sort()).toEqual([
      "Executive DM on Globex Systems pricing",
      "Globex Systems",
      "PROJ-77 Globex onboarding",
    ]);
  });
});
