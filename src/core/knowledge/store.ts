import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import matter from "gray-matter";
import { knowledgeDbPath } from "../utils/paths.js";
import { embedKnowledgeText } from "./embeddings.js";
import {
  AUTHORITY_WEIGHTS,
  KnowledgeRecordInputSchema,
  RECORD_VISIBILITIES,
  type KnowledgeAuthority,
  type KnowledgeCitation,
  type KnowledgeEntityType,
  type KnowledgeEvent,
  type KnowledgeEventType,
  type KnowledgeRecord,
  type KnowledgeRecordInput,
  type KnowledgeScope,
  type KnowledgeSearchHit,
  type KnowledgeSearchResponse,
  type KnowledgeStatus,
  type KnowledgeViewerContext,
  type RecordVisibility,
} from "./schema.js";

function slugify(value: string): string {
  const base = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `item-${randomUUID().slice(0, 8)}`;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function escapeFtsQuery(query: string): string {
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/[^a-zA-Z0-9_-]/g, ""))
    .filter(Boolean);
  if (tokens.length === 0) {
    return "";
  }
  return tokens.map((token) => `"${token}"*`).join(" OR ");
}

type RecordRow = {
  id: string;
  scope: KnowledgeScope;
  type: KnowledgeEntityType;
  slug: string;
  title: string;
  compiled_truth: string;
  authority: KnowledgeAuthority;
  authority_weight: number;
  status: KnowledgeStatus;
  supersedes_id: string | null;
  entity_scope: string;
  source: string;
  tags_json: string;
  embedding_json: string | null;
  visibility: string | null;
  allowed_roles: string | null;
  allowed_actors: string | null;
  source_acl: string | null;
  created_at: string;
  updated_at: string;
  verified_at: string | null;
};

type EventRow = {
  id: string;
  record_id: string;
  event_type: KnowledgeEventType;
  actor: string;
  note: string;
  payload_json: string | null;
  created_at: string;
};

function parseVisibility(value: string | null | undefined): RecordVisibility {
  if (value && (RECORD_VISIBILITIES as readonly string[]).includes(value)) {
    return value as RecordVisibility;
  }
  return "org";
}

function parseOptionalStringArray(
  raw: string | null | undefined,
): string[] | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseOptionalJsonObject(
  raw: string | null | undefined,
): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Evaluates whether `viewer` is permitted to read `record` under per-record ACL rules.
 *
 * - Omitted/undefined `viewer` returns `true` for local single-user backward compatibility.
 * - Admin viewers (`isAdmin === true` or `role === "admin"`) always have access.
 * - `"org"` visibility (or unset) is readable by any viewer.
 * - `"role"` visibility requires matching `allowedRoles` or `allowedActors` (case-insensitive).
 * - `"restricted"` visibility requires matching `allowedActors` or explicit `allowedRoles` (case-insensitive).
 */
export function canAccessKnowledgeRecord(
  record: Pick<
    KnowledgeRecord,
    "visibility" | "allowedRoles" | "allowedActors"
  >,
  viewer?: KnowledgeViewerContext,
): boolean {
  if (!viewer) {
    return true;
  }
  const viewerRole = viewer.role?.trim().toLowerCase() || undefined;
  if (viewer.isAdmin === true || viewerRole === "admin") {
    return true;
  }
  const visibility: RecordVisibility = record.visibility ?? "org";
  if (visibility === "org") {
    return true;
  }
  const viewerActor = viewer.actor?.trim().toLowerCase() || undefined;
  const matchesRole = Boolean(
    viewerRole &&
    record.allowedRoles?.some(
      (role) => role.trim().toLowerCase() === viewerRole,
    ),
  );
  const matchesActor = Boolean(
    viewerActor &&
    record.allowedActors?.some(
      (actor) => actor.trim().toLowerCase() === viewerActor,
    ),
  );
  if (visibility === "role") {
    return matchesRole || matchesActor;
  }
  return matchesActor || matchesRole;
}

function rowToRecord(row: RecordRow): KnowledgeRecord {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags_json) as unknown;
    if (Array.isArray(parsed)) {
      tags = parsed.filter((t): t is string => typeof t === "string");
    }
  } catch {
    tags = [];
  }
  let embedding: number[] | undefined;
  if (row.embedding_json) {
    try {
      const parsed = JSON.parse(row.embedding_json) as unknown;
      if (Array.isArray(parsed)) {
        embedding = parsed.filter((n): n is number => typeof n === "number");
      }
    } catch {
      embedding = undefined;
    }
  }
  const visibility = parseVisibility(row.visibility);
  const allowedRoles = parseOptionalStringArray(row.allowed_roles);
  const allowedActors = parseOptionalStringArray(row.allowed_actors);
  const sourceAcl = parseOptionalJsonObject(row.source_acl);
  return {
    id: row.id,
    scope: row.scope,
    type: row.type,
    slug: row.slug,
    title: row.title,
    compiledTruth: row.compiled_truth,
    authority: row.authority,
    authorityWeight: row.authority_weight,
    status: row.status,
    ...(row.supersedes_id ? { supersedesId: row.supersedes_id } : {}),
    entityScope: row.entity_scope,
    source: row.source,
    tags,
    ...(embedding ? { embedding } : {}),
    visibility,
    ...(allowedRoles !== undefined ? { allowedRoles } : {}),
    ...(allowedActors !== undefined ? { allowedActors } : {}),
    ...(sourceAcl !== undefined ? { sourceAcl } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.verified_at ? { verifiedAt: row.verified_at } : {}),
  };
}

function rowToEvent(row: EventRow): KnowledgeEvent {
  let payload: Record<string, unknown> | undefined;
  if (row.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      payload = undefined;
    }
  }
  return {
    id: row.id,
    recordId: row.record_id,
    eventType: row.event_type,
    actor: row.actor,
    note: row.note,
    ...(payload ? { payload } : {}),
    createdAt: row.created_at,
  };
}

function toCitation(record: KnowledgeRecord): KnowledgeCitation {
  return {
    id: record.id,
    slug: record.slug,
    title: record.title,
    type: record.type,
    scope: record.scope,
    authority: record.authority,
    status: record.status,
    source: record.source,
    updatedAt: record.updatedAt,
  };
}

export type KnowledgeSearchOptions = {
  scopes?: readonly KnowledgeScope[];
  types?: readonly KnowledgeEntityType[];
  entityScope?: string;
  includeSuperseded?: boolean;
  limit?: number;
  queryEmbedding?: readonly number[];
  viewer?: KnowledgeViewerContext;
};

export type KnowledgeListOptions = {
  scope?: KnowledgeScope;
  type?: KnowledgeEntityType;
  status?: KnowledgeStatus;
  limit?: number;
  viewer?: KnowledgeViewerContext;
};

/**
 * Local-first SQLite FTS5 + hybrid vector Knowledge & Decision Store.
 * Implements GBrain-style Compiled Truth + Timeline events and River-style
 * authority-weighted superseding decisions with grounded citations.
 */
export class KnowledgeStore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  public constructor(dbPath: string = knowledgeDbPath("project")) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS knowledge_records (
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
        visibility TEXT NOT NULL DEFAULT 'org',
        allowed_roles TEXT,
        allowed_actors TEXT,
        source_acl TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        verified_at TEXT
      );

      CREATE TABLE IF NOT EXISTS knowledge_events (
        id TEXT PRIMARY KEY,
        record_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        note TEXT NOT NULL,
        payload_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_knowledge_events_record
        ON knowledge_events(record_id, created_at);

      CREATE INDEX IF NOT EXISTS idx_knowledge_records_filter
        ON knowledge_records(scope, type, status, entity_scope);

      CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
        record_id UNINDEXED,
        title,
        compiled_truth,
        tags
      );
    `);
    this.migrateAclColumns();
  }

  private migrateAclColumns(): void {
    const columns = this.db
      .prepare("PRAGMA table_info(knowledge_records)")
      .all() as Array<{ name: string }>;
    const existing = new Set(columns.map((col) => col.name));

    if (!existing.has("visibility")) {
      this.db.exec(
        "ALTER TABLE knowledge_records ADD COLUMN visibility TEXT NOT NULL DEFAULT 'org';",
      );
    }
    if (!existing.has("allowed_roles")) {
      this.db.exec(
        "ALTER TABLE knowledge_records ADD COLUMN allowed_roles TEXT;",
      );
    }
    if (!existing.has("allowed_actors")) {
      this.db.exec(
        "ALTER TABLE knowledge_records ADD COLUMN allowed_actors TEXT;",
      );
    }
    if (!existing.has("source_acl")) {
      this.db.exec("ALTER TABLE knowledge_records ADD COLUMN source_acl TEXT;");
    }
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_knowledge_records_visibility ON knowledge_records(visibility);",
    );
  }

  public close(): void {
    this.db.close();
  }

  private appendEvent(
    recordId: string,
    eventType: KnowledgeEventType,
    actor: string,
    note: string,
    payload?: Record<string, unknown>,
  ): KnowledgeEvent {
    const event: KnowledgeEvent = {
      id: randomUUID(),
      recordId,
      eventType,
      actor,
      note,
      ...(payload ? { payload } : {}),
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO knowledge_events (id, record_id, event_type, actor, note, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.recordId,
        event.eventType,
        event.actor,
        event.note,
        payload ? JSON.stringify(payload) : null,
        event.createdAt,
      );
    return event;
  }

  private syncFts(record: KnowledgeRecord): void {
    this.db
      .prepare("DELETE FROM knowledge_fts WHERE record_id = ?")
      .run(record.id);
    this.db
      .prepare(
        "INSERT INTO knowledge_fts (record_id, title, compiled_truth, tags) VALUES (?, ?, ?, ?)",
      )
      .run(
        record.id,
        record.title,
        record.compiledTruth,
        record.tags.join(" "),
      );
  }

  public getRecord(
    idOrSlug: string,
    viewer?: KnowledgeViewerContext,
  ): KnowledgeRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM knowledge_records WHERE id = ? OR slug = ? LIMIT 1",
      )
      .get(idOrSlug, idOrSlug) as RecordRow | undefined;
    if (!row) {
      return null;
    }
    const record = rowToRecord(row);
    if (!canAccessKnowledgeRecord(record, viewer)) {
      return null;
    }
    return record;
  }

  public getEntityWithTimeline(
    idOrSlug: string,
    viewer?: KnowledgeViewerContext,
  ): { record: KnowledgeRecord; timeline: KnowledgeEvent[] } | null {
    const record = this.getRecord(idOrSlug, viewer);
    if (!record) {
      return null;
    }
    const rows = this.db
      .prepare(
        "SELECT * FROM knowledge_events WHERE record_id = ? ORDER BY created_at ASC",
      )
      .all(record.id) as EventRow[];
    return {
      record,
      timeline: rows.map(rowToEvent),
    };
  }

  public getEntity(
    idOrSlug: string,
    viewer?: KnowledgeViewerContext,
  ): { record: KnowledgeRecord; timeline: KnowledgeEvent[] } | null {
    return this.getEntityWithTimeline(idOrSlug, viewer);
  }

  public upsertRecord(input: KnowledgeRecordInput): KnowledgeRecord {
    const parsed = KnowledgeRecordInputSchema.parse(input);
    const now = new Date().toISOString();
    const slug = parsed.slug ?? `${parsed.type}:${slugify(parsed.title)}`;
    const existing = parsed.id
      ? this.getRecord(parsed.id)
      : this.getRecord(slug);

    const id = existing?.id ?? parsed.id ?? randomUUID();
    const authorityWeight = AUTHORITY_WEIGHTS[parsed.authority];
    const verifiedAt =
      parsed.status === "confirmed"
        ? (existing?.verifiedAt ?? now)
        : existing?.verifiedAt;
    const createdAt = existing?.createdAt ?? now;
    const computedEmbedding =
      parsed.embedding ??
      embedKnowledgeText(
        `${parsed.title} ${parsed.compiledTruth} ${parsed.tags.join(" ")}`,
      );
    const visibility: RecordVisibility =
      parsed.visibility ?? existing?.visibility ?? "org";
    const allowedRoles =
      parsed.allowedRoles !== undefined
        ? parsed.allowedRoles
        : existing?.allowedRoles;
    const allowedActors =
      parsed.allowedActors !== undefined
        ? parsed.allowedActors
        : existing?.allowedActors;
    const sourceAcl =
      parsed.sourceAcl !== undefined ? parsed.sourceAcl : existing?.sourceAcl;

    if (parsed.supersedesId && parsed.supersedesId !== id) {
      const prior = this.getRecord(parsed.supersedesId);
      if (prior && prior.status !== "superseded") {
        this.db
          .prepare(
            "UPDATE knowledge_records SET status = 'superseded', updated_at = ? WHERE id = ?",
          )
          .run(now, prior.id);
        this.appendEvent(
          prior.id,
          "superseded",
          parsed.actor,
          `Superseded by ${slug} (${id})`,
          { supersededById: id, supersededBySlug: slug },
        );
      }
    }

    if (existing) {
      this.db
        .prepare(
          `UPDATE knowledge_records
           SET scope = ?, type = ?, slug = ?, title = ?, compiled_truth = ?,
               authority = ?, authority_weight = ?, status = ?, supersedes_id = ?,
               entity_scope = ?, source = ?, tags_json = ?, embedding_json = ?,
               visibility = ?, allowed_roles = ?, allowed_actors = ?, source_acl = ?,
               updated_at = ?, verified_at = ?
           WHERE id = ?`,
        )
        .run(
          parsed.scope,
          parsed.type,
          slug,
          parsed.title,
          parsed.compiledTruth,
          parsed.authority,
          authorityWeight,
          parsed.status,
          parsed.supersedesId ?? null,
          parsed.entityScope,
          parsed.source,
          JSON.stringify(parsed.tags),
          JSON.stringify(computedEmbedding),
          visibility,
          allowedRoles !== undefined ? JSON.stringify(allowedRoles) : null,
          allowedActors !== undefined ? JSON.stringify(allowedActors) : null,
          sourceAcl !== undefined ? JSON.stringify(sourceAcl) : null,
          now,
          verifiedAt ?? null,
          id,
        );
      this.appendEvent(
        id,
        parsed.status === "confirmed" ? "confirmed" : "updated",
        parsed.actor,
        `Updated compiled truth (${parsed.authority}, source: ${parsed.source})`,
        { previousTruth: existing.compiledTruth },
      );
    } else {
      this.db
        .prepare(
          `INSERT INTO knowledge_records (
             id, scope, type, slug, title, compiled_truth, authority,
             authority_weight, status, supersedes_id, entity_scope, source,
             tags_json, embedding_json, visibility, allowed_roles, allowed_actors,
             source_acl, created_at, updated_at, verified_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          parsed.scope,
          parsed.type,
          slug,
          parsed.title,
          parsed.compiledTruth,
          parsed.authority,
          authorityWeight,
          parsed.status,
          parsed.supersedesId ?? null,
          parsed.entityScope,
          parsed.source,
          JSON.stringify(parsed.tags),
          JSON.stringify(computedEmbedding),
          visibility,
          allowedRoles !== undefined ? JSON.stringify(allowedRoles) : null,
          allowedActors !== undefined ? JSON.stringify(allowedActors) : null,
          sourceAcl !== undefined ? JSON.stringify(sourceAcl) : null,
          createdAt,
          now,
          verifiedAt ?? null,
        );
      this.appendEvent(
        id,
        "created",
        parsed.actor,
        `Created ${parsed.type} (${parsed.authority}, source: ${parsed.source})`,
      );
    }

    const saved = this.getRecord(id)!;
    this.syncFts(saved);
    return saved;
  }

  /** Marks an entry as disputed (`candidate`) pending owner verification. */
  public flagWrong(
    idOrSlug: string,
    actor: string,
    reason: string,
  ): KnowledgeRecord | null {
    const record = this.getRecord(idOrSlug);
    if (!record) {
      return null;
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE knowledge_records SET status = 'candidate', updated_at = ? WHERE id = ?",
      )
      .run(now, record.id);
    this.appendEvent(record.id, "flagged_wrong", actor, reason);
    const updated = this.getRecord(record.id)!;
    this.syncFts(updated);
    return updated;
  }

  /**
   * Completes the 1-click correction loop: supersedes the wrong record and
   * promotes the owner-confirmed truth as a confirmed, high-authority fact.
   */
  public confirmCorrection(params: {
    recordId: string;
    correctedTruth: string;
    actor: string;
    authority?: KnowledgeAuthority;
    source?: string;
  }): KnowledgeRecord {
    const existing = this.getRecord(params.recordId);
    if (!existing) {
      throw new Error(`Knowledge record '${params.recordId}' not found.`);
    }
    const corrected = this.upsertRecord({
      scope: existing.scope,
      type: existing.type,
      slug: `${existing.slug}-v-${Date.now().toString(36)}`,
      title: existing.title,
      compiledTruth: params.correctedTruth,
      authority: params.authority ?? "owner",
      status: "confirmed",
      supersedesId: existing.id,
      entityScope: existing.entityScope,
      source: params.source ?? `correction:${params.actor}`,
      actor: params.actor,
      tags: [...new Set([...existing.tags, "must-cite", "corrected"])],
      ...(existing.visibility ? { visibility: existing.visibility } : {}),
      ...(existing.allowedRoles ? { allowedRoles: existing.allowedRoles } : {}),
      ...(existing.allowedActors
        ? { allowedActors: existing.allowedActors }
        : {}),
      ...(existing.sourceAcl ? { sourceAcl: existing.sourceAcl } : {}),
    });
    this.appendEvent(
      corrected.id,
      "corrected",
      params.actor,
      `Confirmed correction superseding ${existing.id}`,
      { supersedesId: existing.id },
    );
    return corrected;
  }

  public listRecords(options?: KnowledgeListOptions): KnowledgeRecord[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (options?.scope) {
      clauses.push("scope = ?");
      args.push(options.scope);
    }
    if (options?.type) {
      clauses.push("type = ?");
      args.push(options.type);
    }
    if (options?.status) {
      clauses.push("status = ?");
      args.push(options.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = options?.limit ?? 100;
    if (options?.viewer) {
      const rows = this.db
        .prepare(
          `SELECT * FROM knowledge_records ${where} ORDER BY authority_weight DESC, updated_at DESC`,
        )
        .all(...args) as RecordRow[];
      const authorized: KnowledgeRecord[] = [];
      for (const row of rows) {
        const record = rowToRecord(row);
        if (canAccessKnowledgeRecord(record, options.viewer)) {
          authorized.push(record);
          if (authorized.length >= limit) {
            break;
          }
        }
      }
      return authorized;
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM knowledge_records ${where} ORDER BY authority_weight DESC, updated_at DESC LIMIT ?`,
      )
      .all(...args, limit) as RecordRow[];
    return rows.map(rowToRecord);
  }

  /**
   * Grounded hybrid search (FTS5 BM25 + optional cosine vector RRF + authority
   * weight + recency decay). Returns `grounded: false` when no matching
   * verified record exists so agents never fabricate unsupported facts.
   */
  public search(
    query: string,
    options: KnowledgeSearchOptions = {},
  ): KnowledgeSearchResponse {
    const limit = Math.max(1, Math.min(options.limit ?? 8, 50));
    const includeSuperseded = options.includeSuperseded ?? false;

    const filterClauses: string[] = [];
    const filterArgs: string[] = [];
    if (!includeSuperseded) {
      filterClauses.push("status != 'superseded'");
    }
    if (options.scopes && options.scopes.length > 0) {
      filterClauses.push(
        `scope IN (${options.scopes.map(() => "?").join(", ")})`,
      );
      filterArgs.push(...options.scopes);
    }
    if (options.types && options.types.length > 0) {
      filterClauses.push(
        `type IN (${options.types.map(() => "?").join(", ")})`,
      );
      filterArgs.push(...options.types);
    }
    if (options.entityScope) {
      filterClauses.push("(entity_scope = ? OR entity_scope = 'global')");
      filterArgs.push(options.entityScope);
    }

    const whereClause =
      filterClauses.length > 0 ? `WHERE ${filterClauses.join(" AND ")}` : "";
    const candidates = (
      this.db
        .prepare(`SELECT * FROM knowledge_records ${whereClause}`)
        .all(...filterArgs) as RecordRow[]
    )
      .map(rowToRecord)
      .filter((record) => canAccessKnowledgeRecord(record, options.viewer));

    if (candidates.length === 0) {
      return {
        grounded: false,
        message:
          "I don't have verified information on that in the knowledge store.",
        hits: [],
      };
    }

    const candidateById = new Map(candidates.map((c) => [c.id, c]));
    const ftsRanks = new Map<string, number>();
    const ftsExpr = escapeFtsQuery(query);
    if (ftsExpr) {
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT record_id, bm25(knowledge_fts) AS rank
             FROM knowledge_fts
             WHERE knowledge_fts MATCH ?
             ORDER BY rank ASC
             LIMIT 500`,
          )
          .all(ftsExpr) as Array<{ record_id: string; rank: number }>;
        let pos = 1;
        for (const row of ftsRows) {
          if (candidateById.has(row.record_id)) {
            ftsRanks.set(row.record_id, pos++);
            if (pos > 50) {
              break;
            }
          }
        }
      } catch {
        // Ignore malformed FTS syntax and fall back to substring/vector matching.
      }
    }

    const vectorRanks = new Map<string, number>();
    const effectiveQueryEmbedding =
      options.queryEmbedding && options.queryEmbedding.length > 0
        ? options.queryEmbedding
        : query.trim()
          ? embedKnowledgeText(query)
          : undefined;
    if (effectiveQueryEmbedding && effectiveQueryEmbedding.length > 0) {
      const minSim = options.queryEmbedding ? 0.15 : 0.3;
      const scored = candidates
        .filter((c) => c.embedding && c.embedding.length > 0)
        .map((c) => ({
          id: c.id,
          sim: cosineSimilarity(effectiveQueryEmbedding, c.embedding!),
        }))
        .filter((item) => item.sim > minSim)
        .sort((a, b) => b.sim - a.sim);
      scored.forEach((item, idx) => vectorRanks.set(item.id, idx + 1));
    }

    const qLower = query.trim().toLowerCase();
    const nowMs = Date.now();
    const hits: KnowledgeSearchHit[] = [];

    for (const record of candidates) {
      const ftsRank = ftsRanks.get(record.id);
      const vecRank = vectorRanks.get(record.id);

      let rrf = 0;
      if (ftsRank !== undefined) {
        rrf += 1 / (60 + ftsRank);
      }
      if (vecRank !== undefined) {
        rrf += 1 / (60 + vecRank);
      }

      // Lexical fallback when FTS prefix doesn't hit (e.g., partial infix)
      if (rrf === 0 && qLower) {
        const hay =
          `${record.title} ${record.compiledTruth} ${record.tags.join(" ")}`.toLowerCase();
        if (hay.includes(qLower)) {
          rrf += 0.012;
        }
      }

      if (qLower && rrf === 0) {
        continue;
      }

      const authorityBoost = 1 + record.authorityWeight / 200;
      const statusMultiplier =
        record.status === "confirmed"
          ? 1.25
          : record.status === "candidate"
            ? 0.85
            : 0.4;
      const ageDays = Math.max(
        0,
        (nowMs - (Date.parse(record.updatedAt) || nowMs)) / 86_400_000,
      );
      const recencyMultiplier = 1 / (1 + ageDays / 180);

      const finalScore =
        (rrf || 0.01) * authorityBoost * statusMultiplier * recencyMultiplier;

      hits.push({
        record,
        score: Number(finalScore.toFixed(6)),
        citation: toCitation(record),
      });
    }

    hits.sort((a, b) => b.score - a.score);
    const sliced = hits.slice(0, limit);

    if (sliced.length === 0) {
      return {
        grounded: false,
        message:
          "I don't have verified information on that in the knowledge store.",
        hits: [],
      };
    }

    return {
      grounded: true,
      hits: sliced,
    };
  }

  /** Exports all active records as human-readable Markdown files under `vaultDir`. */
  public exportMarkdownVault(vaultDir: string): number {
    const records = this.listRecords({ limit: 5_000 }).filter(
      (r) => r.status !== "superseded",
    );
    let count = 0;
    for (const record of records) {
      const typeDir = join(vaultDir, record.type);
      mkdirSync(typeDir, { recursive: true });
      const fileSlug = slugify(record.slug);
      const filePath = join(typeDir, `${fileSlug}.md`);
      const frontmatter = [
        "---",
        `id: ${JSON.stringify(record.id)}`,
        `scope: ${JSON.stringify(record.scope)}`,
        `type: ${JSON.stringify(record.type)}`,
        `slug: ${JSON.stringify(record.slug)}`,
        `title: ${JSON.stringify(record.title)}`,
        `authority: ${JSON.stringify(record.authority)}`,
        `status: ${JSON.stringify(record.status)}`,
        `entityScope: ${JSON.stringify(record.entityScope)}`,
        `source: ${JSON.stringify(record.source)}`,
        `tags: ${JSON.stringify(record.tags)}`,
        `visibility: ${JSON.stringify(record.visibility ?? "org")}`,
        ...(record.allowedRoles
          ? [`allowedRoles: ${JSON.stringify(record.allowedRoles)}`]
          : []),
        ...(record.allowedActors
          ? [`allowedActors: ${JSON.stringify(record.allowedActors)}`]
          : []),
        ...(record.sourceAcl
          ? [`sourceAcl: ${JSON.stringify(record.sourceAcl)}`]
          : []),
        `updatedAt: ${JSON.stringify(record.updatedAt)}`,
        "---",
        "",
        `# ${record.title}`,
        "",
        record.compiledTruth,
        "",
      ].join("\n");
      writeFileSync(filePath, frontmatter, "utf8");
      count++;
    }
    return count;
  }

  /** Imports Markdown files with YAML frontmatter from `vaultDir` into the store. */
  public importMarkdownVault(
    vaultDir: string,
    defaultScope: KnowledgeScope = "project",
  ): number {
    if (!existsSync(vaultDir)) {
      return 0;
    }
    let imported = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.toLowerCase().endsWith(".md")) {
          continue;
        }
        try {
          const parsed = matter(readFileSync(full, "utf8"));
          const data = parsed.data ?? {};
          const title =
            typeof data.title === "string" && data.title.trim()
              ? data.title.trim()
              : entry.name.replace(/\.md$/i, "");
          const truth = parsed.content.replace(/^#\s+.*\n+/m, "").trim();
          if (!truth) {
            continue;
          }
          this.upsertRecord({
            ...(typeof data.id === "string" ? { id: data.id } : {}),
            scope: (data.scope as KnowledgeScope) ?? defaultScope,
            type: (data.type as KnowledgeEntityType) ?? "note",
            ...(typeof data.slug === "string" ? { slug: data.slug } : {}),
            title,
            compiledTruth: truth,
            authority: (data.authority as KnowledgeAuthority) ?? "member",
            status: (data.status as KnowledgeStatus) ?? "confirmed",
            entityScope:
              typeof data.entityScope === "string"
                ? data.entityScope
                : "global",
            source:
              typeof data.source === "string" ? data.source : `vault:${full}`,
            tags: Array.isArray(data.tags)
              ? data.tags.filter((t): t is string => typeof t === "string")
              : [],
            ...(typeof data.visibility === "string" &&
            (RECORD_VISIBILITIES as readonly string[]).includes(data.visibility)
              ? { visibility: data.visibility as RecordVisibility }
              : {}),
            ...(Array.isArray(data.allowedRoles)
              ? {
                  allowedRoles: data.allowedRoles.filter(
                    (r): r is string => typeof r === "string",
                  ),
                }
              : {}),
            ...(Array.isArray(data.allowedActors)
              ? {
                  allowedActors: data.allowedActors.filter(
                    (a): a is string => typeof a === "string",
                  ),
                }
              : {}),
            ...(data.sourceAcl &&
            typeof data.sourceAcl === "object" &&
            !Array.isArray(data.sourceAcl)
              ? { sourceAcl: data.sourceAcl as Record<string, unknown> }
              : {}),
            actor: "vault-sync",
          });
          imported++;
        } catch {
          continue;
        }
      }
    };
    walk(vaultDir);
    return imported;
  }
}
