import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  KnowledgeStore,
  canAccessKnowledgeRecord,
  createKnowledgeTools,
  KNOWLEDGE_SEARCH_TOOL_NAME,
  KNOWLEDGE_UPSERT_TOOL_NAME,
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

describe("knowledge brain per-document ACL mirroring", () => {
  it("auto-migrates a pre-existing SQLite database without ACL columns with zero data loss", () => {
    const dir = createTempDir("hooman-acl-migrate-");
    const dbPath = join(dir, "legacy-knowledge.sqlite");

    // Seed a legacy database matching the pre-ACL schema.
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

    // Opening KnowledgeStore should auto-migrate without losing legacy rows.
    const store = new KnowledgeStore(dbPath);
    try {
      const legacy = store.getRecord("legacy-1");
      expect(legacy).not.toBeNull();
      expect(legacy?.title).toBe("Legacy onboarding policy");
      expect(legacy?.compiledTruth).toContain("7 days");
      expect(legacy?.visibility).toBe("org");
      expect(legacy?.allowedRoles).toBeUndefined();
      expect(legacy?.allowedActors).toBeUndefined();
      expect(legacy?.sourceAcl).toBeUndefined();

      // New restricted record works seamlessly on the migrated database.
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
      expect(restricted.allowedActors).toEqual(["cfo@example.com"]);
      expect(restricted.sourceAcl).toEqual({
        provider: "google-drive",
        fileId: "drv_99",
      });
    } finally {
      store.close();
    }

    // Re-opening is idempotent and preserves all columns and data.
    const reopened = new KnowledgeStore(dbPath);
    try {
      expect(reopened.listRecords()).toHaveLength(2);
      const viewerCtx: KnowledgeViewerContext = {
        actor: "intern@example.com",
        role: "viewer",
      };
      const visibleToViewer = reopened.listRecords({ viewer: viewerCtx });
      expect(visibleToViewer.map((r) => r.id)).toEqual(["legacy-1"]);
    } finally {
      reopened.close();
    }
  });

  it("enforces org, role, and restricted visibility rules across RBAC roles and case-insensitive actors", () => {
    const orgRecord: Pick<
      KnowledgeRecord,
      "visibility" | "allowedRoles" | "allowedActors"
    > = {
      visibility: "org",
    };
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
    const actorOnlyRestricted: Pick<
      KnowledgeRecord,
      "visibility" | "allowedRoles" | "allowedActors"
    > = {
      visibility: "restricted",
      allowedActors: ["finance.lead@example.com"],
    };

    // Omitted viewer is always allowed for backward compatibility.
    expect(canAccessKnowledgeRecord(orgRecord)).toBe(true);
    expect(canAccessKnowledgeRecord(roleRecord)).toBe(true);
    expect(canAccessKnowledgeRecord(restrictedRecord)).toBe(true);
    expect(canAccessKnowledgeRecord(actorOnlyRestricted)).toBe(true);

    // Admin (by role or isAdmin flag) always has access.
    expect(
      canAccessKnowledgeRecord(actorOnlyRestricted, {
        actor: "root@example.com",
        role: "admin",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(actorOnlyRestricted, {
        actor: "delegate@example.com",
        role: "viewer",
        isAdmin: true,
      }),
    ).toBe(true);

    // Org and unset visibility are open to all roles.
    const viewer: KnowledgeViewerContext = {
      actor: "bob@example.com",
      role: "viewer",
    };
    expect(canAccessKnowledgeRecord(orgRecord, viewer)).toBe(true);
    expect(canAccessKnowledgeRecord(unsetVisibilityRecord, viewer)).toBe(true);
    expect(canAccessKnowledgeRecord(orgRecord, {})).toBe(true);

    // Role visibility enforcement.
    expect(canAccessKnowledgeRecord(roleRecord, viewer)).toBe(false);
    expect(canAccessKnowledgeRecord(roleRecord, {})).toBe(false);
    expect(
      canAccessKnowledgeRecord(roleRecord, {
        actor: "op@example.com",
        role: "operator",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(roleRecord, {
        actor: "app@example.com",
        role: "APPROVER",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(roleRecord, {
        actor: "GUEST.AUDIT@EXAMPLE.COM",
        role: "viewer",
      }),
    ).toBe(true);

    // Restricted visibility enforcement.
    expect(canAccessKnowledgeRecord(restrictedRecord, viewer)).toBe(false);
    expect(
      canAccessKnowledgeRecord(restrictedRecord, {
        actor: "op@example.com",
        role: "operator",
      }),
    ).toBe(false);
    expect(
      canAccessKnowledgeRecord(restrictedRecord, {
        actor: "alice.owner@example.com",
        role: "viewer",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(restrictedRecord, {
        actor: "other@example.com",
        role: "approver",
      }),
    ).toBe(true);
    expect(
      canAccessKnowledgeRecord(actorOnlyRestricted, {
        actor: "other@example.com",
        role: "approver",
      }),
    ).toBe(false);
    expect(
      canAccessKnowledgeRecord(actorOnlyRestricted, {
        actor: "FINANCE.LEAD@example.com",
        role: "viewer",
      }),
    ).toBe(true);
  });

  it("filters unauthorized records across search(), listRecords(), getRecord(), and getEntity()", () => {
    const store = new KnowledgeStore(":memory:");
    try {
      const publicRec = store.upsertRecord({
        scope: "org",
        type: "decision",
        slug: "decision:quarterly-roadmap",
        title: "Quarterly roadmap priorities",
        compiledTruth: "Roadmap focuses on reliability and onboarding metrics.",
        authority: "member",
        visibility: "org",
        tags: ["roadmap", "quarterly"],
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
        tags: ["roadmap", "ops"],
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
        tags: ["roadmap", "confidential"],
      });

      const viewerUser: KnowledgeViewerContext = {
        actor: "viewer@example.com",
        role: "viewer",
      };
      const operatorUser: KnowledgeViewerContext = {
        actor: "operator@example.com",
        role: "operator",
      };
      const approverUser: KnowledgeViewerContext = {
        actor: "approver@example.com",
        role: "approver",
      };
      const execUser: KnowledgeViewerContext = {
        actor: "EXEC@EXAMPLE.COM",
        role: "viewer",
      };
      const adminUser: KnowledgeViewerContext = {
        actor: "admin@example.com",
        role: "admin",
      };

      // Backward compatibility: omitting viewer returns all 3 records.
      expect(store.listRecords()).toHaveLength(3);
      expect(store.search("roadmap").hits).toHaveLength(3);
      expect(store.getRecord(restrictedRec.id)?.id).toBe(restrictedRec.id);
      expect(store.getEntity(restrictedRec.slug)?.record.id).toBe(
        restrictedRec.id,
      );

      // search() filtering per role/actor.
      const viewerSearch = store.search("roadmap", { viewer: viewerUser });
      expect(viewerSearch.grounded).toBe(true);
      expect(viewerSearch.hits.map((h) => h.record.id)).toEqual([publicRec.id]);

      // Searching strictly for confidential terms as viewer returns ungrounded.
      const blockedSearch = store.search("acquisition diligence", {
        viewer: viewerUser,
      });
      expect(blockedSearch.grounded).toBe(false);
      expect(blockedSearch.hits).toHaveLength(0);

      const operatorSearch = store.search("roadmap", { viewer: operatorUser });
      expect(operatorSearch.hits.map((h) => h.record.id).sort()).toEqual(
        [publicRec.id, opsRec.id].sort(),
      );

      const approverSearch = store.search("roadmap", { viewer: approverUser });
      expect(approverSearch.hits.map((h) => h.record.id).sort()).toEqual(
        [publicRec.id, opsRec.id].sort(),
      );

      const execSearch = store.search("roadmap", { viewer: execUser });
      expect(execSearch.hits.map((h) => h.record.id).sort()).toEqual(
        [publicRec.id, restrictedRec.id].sort(),
      );

      const adminSearch = store.search("roadmap", { viewer: adminUser });
      expect(adminSearch.hits).toHaveLength(3);

      // listRecords() applies limit AFTER ACL filtering (restricted has highest authority weight).
      const viewerListLimit1 = store.listRecords({
        limit: 1,
        viewer: viewerUser,
      });
      expect(viewerListLimit1.map((r) => r.id)).toEqual([publicRec.id]);

      const operatorList = store.listRecords({ viewer: operatorUser });
      expect(operatorList.map((r) => r.id)).toEqual([opsRec.id, publicRec.id]);

      // getRecord() and getEntity() enforce ACLs without leaking timelines.
      expect(store.getRecord(restrictedRec.id, viewerUser)).toBeNull();
      expect(store.getRecord(opsRec.slug, viewerUser)).toBeNull();
      expect(store.getRecord(publicRec.slug, viewerUser)?.id).toBe(
        publicRec.id,
      );
      expect(store.getEntity(restrictedRec.id, viewerUser)).toBeNull();
      expect(store.getEntity(restrictedRec.id, operatorUser)).toBeNull();
      expect(store.getEntity(restrictedRec.id, execUser)?.record.id).toBe(
        restrictedRec.id,
      );
      expect(
        store.getEntity(restrictedRec.id, execUser)?.timeline.length,
      ).toBeGreaterThan(0);
      expect(store.getEntity(restrictedRec.id, adminUser)?.record.id).toBe(
        restrictedRec.id,
      );
    } finally {
      store.close();
    }
  });

  it("preserves sourceAcl provenance metadata across updates, corrections, and vault round-trips", () => {
    const dir = createTempDir("hooman-acl-vault-");
    const store1 = new KnowledgeStore(":memory:");
    const store2 = new KnowledgeStore(":memory:");
    try {
      const sourceAcl = {
        provider: "slack",
        channelId: "C01PRIVATE",
        channelType: "private_channel",
        memberEmails: ["lead@example.com", "approver@example.com"],
      };

      const created = store1.upsertRecord({
        scope: "org",
        type: "meeting",
        slug: "meeting:security-review",
        title: "Security architecture review",
        compiledTruth: "Rotate webhook signing keys every 90 days.",
        authority: "lead",
        visibility: "restricted",
        allowedRoles: ["approver"],
        allowedActors: ["lead@example.com"],
        sourceAcl,
        source: "slack:C01PRIVATE",
      });

      expect(created.visibility).toBe("restricted");
      expect(created.allowedRoles).toEqual(["approver"]);
      expect(created.allowedActors).toEqual(["lead@example.com"]);
      expect(created.sourceAcl).toEqual(sourceAcl);

      // Updating truth without re-specifying ACL fields preserves existing ACLs.
      const updated = store1.upsertRecord({
        id: created.id,
        scope: "org",
        type: "meeting",
        slug: created.slug,
        title: created.title,
        compiledTruth: "Rotate webhook signing keys every 60 days.",
        authority: "lead",
        source: "slack:C01PRIVATE",
      });
      expect(updated.visibility).toBe("restricted");
      expect(updated.allowedRoles).toEqual(["approver"]);
      expect(updated.allowedActors).toEqual(["lead@example.com"]);
      expect(updated.sourceAcl).toEqual(sourceAcl);

      // Owner correction preserves ACL & sourceAcl on the superseding record.
      const corrected = store1.confirmCorrection({
        recordId: created.id,
        correctedTruth: "Rotate webhook signing keys every 30 days.",
        actor: "security-owner",
      });
      expect(corrected.visibility).toBe("restricted");
      expect(corrected.allowedRoles).toEqual(["approver"]);
      expect(corrected.allowedActors).toEqual(["lead@example.com"]);
      expect(corrected.sourceAcl).toEqual(sourceAcl);

      // Export and re-import via Markdown vault preserves ACL fields.
      expect(store1.exportMarkdownVault(dir)).toBe(1);
      expect(store2.importMarkdownVault(dir, "org")).toBe(1);

      const imported = store2.getRecord(corrected.id);
      expect(imported?.visibility).toBe("restricted");
      expect(imported?.allowedRoles).toEqual(["approver"]);
      expect(imported?.allowedActors).toEqual(["lead@example.com"]);
      expect(imported?.sourceAcl).toEqual(sourceAcl);
    } finally {
      store1.close();
      store2.close();
    }
  });

  it("forwards ACL fields and viewer context through knowledge tools without allowing viewer escalation", async () => {
    const dir = createTempDir("hooman-acl-tools-");
    const dbPath = join(dir, "tools-knowledge.sqlite");

    const adminTools = createKnowledgeTools({ dbPath });
    const upsertTool = adminTools.find(
      (t) => t.name === KNOWLEDGE_UPSERT_TOOL_NAME,
    );
    expect(upsertTool).toBeDefined();

    await upsertTool!.invoke({
      type: "note",
      title: "Public engineering FAQ",
      compiledTruth: "CI pipeline runs on Node 24.",
      visibility: "org",
    });

    await upsertTool!.invoke({
      type: "note",
      title: "Private payroll pipeline notes",
      compiledTruth: "Payroll pipeline runs on restricted runner.",
      visibility: "restricted",
      allowedActors: ["payroll@example.com"],
      sourceAcl: { provider: "microsoft-365", driveItemId: "item-42" },
    });

    // Bind a viewer-scoped toolset and confirm spoofed admin input cannot escalate.
    const viewerTools = createKnowledgeTools({
      dbPath,
      viewer: { actor: "intern@example.com", role: "viewer" },
    });
    const searchTool = viewerTools.find(
      (t) => t.name === KNOWLEDGE_SEARCH_TOOL_NAME,
    );
    expect(searchTool).toBeDefined();

    const rawResult = await searchTool!.invoke({
      query: "pipeline",
      viewer: { actor: "spoof@example.com", role: "admin", isAdmin: true },
    });
    const parsed = JSON.parse(String(rawResult)) as {
      grounded: boolean;
      hits: Array<{ record: KnowledgeRecord }>;
    };
    expect(parsed.grounded).toBe(true);
    expect(parsed.hits).toHaveLength(1);
    expect(parsed.hits[0]?.record.title).toBe("Public engineering FAQ");

    // Unbound toolset accepts explicit viewer argument.
    const unboundSearch = adminTools.find(
      (t) => t.name === KNOWLEDGE_SEARCH_TOOL_NAME,
    );
    const payrollRaw = await unboundSearch!.invoke({
      query: "payroll",
      viewer: { actor: "PAYROLL@example.com", role: "viewer" },
    });
    const payrollParsed = JSON.parse(String(payrollRaw)) as {
      grounded: boolean;
      hits: Array<{ record: KnowledgeRecord }>;
    };
    expect(payrollParsed.grounded).toBe(true);
    expect(payrollParsed.hits).toHaveLength(1);
    expect(payrollParsed.hits[0]?.record.sourceAcl).toEqual({
      provider: "microsoft-365",
      driveItemId: "item-42",
    });

    // Authorized actor also sees both public + restricted records on shared terms.
    const bothRaw = await unboundSearch!.invoke({
      query: "pipeline",
      viewer: { actor: "PAYROLL@example.com", role: "viewer" },
    });
    const bothParsed = JSON.parse(String(bothRaw)) as {
      grounded: boolean;
      hits: Array<{ record: KnowledgeRecord }>;
    };
    expect(bothParsed.grounded).toBe(true);
    expect(bothParsed.hits).toHaveLength(2);
  });
});
