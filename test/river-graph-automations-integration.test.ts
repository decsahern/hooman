import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createConsoleServer } from "../src/console/index.js";
import { ExecutionLedger } from "../src/core/governance/index.js";
import { KnowledgeStore } from "../src/core/knowledge/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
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

describe("console graph & zero-error automations integration", () => {
  it("serves ACL-enforced /api/knowledge/graph, /api/automations/status, RBAC-gated compound-queue, and Cockpit UI card", async () => {
    const dir = makeTempDir("hooman-river-integ-");
    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify(
        {
          members: [
            {
              id: "ceo",
              name: "CEO",
              email: "ceo@acme.com",
              role: "admin",
              channelIds: [],
              scopes: ["admin"],
              canApprove: true,
            },
            {
              id: "ops",
              name: "Ops Lead",
              email: "ops@acme.com",
              role: "operator",
              channelIds: [],
              scopes: ["operator"],
              canApprove: false,
            },
            {
              id: "viewer",
              name: "Viewer",
              email: "viewer@acme.com",
              role: "viewer",
              channelIds: [],
              scopes: [],
              canApprove: false,
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const kPath = join(dir, ".hooman", "knowledge.sqlite");
    const lPath = join(dir, ".hooman", "ledger.sqlite");

    const store = new KnowledgeStore(kPath);
    const company = store.upsertRecord({
      slug: "company-acme",
      title: "Acme Corp",
      compiledTruth: "Enterprise customer using ticket ACME-42.",
      type: "company",
      visibility: "org",
    });
    const publicTicket = store.upsertRecord({
      slug: "ticket-acme-42",
      title: "Support Ticket ACME-42",
      compiledTruth: "Billing webhook retry investigation for ACME-42.",
      type: "project",
      visibility: "org",
    });
    const secretDm = store.upsertRecord({
      slug: "dm-acme-42-secret",
      title: "Private Escalation ACME-42",
      compiledTruth: "Executive discount terms for ACME-42.",
      type: "note",
      visibility: "restricted",
      allowedActors: ["ceo@acme.com"],
    });
    store.linkRecords({
      fromId: company.id,
      toId: publicTicket.id,
      relation: "related_to",
    });
    store.linkRecords({
      fromId: publicTicket.id,
      toId: secretDm.id,
      relation: "mentions",
    });
    store.close();

    const ledger = new ExecutionLedger(lPath);
    for (let i = 0; i < 3; i += 1) {
      ledger.record({
        actor: "agent-dev",
        eventType: "policy_deny",
        toolName: "shell",
        decision: "Blocked potential AWS Access Key secret in tool input",
      });
    }
    ledger.close();

    const srv = createConsoleServer({
      cwd: dir,
      host: "127.0.0.1",
      port: 0,
      knowledgeDb: kPath,
      ledgerDb: lPath,
      trustProxyHeaders: true,
    });
    const bound = await srv.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      // 1. Cockpit HTML surfaces compact Automations & graph card
      const htmlRes = await fetch(`${base}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain("automations-graph-card");
      expect(html).toContain("/api/automations/status");
      expect(html).toContain("/api/knowledge/graph");
      expect(html).toContain("/api/automations/compound-queue");

      // 2. GET /api/knowledge/graph enforces ACLs per viewer
      const viewerGraphRes = await fetch(
        `${base}/api/knowledge/graph?q=${encodeURIComponent(company.id)}&depth=2`,
        { headers: { "x-forwarded-email": "viewer@acme.com" } },
      );
      expect(viewerGraphRes.status).toBe(200);
      const viewerGraph = (await viewerGraphRes.json()) as {
        root: { id: string } | null;
        nodes: Array<{ id: string }>;
        edges: Array<{ fromId: string; toId: string }>;
      };
      expect(viewerGraph.root?.id).toBe(company.id);
      const viewerNodeIds = viewerGraph.nodes.map((n) => n.id);
      expect(viewerNodeIds).toContain(company.id);
      expect(viewerNodeIds).toContain(publicTicket.id);
      expect(viewerNodeIds).not.toContain(secretDm.id);

      const adminGraphRes = await fetch(
        `${base}/api/knowledge/graph?q=${encodeURIComponent(company.id)}&depth=2`,
        { headers: { "x-forwarded-email": "ceo@acme.com" } },
      );
      expect(adminGraphRes.status).toBe(200);
      const adminGraph = (await adminGraphRes.json()) as {
        nodes: Array<{ id: string }>;
      };
      expect(adminGraph.nodes.map((n) => n.id)).toContain(secretDm.id);

      // 3. GET /api/automations/status returns gitHooks, packs, and compoundProposals
      const statusRes = await fetch(`${base}/api/automations/status`, {
        headers: { "x-forwarded-email": "viewer@acme.com" },
      });
      expect(statusRes.status).toBe(200);
      const statusData = (await statusRes.json()) as {
        gitHooks: { isGitRepo: boolean; hooks: unknown[] };
        packs: unknown[];
        compoundProposals: Array<{ id: string; occurrences: number }>;
      };
      expect(statusData.gitHooks.isGitRepo).toBe(false);
      expect(Array.isArray(statusData.packs)).toBe(true);
      expect(statusData.compoundProposals.length).toBeGreaterThanOrEqual(1);
      expect(statusData.compoundProposals[0]?.occurrences).toBe(3);

      // 4. POST /api/automations/compound-queue is RBAC-gated to operator
      const viewerQueueRes = await fetch(
        `${base}/api/automations/compound-queue`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-email": "viewer@acme.com",
          },
          body: JSON.stringify({ limit: 5 }),
        },
      );
      expect(viewerQueueRes.status).toBe(403);

      const opsQueueRes = await fetch(
        `${base}/api/automations/compound-queue`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-email": "ops@acme.com",
          },
          body: JSON.stringify({ limit: 5 }),
        },
      );
      expect(opsQueueRes.status).toBe(200);
      const opsQueueData = (await opsQueueRes.json()) as {
        ok: boolean;
        queued: Array<{ id: string; toolName?: string }>;
        skipped: number;
      };
      expect(opsQueueData.ok).toBe(true);
      expect(opsQueueData.queued.length).toBe(1);
      expect(opsQueueData.queued[0]?.toolName).toBe("auto-compound");
      expect(opsQueueData.skipped).toBe(0);

      // Calling a second time does not duplicate pending approval items
      const secondQueueRes = await fetch(
        `${base}/api/automations/compound-queue`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-email": "ops@acme.com",
          },
          body: JSON.stringify({ limit: 5 }),
        },
      );
      expect(secondQueueRes.status).toBe(200);
      const secondQueueData = (await secondQueueRes.json()) as {
        queued: unknown[];
        skipped: number;
      };
      expect(secondQueueData.queued.length).toBe(0);
      expect(secondQueueData.skipped).toBe(1);
    } finally {
      await srv.close();
    }
  });
});
