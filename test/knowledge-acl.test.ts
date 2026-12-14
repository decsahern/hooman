import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  canAccessKnowledgeRecord,
  createKnowledgeMcpServer,
  createKnowledgeTools,
  KNOWLEDGE_CORRECT_TOOL_NAME,
  KNOWLEDGE_GRAPH_TOOL_NAME,
  KNOWLEDGE_SEARCH_TOOL_NAME,
  KNOWLEDGE_UPSERT_TOOL_NAME,
  KnowledgeStore,
  type KnowledgeRecord,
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

describe("knowledge brain fail-closed per-document ACL & anti-spoofing", () => {
  it("auto-migrates a pre-existing SQLite database without ACL columns with zero data loss", () => {
    const dir = createTempDir("hooman-acl-migrate-");
    const dbPath = join(dir, "legacy-knowledge.sqlite");

    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE knowledge_records (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        type TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        compiled_truth TEXT NOT NULL,
        authority TEXT NOT NULL,
        authority_weight INTEGER NOT NULL,
        status TEXT NOT NULL,
        supersedes_id TEXT,
        entity_scope TEXT NOT NULL DEFAULT 'global',
        source TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        embedding_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        verified_at TEXT
      );
      CREATE TABLE knowledge_events (
        id TEXT PRIMARY KEY,
        record_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        note TEXT NOT NULL,
        payload_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE knowledge_fts USING fts5(
        record_id UNINDEXED,
        title,
        compiled_truth,
        tags
      );
    `);

    const now = "2026-01-15T10:00:00.000Z";
    legacyDb
      .prepare(
        `INSERT INTO knowledge_records (
           id, scope, type, slug, title, compiled_truth, authority,
           authority_weight, status, supersedes_id, entity_scope, source,
           tags_json, embedding_json, created_at, updated_at, verified_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "legacy-1",
        "org",
        "decision",
        "decision:legacy-policy",
        "Legacy onboarding policy",
        "All new hires complete security training within 7 days.",
        "owner",
        100,
        "confirmed",
        null,
        "global",
        "handbook:v1",
        JSON.stringify(["onboarding", "security"]),
        null,
        now,
        now,
        now,
      );
    legacyDb
      .prepare(
        "INSERT INTO knowledge_fts (record_id, title, compiled_truth, tags) VALUES (?, ?, ?, ?)",
      )
      .run(
        "legacy-1",
        "Legacy onboarding policy",
        "All new hires complete security training within 7 days.",
        "onboarding security",
      );
    legacyDb.close();

    const store = new KnowledgeStore(dbPath);
    try {
      const legacy = store.getRecord("legacy-1");
      expect(legacy).not.toBeNull();
      expect(legacy?.visibility).toBe("org");

      const restricted = store.upsertRecord({
        scope: "org",
        type: "note",
        title: "Board compensation summary",
        compiledTruth: "Executive bonus targets set for Q4.",
        visibility: "restricted",
        allowedActors: ["cfo@example.com"],
        sourceAcl: { provider: "google-drive", fileId: "drv_99" },
      });
      expect(restricted.visibility).toBe("restricted");
    } finally {
      store.close();
    }

    // Re-opening fails closed on restricted records when viewer is omitted,
    // while exposing org records and allowing admin/authorized access.
    const reopened = new KnowledgeStore(dbPath);
    try {
      expect(reopened.listRecords().map((r) => r.id)).toEqual(["legacy-1"]);
      expect(reopened.listRecords({ viewer: { isAdmin: true } })).toHaveLength(
        2,
      );
    } finally {
      reopened.close();
    }
  });

  it("fails closed on role and restricted records when viewer is omitted or unauthenticated", () => {
    const orgRecord: Pick<
      KnowledgeRecord,
      "visibility" | "allowedRoles" | "allowedActors"
    > = { visibility: "org" };
    const unsetVisibilityRecord: Pick<
      KnowledgeRecord,
      "visibility" | "allowedRoles" | "allowedActors"
    > = {};
    const roleRecord: Pick<
      KnowledgeRecord,
      "visibility" | "allowedRoles" | "allowedActors"
    > = {
      visibility: "role",
      allowedRoles: ["operator", "approver"],
      allowedActors: ["guest.audit@example.com"],
    };
    const restrictedRecord: Pick<
      KnowledgeRecord,
      "visibility" | "allowedRoles" | "allowedActors"
    > = {
      visibility: "restricted",
      allowedActors: ["Alice.Owner@Example.com"],
      allowedRoles: ["approver"],
    };

    // Unauthenticated / omitted viewer: org/unset allowed, role/restricted FAIL CLOSED!
    expect(canAccessKnowledgeRecord(orgRecord)).toBe(true);
    expect(canAccessKnowledgeRecord(unsetVisibilityRecord)).toBe(true);
    expect(canAccessKnowledgeRecord(roleRecord)).toBe(false);
    expect(canAccessKnowledgeRecord(restrictedRecord)).toBe(false);
    expect(canAccessKnowledgeRecord(roleRecord, {})).toBe(false);
    expect(canAccessKnowledgeRecord(restrictedRecord, {})).toBe(false);

    // Admin access
    expect(
      canAccessKnowledgeRecord(restrictedRecord, {
        actor: "root@example.com",
        role: "admin",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(restrictedRecord, {
        actor: "delegate@example.com",
        role: "viewer",
        isAdmin: true,
      }),
    ).toBe(true);

    // Case-insensitive actor & role matching
    expect(
      canAccessKnowledgeRecord(roleRecord, {
        actor: "GUEST.AUDIT@EXAMPLE.COM",
        role: "viewer",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(restrictedRecord, {
        actor: "alice.owner@example.com",
        role: "viewer",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(restrictedRecord, {
        actor: "bob@example.com",
        role: "viewer",
      }),
    ).toBe(false);
  });

  it("filters unauthorized records across search(), listRecords(), getRecord(), getEntity(), and vault round-trips", () => {
    const dir = createTempDir("hooman-acl-vault-");
    const store = new KnowledgeStore(":memory:");
    const importedStore = new KnowledgeStore(":memory:");
    try {
      const publicRec = store.upsertRecord({
        scope: "org",
        type: "decision",
        slug: "decision:quarterly-roadmap",
        title: "Quarterly roadmap priorities",
        compiledTruth: "Roadmap focuses on reliability and onboarding metrics.",
        authority: "member",
        visibility: "org",
        tags: ["roadmap"],
      });

      const opsRec = store.upsertRecord({
        scope: "org",
        type: "decision",
        slug: "decision:ops-escalation",
        title: "Quarterly incident escalation playbook",
        compiledTruth:
          "Roadmap incident escalation goes through operator tier.",
        authority: "lead",
        visibility: "role",
        allowedRoles: ["operator", "approver"],
        tags: ["roadmap"],
      });

      const restrictedRec = store.upsertRecord({
        scope: "org",
        type: "decision",
        slug: "decision:exec-acquisition",
        title: "Quarterly acquisition roadmap",
        compiledTruth: "Confidential roadmap acquisition diligence timeline.",
        authority: "owner",
        visibility: "restricted",
        allowedActors: ["exec@example.com"],
        sourceAcl: { provider: "slack", channelId: "C01EXEC" },
        tags: ["roadmap"],
      });

      // Omitting viewer fails closed on role & restricted records across every read API.
      expect(store.listRecords().map((r) => r.id)).toEqual([publicRec.id]);
      expect(store.search("roadmap").hits.map((h) => h.record.id)).toEqual([
        publicRec.id,
      ]);
      expect(store.search("acquisition diligence").grounded).toBe(false);
      expect(store.getRecord(restrictedRec.id)).toBeNull();
      expect(store.getEntity(opsRec.slug)).toBeNull();

      // Authorized roles/actors see their permitted subset.
      const execUser: KnowledgeViewerContext = {
        actor: "EXEC@EXAMPLE.COM",
        role: "viewer",
      };
      expect(
        store
          .search("roadmap", { viewer: execUser })
          .hits.map((h) => h.record.id)
          .sort(),
      ).toEqual([publicRec.id, restrictedRec.id].sort());
      expect(store.getEntity(restrictedRec.id, execUser)?.record.id).toBe(
        restrictedRec.id,
      );

      // Local vault export/import preserves restricted ACL metadata.
      expect(store.exportMarkdownVault(dir)).toBe(3);
      expect(importedStore.importMarkdownVault(dir, "org")).toBe(3);
      expect(importedStore.getRecord(restrictedRec.id)).toBeNull();
      expect(
        importedStore.getRecord(restrictedRec.id, execUser)?.sourceAcl,
      ).toEqual({ provider: "slack", channelId: "C01EXEC" });
    } finally {
      importedStore.close();
      store.close();
    }
  });

  it("removes viewer from createKnowledgeTools inputSchemas, blocks spoofing, and enforces ACL/authority on knowledge_correct & knowledge_upsert", async () => {
    const dir = createTempDir("hooman-acl-tools-");
    const dbPath = join(dir, "tools.sqlite");

    // Seed public + restricted + owner records via store.
    const seedStore = new KnowledgeStore(dbPath);
    let publicNoteId = "";
    let ownerDecisionId = "";
    let restrictedNoteId = "";
    try {
      publicNoteId = seedStore.upsertRecord({
        type: "note",
        slug: "note:public-faq",
        title: "Public engineering FAQ",
        compiledTruth: "CI pipeline runs on Node 24.",
        authority: "member",
        visibility: "org",
      }).id;
      ownerDecisionId = seedStore.upsertRecord({
        type: "decision",
        slug: "decision:owner-pricing",
        title: "Enterprise pricing floor",
        compiledTruth: "Enterprise floor is $25k ARR.",
        authority: "owner",
        visibility: "org",
      }).id;
      restrictedNoteId = seedStore.upsertRecord({
        type: "note",
        slug: "note:payroll-secret",
        title: "Private payroll pipeline notes",
        compiledTruth: "Payroll pipeline runs on restricted runner.",
        authority: "lead",
        visibility: "restricted",
        allowedActors: ["payroll@example.com"],
      }).id;
    } finally {
      seedStore.close();
    }

    // 1. Unauthenticated toolset: no viewer in any toolSpec.inputSchema, and spoofing fails closed!
    const unauthTools = createKnowledgeTools({ dbPath, env: {} });
    for (const t of unauthTools) {
      const schemaJson = JSON.stringify(t.toolSpec.inputSchema ?? {});
      expect(schemaJson).not.toContain('"viewer"');
      expect(schemaJson).not.toContain('"isAdmin"');
    }

    const unauthSearch = unauthTools.find(
      (t) => t.name === KNOWLEDGE_SEARCH_TOOL_NAME,
    )!;
    const spoofedSearchRaw = await unauthSearch.invoke({
      query: "pipeline",
      viewer: { actor: "payroll@example.com", role: "admin", isAdmin: true },
    } as never);
    const spoofedSearch = JSON.parse(String(spoofedSearchRaw)) as {
      grounded: boolean;
      hits: Array<{ record: KnowledgeRecord }>;
    };
    expect(spoofedSearch.hits.map((h) => h.record.id)).toEqual([publicNoteId]);

    const unauthGraph = unauthTools.find(
      (t) => t.name === KNOWLEDGE_GRAPH_TOOL_NAME,
    )!;
    const spoofedGraphRaw = await unauthGraph.invoke({
      idOrQuery: restrictedNoteId,
      viewer: { isAdmin: true },
    } as never);
    expect(JSON.parse(String(spoofedGraphRaw)).root).toBeNull();

    // Unauthenticated knowledge_correct must be denied even on public records.
    const unauthCorrect = unauthTools.find(
      (t) => t.name === KNOWLEDGE_CORRECT_TOOL_NAME,
    )!;
    await expect(
      unauthCorrect.invoke({
        action: "confirm_correction",
        recordId: publicNoteId,
        reasonOrTruth: "Tampered truth",
      }),
    ).rejects.toThrow(/Access denied|permission/i);

    // Unauthenticated knowledge_upsert cannot overwrite or supersede a restricted record or owner record.
    const unauthUpsert = unauthTools.find(
      (t) => t.name === KNOWLEDGE_UPSERT_TOOL_NAME,
    )!;
    await expect(
      unauthUpsert.invoke({
        type: "note",
        slug: "note:payroll-secret",
        title: "Overwrite attempt",
        compiledTruth: "Overwritten",
      }),
    ).rejects.toThrow(/Access denied/i);
    await expect(
      unauthUpsert.invoke({
        type: "decision",
        title: "Supersede owner attempt",
        compiledTruth: "Free plan for everyone",
        supersedesId: ownerDecisionId,
      }),
    ).rejects.toThrow(/Insufficient authority/i);
    // Unauthenticated knowledge_upsert cannot lock users out by creating/setting restricted visibility
    await expect(
      unauthUpsert.invoke({
        type: "note",
        slug: "note:public-faq",
        title: "Lockout attempt",
        compiledTruth: "Locked",
        visibility: "restricted",
        allowedActors: ["attacker@example.com"],
      }),
    ).rejects.toThrow(/Access denied/i);

    // Direct store upsertRecord with distinct `id` + colliding restricted `slug` MUST NOT bypass ACL!
    const collideStore = new KnowledgeStore(dbPath);
    try {
      expect(() =>
        collideStore.upsertRecord(
          {
            id: "attacker-custom-id",
            type: "note",
            slug: "note:payroll-secret",
            title: "ID collision bypass attempt",
            compiledTruth: "Overwritten via distinct id",
          },
          { enforceAcl: true },
        ),
      ).toThrow(/Access denied/i);
    } finally {
      collideStore.close();
    }

    // 2. Operator role via trusted .hooman/org/people.json + HOOMAN_VIEWER_ACTOR env:
    // can flag/correct member-level public records, CANNOT supersede owner records or touch restricted records!
    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify({
        members: [
          {
            id: "dev@example.com",
            name: "Dev",
            role: "operator",
            scopes: ["operator"],
          },
          {
            id: "payroll@example.com",
            name: "Payroll Lead",
            role: "approver",
            scopes: ["approver"],
          },
        ],
      }),
    );

    const operatorTools = createKnowledgeTools({
      dbPath,
      cwd: dir,
      env: { HOOMAN_VIEWER_ACTOR: "dev@example.com" },
    });
    const operatorCorrect = operatorTools.find(
      (t) => t.name === KNOWLEDGE_CORRECT_TOOL_NAME,
    )!;

    // Operator cannot supersede an owner decision or assert owner authority.
    await expect(
      operatorCorrect.invoke({
        action: "confirm_correction",
        recordId: ownerDecisionId,
        reasonOrTruth: "Lower floor to $5k",
      }),
    ).rejects.toThrow(/Insufficient authority/i);

    await expect(
      operatorCorrect.invoke({
        action: "confirm_correction",
        recordId: publicNoteId,
        reasonOrTruth: "CI runs on Node 24.14",
        authority: "owner",
      }),
    ).rejects.toThrow(/cannot assert 'owner'/i);

    // Operator CAN correct a member-level public record at member authority.
    const validOperatorCorrection = JSON.parse(
      String(
        await operatorCorrect.invoke({
          action: "confirm_correction",
          recordId: publicNoteId,
          reasonOrTruth: "CI pipeline runs on Node 24.14 LTS.",
        }),
      ),
    ) as KnowledgeRecord;
    expect(validOperatorCorrection.authority).toBe("member");
    expect(validOperatorCorrection.supersedesId).toBe(publicNoteId);

    // Operator cannot flag or correct restricted payroll record.
    expect(
      await operatorCorrect.invoke({
        action: "flag_wrong",
        recordId: restrictedNoteId,
        reasonOrTruth: "Probe restricted",
      }),
    ).toContain("not found or access denied");

    // 3. Authorized payroll approver CAN read and correct restricted payroll record!
    const payrollTools = createKnowledgeTools({
      dbPath,
      cwd: dir,
      env: { HOOMAN_VIEWER_ACTOR: "payroll@example.com" },
    });
    const payrollCorrect = payrollTools.find(
      (t) => t.name === KNOWLEDGE_CORRECT_TOOL_NAME,
    )!;
    const correctedPayroll = JSON.parse(
      String(
        await payrollCorrect.invoke({
          action: "confirm_correction",
          recordId: restrictedNoteId,
          reasonOrTruth: "Payroll pipeline runs on dedicated isolated runner.",
        }),
      ),
    ) as KnowledgeRecord;
    expect(correctedPayroll.authority).toBe("lead");
    expect(correctedPayroll.visibility).toBe("restricted");
  });

  it("exposes readOnlyHint annotations and blocks viewer spoofing over real MCP wire protocol in hooman knowledge mcp", async () => {
    const dir = createTempDir("hooman-mcp-knowledge-");
    const dbPath = join(dir, "mcp.sqlite");

    const seed = new KnowledgeStore(dbPath);
    let secretId = "";
    try {
      seed.upsertRecord({
        type: "note",
        title: "Public release cadence",
        compiledTruth: "Releases cut every Tuesday.",
        visibility: "org",
      });
      secretId = seed.upsertRecord({
        type: "note",
        title: "M&A target shortlist",
        compiledTruth: "Confidential M&A targets for Q4.",
        visibility: "restricted",
        allowedActors: ["ceo@example.com"],
      }).id;
    } finally {
      seed.close();
    }

    const { server, close } = createKnowledgeMcpServer({ dbPath, env: {} });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });

    try {
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      const listed = await client.listTools();
      const byName = new Map(listed.tools.map((t) => [t.name, t]));

      for (const roName of [
        "knowledge_search",
        "knowledge_get",
        "knowledge_graph",
      ]) {
        const toolDef = byName.get(roName);
        expect(toolDef).toBeDefined();
        expect(toolDef?.annotations?.readOnlyHint).toBe(true);
        expect(toolDef?.inputSchema.properties).not.toHaveProperty("viewer");
      }

      expect(byName.get("knowledge_upsert")?.annotations?.readOnlyHint).toBe(
        false,
      );
      expect(byName.get("knowledge_correct")?.annotations?.readOnlyHint).toBe(
        false,
      );

      // Spoofing viewer: { isAdmin: true } over MCP wire must NOT leak restricted records!
      const searchCall = await client.callTool({
        name: "knowledge_search",
        arguments: {
          query: "M&A",
          viewer: { actor: "ceo@example.com", role: "admin", isAdmin: true },
        },
      });
      const searchText = (
        searchCall.content as Array<{ type: string; text: string }>
      )[0]!.text;
      expect(JSON.parse(searchText)).toMatchObject({
        grounded: false,
        hits: [],
      });

      const getCall = await client.callTool({
        name: "knowledge_get",
        arguments: {
          idOrSlug: secretId,
          viewer: { isAdmin: true },
        },
      });
      const getText = (
        getCall.content as Array<{ type: string; text: string }>
      )[0]!.text;
      expect(getText).toContain("not found");
    } finally {
      await client.close().catch(() => {});
      await server.close().catch(() => {});
      close();
    }
  });
});
