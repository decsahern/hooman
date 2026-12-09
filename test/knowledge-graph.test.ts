import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  KnowledgeStore,
  createKnowledgeTools,
  extractCrossToolReferences,
  KNOWLEDGE_GRAPH_TOOL_NAME,
  type EntityGraphResult,
  type KnowledgeViewerContext,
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

describe("universal cross-tool knowledge graph", () => {
  it("extracts emails, ticket keys, issue refs, domains, and @handles deterministically without false positives", () => {
    const refs = extractCrossToolReferences(
      [
        "Escalation from Jane.Doe@Acme.com regarding PROJ-123 and ZD-456.",
        "See PR #789 and acme/platform#42; check https://status.acme.com/outage#999 and acme.io.",
        "CC @ae-lead and @sarah.chen (also check UTF-8 encoding in src/store.ts and package.json).",
      ].join(" "),
    );

    expect(refs.emails).toEqual(["jane.doe@acme.com"]);
    expect(refs.ticketKeys).toEqual(["PROJ-123", "ZD-456"]);
    expect(refs.issueRefs).toEqual(["#789", "#42"]);
    expect(refs.domains).toEqual(
      expect.arrayContaining(["acme.com", "status.acme.com", "acme.io"]),
    );
    expect(refs.domains).not.toContain("store.ts");
    expect(refs.domains).not.toContain("package.json");
    expect(refs.handles).toEqual(["@ae-lead", "@sarah.chen"]);
    expect(refs.handles).not.toContain("@acme.com");
  });

  it("supports idempotent explicit linkRecords across relation types and rejects self-links", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const bug = store.upsertRecord({
        scope: "project",
        type: "follow_up",
        title: "SSO login timeout",
        compiledTruth: "SAML callback times out after 10s.",
        source: "linear:ENG-10",
      });
      const pr = store.upsertRecord({
        scope: "project",
        type: "note",
        title: "Increase SAML timeout",
        compiledTruth: "Raises callback timeout to 30s with retry.",
        source: "github:pr-55",
      });

      const first = store.linkRecords({
        fromId: pr.id,
        toId: bug.id,
        relation: "resolves",
        weight: 0.9,
        evidence: "Merged fix commit",
      });
      expect(first.fromId).toBe(pr.id);
      expect(first.toId).toBe(bug.id);
      expect(first.relation).toBe("resolves");
      expect(first.weight).toBe(0.9);
      expect(first.evidence).toBe("Merged fix commit");

      // Idempotent upsert preserves edge ID and updates weight/evidence.
      const updated = store.linkRecords({
        fromId: pr.id,
        toId: bug.id,
        relation: "resolves",
        weight: 1.0,
        evidence: "Verified in production",
      });
      expect(updated.id).toBe(first.id);
      expect(updated.createdAt).toBe(first.createdAt);
      expect(updated.weight).toBe(1.0);
      expect(updated.evidence).toBe("Verified in production");

      // Distinct relation between same endpoints creates a separate edge.
      const secondRel = store.linkRecords({
        fromId: pr.id,
        toId: bug.id,
        relation: "mentions",
        weight: 0.6,
      });
      expect(secondRel.id).not.toBe(first.id);

      // Self-links are rejected.
      expect(() =>
        store.linkRecords({
          fromId: bug.id,
          toId: bug.id,
          relation: "related_to",
        }),
      ).toThrow(/itself/i);
    } finally {
      store.close();
    }
  });

  it("auto-links cross-tool records (Company, Zendesk, Gmail, restricted Slack DM, CRM Deal) and enforces strict ACL redaction", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const company = store.upsertRecord({
        scope: "org",
        type: "company",
        slug: "company:acme-corp",
        title: "Acme Corp",
        compiledTruth:
          "Enterprise customer on acme.com. Primary contact jane@acme.com.",
        authority: "owner",
        source: "crm:hubspot",
        visibility: "org",
      });

      const zendeskTicket = store.upsertRecord({
        scope: "org",
        type: "follow_up",
        slug: "follow_up:zd-456",
        title: "ZD-456 SSO outage",
        compiledTruth:
          "Customer jane@acme.com reported SSO outage on acme.com tenant.",
        authority: "member",
        source: "zendesk:ticket-456",
        visibility: "org",
      });

      const gmailThread = store.upsertRecord({
        scope: "org",
        type: "note",
        slug: "note:gmail-zd-456",
        title: "Re: ZD-456 urgent escalation",
        compiledTruth:
          "Email from jane@acme.com asking for priority resolution on ZD-456.",
        authority: "member",
        source: "gmail:thread-901",
        visibility: "org",
      });

      const restrictedSlackDm = store.upsertRecord({
        scope: "org",
        type: "note",
        slug: "note:slack-dm-acme-discount",
        title: "Private DM on ZD-456 renewal concessions",
        compiledTruth:
          "Confidential: approve up to 12% discount for Acme Corp after ZD-456 is closed, per @ae-lead.",
        authority: "lead",
        source: "slack:D01PRIVATE",
        visibility: "restricted",
        allowedActors: ["ae-lead@ourco.com", "vp-sales@ourco.com"],
      });

      const crmDeal = store.upsertRecord({
        scope: "org",
        type: "project",
        slug: "project:acme-renewal-2026",
        title: "Acme Corp Enterprise Renewal",
        compiledTruth:
          "Annual $180k renewal opportunity for acme.com owned by @ae-lead.",
        authority: "lead",
        source: "salesforce:opp-77",
        visibility: "org",
      });

      // Unrelated consumer-gmail record should NOT spuriously link to Acme.
      const unrelatedConsumer = store.upsertRecord({
        scope: "org",
        type: "note",
        title: "Personal newsletter signup",
        compiledTruth: "Sent from random.person@gmail.com about a local event.",
        source: "gmail:thread-other",
        visibility: "org",
      });
      const unrelatedConsumer2 = store.upsertRecord({
        scope: "org",
        type: "note",
        title: "Another personal inquiry",
        compiledTruth:
          "Message from someone.else@gmail.com asking about hours.",
        source: "zendesk:ticket-999",
        visibility: "org",
      });

      // Consumer email domains (gmail.com) must not auto-link unrelated records.
      const consumerGraph = store.getEntityGraph(unrelatedConsumer.id);
      expect(consumerGraph.nodes.map((n) => n.id)).toEqual([
        unrelatedConsumer.id,
      ]);
      expect(consumerGraph.edges).toHaveLength(0);
      expect(consumerGraph.nodes.map((n) => n.id)).not.toContain(
        unrelatedConsumer2.id,
      );

      // Unauthorized viewer sees the full public cross-tool graph, with ZERO leakage of the restricted Slack DM or its edges.
      const outsider: KnowledgeViewerContext = {
        actor: "intern@ourco.com",
        role: "viewer",
      };
      const outsiderGraph = store.getEntityGraph("Acme Corp", {
        depth: 2,
        viewer: outsider,
      });
      expect(outsiderGraph.root?.id).toBe(company.id);
      const outsiderNodeIds = outsiderGraph.nodes.map((n) => n.id);
      expect(outsiderNodeIds).toEqual(
        expect.arrayContaining([
          company.id,
          zendeskTicket.id,
          gmailThread.id,
          crmDeal.id,
        ]),
      );
      expect(outsiderNodeIds).not.toContain(restrictedSlackDm.id);
      expect(outsiderNodeIds).not.toContain(unrelatedConsumer.id);
      expect(
        outsiderGraph.edges.some(
          (e) =>
            e.fromId === restrictedSlackDm.id ||
            e.toId === restrictedSlackDm.id,
        ),
      ).toBe(false);
      expect(outsiderGraph.edges.length).toBeGreaterThanOrEqual(3);

      // Direct lookup of the restricted DM as an unauthorized viewer returns an empty graph.
      const blockedRoot = store.getEntityGraph(restrictedSlackDm.id, {
        viewer: outsider,
      });
      expect(blockedRoot).toEqual({ root: null, nodes: [], edges: [] });

      // Authorized DM participant (case-insensitive) sees the restricted Slack DM AND its edges.
      const participant: KnowledgeViewerContext = {
        actor: "AE-LEAD@OURCO.COM",
        role: "viewer",
      };
      const participantGraph = store.getEntityGraph("Acme Corp", {
        depth: 2,
        viewer: participant,
      });
      expect(participantGraph.nodes.map((n) => n.id)).toContain(
        restrictedSlackDm.id,
      );
      expect(
        participantGraph.edges.some(
          (e) =>
            e.fromId === restrictedSlackDm.id ||
            e.toId === restrictedSlackDm.id,
        ),
      ).toBe(true);

      // Admin also sees the full graph including the restricted Slack DM.
      const adminGraph = store.getEntityGraph(company.slug, {
        depth: 2,
        viewer: { actor: "root@ourco.com", role: "admin" },
      });
      expect(adminGraph.nodes.map((n) => n.id)).toContain(restrictedSlackDm.id);
    } finally {
      store.close();
    }
  });

  it("enforces BFS hop depth limits (default 2, max 3) and prevents traversing through restricted bridge nodes", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const n0 = store.upsertRecord({
        type: "note",
        title: "Hop zero root",
        compiledTruth: "Node zero in chain.",
        source: "manual:0",
      });
      const n1 = store.upsertRecord({
        type: "note",
        title: "Hop one alpha",
        compiledTruth: "Node one in chain.",
        source: "manual:1",
      });
      const n2 = store.upsertRecord({
        type: "note",
        title: "Hop two beta",
        compiledTruth: "Node two in chain.",
        source: "manual:2",
      });
      const n3 = store.upsertRecord({
        type: "note",
        title: "Hop three gamma",
        compiledTruth: "Node three in chain.",
        source: "manual:3",
      });
      const n4 = store.upsertRecord({
        type: "note",
        title: "Hop four delta",
        compiledTruth: "Node four beyond max depth.",
        source: "manual:4",
      });

      store.linkRecords({ fromId: n0.id, toId: n1.id, relation: "blocks" });
      store.linkRecords({ fromId: n1.id, toId: n2.id, relation: "blocks" });
      store.linkRecords({ fromId: n2.id, toId: n3.id, relation: "blocks" });
      store.linkRecords({ fromId: n3.id, toId: n4.id, relation: "blocks" });

      // Default depth = 2 reaches n0, n1, n2.
      const depth2 = store.getEntityGraph(n0.id);
      expect(depth2.nodes.map((n) => n.id).sort()).toEqual(
        [n0.id, n1.id, n2.id].sort(),
      );
      expect(depth2.edges).toHaveLength(2);

      // Depth = 0 returns root only.
      const depth0 = store.getEntityGraph(n0.id, { depth: 0 });
      expect(depth0.nodes.map((n) => n.id)).toEqual([n0.id]);
      expect(depth0.edges).toHaveLength(0);

      // Depth clamped to max 3: reaches n3, never n4.
      const depthClamped = store.getEntityGraph(n0.id, { depth: 10 });
      expect(depthClamped.nodes.map((n) => n.id).sort()).toEqual(
        [n0.id, n1.id, n2.id, n3.id].sort(),
      );
      expect(depthClamped.nodes.map((n) => n.id)).not.toContain(n4.id);

      // Restricted bridge node must block traversal to otherwise public 2-hop neighbors.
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

      const viewerGraph = store.getEntityGraph(pubStart.id, {
        depth: 2,
        viewer: { actor: "viewer@ourco.com", role: "viewer" },
      });
      expect(viewerGraph.nodes.map((n) => n.id)).toEqual([pubStart.id]);
      expect(viewerGraph.edges).toHaveLength(0);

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

  it("exposes knowledge_graph through createKnowledgeTools without allowing viewer escalation", async () => {
    const dir = createTempDir("hooman-graph-tools-");
    const dbPath = join(dir, "graph.sqlite");

    const store = new KnowledgeStore(dbPath);
    try {
      const company = store.upsertRecord({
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

      // Sanity check the root ID exists.
      expect(company.id).toBeTruthy();
    } finally {
      store.close();
    }

    // Bound viewer toolset must ignore spoofed admin viewer argument.
    const viewerTools = createKnowledgeTools({
      dbPath,
      viewer: { actor: "intern@ourco.com", role: "viewer" },
    });
    const graphTool = viewerTools.find(
      (t) => t.name === KNOWLEDGE_GRAPH_TOOL_NAME,
    );
    expect(graphTool).toBeDefined();

    const spoofedRaw = await graphTool!.invoke({
      idOrQuery: "Globex Systems",
      depth: 2,
      viewer: { actor: "spoof@ourco.com", role: "admin", isAdmin: true },
    });
    const spoofedGraph = JSON.parse(String(spoofedRaw)) as EntityGraphResult;
    expect(spoofedGraph.root?.title).toBe("Globex Systems");
    expect(spoofedGraph.nodes.map((n) => n.title).sort()).toEqual([
      "Globex Systems",
      "PROJ-77 Globex onboarding",
    ]);

    // Unbound toolset honors authorized viewer argument.
    const unboundTools = createKnowledgeTools({ dbPath });
    const unboundGraphTool = unboundTools.find(
      (t) => t.name === KNOWLEDGE_GRAPH_TOOL_NAME,
    );
    const cfoRaw = await unboundGraphTool!.invoke({
      idOrQuery: "Globex Systems",
      depth: 2,
      viewer: { actor: "CFO@ourco.com", role: "viewer" },
    });
    const cfoGraph = JSON.parse(String(cfoRaw)) as EntityGraphResult;
    expect(cfoGraph.nodes.map((n) => n.title).sort()).toEqual([
      "Executive DM on Globex Systems pricing",
      "Globex Systems",
      "PROJ-77 Globex onboarding",
    ]);
  });
});
