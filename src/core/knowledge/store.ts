import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import matter from "gray-matter";
import { resolveActorRole } from "../governance/rbac.js";
import { knowledgeDbPath, localOrgPath } from "../utils/paths.js";
import {
  embedKnowledgeText,
  hasCustomEmbeddingProvider,
} from "./embeddings.js";
import {
  buildRecordSignalProfile,
  computeAutoLinkCandidate,
  normalizeEntityTitle,
} from "./graph.js";
import {
  AUTHORITY_WEIGHTS,
  EntityLinkInputSchema,
  KnowledgeRecordInputSchema,
  RECORD_VISIBILITIES,
  type EntityGraphOptions,
  type EntityGraphResult,
  type EntityLink,
  type EntityLinkInput,
  type EntityRelation,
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

const KNOWLEDGE_SCHEMA_VERSION = 2;
const SQLITE_BUSY_TIMEOUT_MS = 5_000;

const requireSqlite = createRequire(import.meta.url);
let cachedDatabaseSync: typeof DatabaseSyncType | null = null;

function getDatabaseSync(): typeof DatabaseSyncType {
  if (!cachedDatabaseSync) {
    cachedDatabaseSync = (
      requireSqlite("node:sqlite") as { DatabaseSync: typeof DatabaseSyncType }
    ).DatabaseSync;
  }
  return cachedDatabaseSync;
}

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

type EntityLinkRow = {
  id: string;
  from_id: string;
  to_id: string;
  relation: EntityRelation;
  weight: number;
  evidence: string | null;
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
 * Fail-closed semantics:
 * - `"org"` visibility (or unset) is readable by any viewer (including unauthenticated / omitted `viewer`).
 * - Omitted/unauthenticated `viewer` fails closed (`false`) on `"role"` and `"restricted"` records.
 * - Admin viewers (`isAdmin === true` or `role === "admin"`) always have access.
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
  const viewerRole = viewer?.role?.trim().toLowerCase() || undefined;
  if (viewer?.isAdmin === true || viewerRole === "admin") {
    return true;
  }
  const visibility: RecordVisibility = record.visibility ?? "org";
  if (visibility === "org") {
    return true;
  }
  if (!viewer) {
    return false;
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

/**
 * Maps a trusted viewer context to its maximum permitted knowledge write/correction authority.
 * Returns `null` when the viewer is unauthenticated or holds a read-only `"viewer"` role.
 */
export function maxAuthorityForViewer(
  viewer?: KnowledgeViewerContext,
): KnowledgeAuthority | null {
  if (!viewer) {
    return null;
  }
  const role = viewer.role?.trim().toLowerCase();
  if (viewer.isAdmin === true || role === "admin" || role === "owner") {
    return "owner";
  }
  if (role === "approver" || role === "lead") {
    return "lead";
  }
  if (role === "operator" || role === "member") {
    return "member";
  }
  if (role === "viewer") {
    return null;
  }
  if (viewer.actor?.trim()) {
    return "member";
  }
  return null;
}

/**
 * Resolves a trusted `KnowledgeViewerContext` strictly from host configuration or
 * server environment variables — never from LLM tool arguments.
 */
export function resolveTrustedViewerContext(options?: {
  viewer?: KnowledgeViewerContext;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}): KnowledgeViewerContext | undefined {
  if (options?.viewer) {
    return options.viewer;
  }
  const env = options?.env ?? process.env;
  const actor = env.HOOMAN_VIEWER_ACTOR?.trim() || undefined;
  let role = env.HOOMAN_VIEWER_ROLE?.trim() || undefined;
  const adminFlag = env.HOOMAN_VIEWER_ADMIN?.trim().toLowerCase();
  const isAdmin = adminFlag === "1" || adminFlag === "true";

  if (!actor && !role && !isAdmin) {
    return undefined;
  }

  if (actor && !role) {
    const peopleJson = join(localOrgPath(options?.cwd), "people.json");
    if (existsSync(peopleJson)) {
      role = resolveActorRole({
        actor,
        cwd: options?.cwd,
        defaultRole: "viewer",
      });
    }
  }

  return {
    ...(actor ? { actor } : {}),
    ...(role ? { role } : {}),
    ...(isAdmin ? { isAdmin: true } : {}),
  };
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

function rowToEntityLink(row: EntityLinkRow): EntityLink {
  return {
    id: row.id,
    fromId: row.from_id,
    toId: row.to_id,
    relation: row.relation,
    weight: row.weight,
    ...(row.evidence ? { evidence: row.evidence } : {}),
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

export type KnowledgeWriteOptions = {
  viewer?: KnowledgeViewerContext;
  enforceAcl?: boolean;
};

/**
 * Local-first SQLite FTS5 + hybrid vector Knowledge & Decision Store.
 * Implements GBrain-style Compiled Truth + Timeline events and River-style
 * authority-weighted superseding decisions with grounded citations.
 */
export class KnowledgeStore {
  private readonly db: DatabaseSyncType;
  public readonly dbPath: string;

  public constructor(dbPath: string = knowledgeDbPath("project")) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    const DatabaseSync = getDatabaseSync();
    this.db = new DatabaseSync(dbPath, { timeout: SQLITE_BUSY_TIMEOUT_MS });
    this.initSchema();
  }

  private initSchema(): void {
    const versionRow = this.db.prepare("PRAGMA user_version").get() as
      { user_version?: number } | undefined;
    const currentVersion = versionRow?.user_version ?? 0;
    if (currentVersion >= KNOWLEDGE_SCHEMA_VERSION) {
      return;
    }

    if (this.dbPath !== ":memory:") {
      const jm = this.db.prepare("PRAGMA journal_mode").get() as
        { journal_mode?: string } | undefined;
      if (jm?.journal_mode?.toLowerCase() !== "wal") {
        this.db.exec("PRAGMA journal_mode = WAL;");
      }
    }

    this.db.exec(`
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

      CREATE TABLE IF NOT EXISTS entity_links (
        id TEXT PRIMARY KEY,
        from_id TEXT NOT NULL,
        to_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 1.0,
        evidence TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(from_id, to_id, relation)
      );

      CREATE INDEX IF NOT EXISTS idx_entity_links_from
        ON entity_links(from_id);

      CREATE INDEX IF NOT EXISTS idx_entity_links_to
        ON entity_links(to_id);
    `);
    this.migrateAclColumns();
    this.db.exec(`PRAGMA user_version = ${KNOWLEDGE_SCHEMA_VERSION};`);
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

  public getBusyTimeoutMs(): number {
    const row = this.db.prepare("PRAGMA busy_timeout").get() as
      { timeout?: number; busy_timeout?: number } | undefined;
    return row?.timeout ?? row?.busy_timeout ?? 0;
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

  private getRecordRaw(idOrSlug: string): KnowledgeRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM knowledge_records WHERE id = ? OR slug = ? LIMIT 1",
      )
      .get(idOrSlug, idOrSlug) as RecordRow | undefined;
    if (!row) {
      return null;
    }
    return rowToRecord(row);
  }

  public getRecord(
    idOrSlug: string,
    viewer?: KnowledgeViewerContext,
  ): KnowledgeRecord | null {
    const record = this.getRecordRaw(idOrSlug);
    if (!record) {
      return null;
    }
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

  public upsertRecord(
    input: KnowledgeRecordInput,
    options?: KnowledgeWriteOptions,
  ): KnowledgeRecord {
    const parsed = KnowledgeRecordInputSchema.parse(input);
    const now = new Date().toISOString();
    const slug = parsed.slug ?? `${parsed.type}:${slugify(parsed.title)}`;
    const existingById = parsed.id ? this.getRecordRaw(parsed.id) : null;
    const existingBySlug = this.getRecordRaw(slug);
    const existing = existingById ?? existingBySlug;

    let effectiveAuthority: KnowledgeAuthority = parsed.authority;

    if (options?.enforceAcl) {
      const viewerRole = options.viewer?.role?.trim().toLowerCase();
      if (viewerRole === "viewer") {
        throw new Error(
          "Access denied: read-only viewer role cannot modify knowledge records.",
        );
      }
      const maxAuth = maxAuthorityForViewer(options.viewer);
      if (!maxAuth && parsed.visibility && parsed.visibility !== "org") {
        throw new Error(
          `Access denied: unauthenticated caller cannot set '${parsed.visibility}' ACL visibility.`,
        );
      }
      const maxAllowedAuth: KnowledgeAuthority = maxAuth ?? "member";
      const maxAllowedWeight = AUTHORITY_WEIGHTS[maxAllowedAuth];

      if (AUTHORITY_WEIGHTS[effectiveAuthority] > maxAllowedWeight) {
        effectiveAuthority = maxAllowedAuth;
      }

      for (const target of [existing, existingBySlug]) {
        if (!target) {
          continue;
        }
        if (!canAccessKnowledgeRecord(target, options.viewer)) {
          throw new Error(
            `Access denied: cannot overwrite restricted knowledge record '${target.slug}'.`,
          );
        }
        if (maxAllowedWeight < target.authorityWeight) {
          throw new Error(
            `Insufficient authority ('${maxAllowedAuth}') to overwrite '${target.authority}' knowledge record '${target.slug}'.`,
          );
        }
      }
    }

    if (
      existingById &&
      existingBySlug &&
      existingBySlug.id !== existingById.id
    ) {
      throw new Error(
        `Cannot assign slug '${slug}' to knowledge record '${existingById.id}': slug is already used by '${existingBySlug.id}'.`,
      );
    }

    const id = existing?.id ?? parsed.id ?? randomUUID();
    const authorityWeight = AUTHORITY_WEIGHTS[effectiveAuthority];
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
      const prior = this.getRecordRaw(parsed.supersedesId);
      if (prior) {
        if (options?.enforceAcl) {
          if (!canAccessKnowledgeRecord(prior, options.viewer)) {
            throw new Error(
              `Access denied: cannot supersede restricted knowledge record '${parsed.supersedesId}'.`,
            );
          }
          const maxAuth = maxAuthorityForViewer(options.viewer);
          const maxAllowedWeight = AUTHORITY_WEIGHTS[maxAuth ?? "member"];
          if (maxAllowedWeight < prior.authorityWeight) {
            throw new Error(
              `Insufficient authority to supersede '${prior.authority}' knowledge record '${prior.id}'.`,
            );
          }
        }
        if (prior.status !== "superseded") {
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
          effectiveAuthority,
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
        `Updated compiled truth (${effectiveAuthority}, source: ${parsed.source})`,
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
          effectiveAuthority,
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
        `Created ${parsed.type} (${effectiveAuthority}, source: ${parsed.source})`,
      );
    }

    const saved = this.getRecordRaw(id)!;
    this.syncFts(saved);
    try {
      this.autoLinkRecord(saved.id);
    } catch {
      // Best-effort auto-linking never blocks record persistence.
    }
    return saved;
  }

  /**
   * Creates or updates a directed relationship edge between two knowledge records.
   * Idempotent on `(fromId, toId, relation)`.
   */
  public linkRecords(input: EntityLinkInput): EntityLink {
    const parsed = EntityLinkInputSchema.parse(input);
    const fromId = this.getRecordRaw(parsed.fromId)?.id ?? parsed.fromId;
    const toId = this.getRecordRaw(parsed.toId)?.id ?? parsed.toId;
    if (fromId === toId) {
      throw new Error("Cannot link a knowledge record to itself.");
    }
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO entity_links (id, from_id, to_id, relation, weight, evidence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(from_id, to_id, relation) DO UPDATE SET
           weight = excluded.weight,
           evidence = COALESCE(excluded.evidence, entity_links.evidence)`,
      )
      .run(
        id,
        fromId,
        toId,
        parsed.relation,
        parsed.weight,
        parsed.evidence ?? null,
        now,
      );
    const row = this.db
      .prepare(
        `SELECT * FROM entity_links
         WHERE from_id = ? AND to_id = ? AND relation = ?
         LIMIT 1`,
      )
      .get(fromId, toId, parsed.relation) as EntityLinkRow;
    return rowToEntityLink(row);
  }

  /**
   * Deterministically links `recordId` to existing active records sharing
   * normalized entity titles, emails, non-consumer domains, ticket keys,
   * PR/issue references, or @handles across tools.
   */
  public autoLinkRecord(recordId: string): EntityLink[] {
    const record = this.getRecordRaw(recordId);
    if (!record || record.status === "superseded") {
      return [];
    }

    const links: EntityLink[] = [];

    if (record.supersedesId && record.supersedesId !== record.id) {
      const superseded = this.getRecordRaw(record.supersedesId);
      if (superseded) {
        links.push(
          this.linkRecords({
            fromId: record.id,
            toId: superseded.id,
            relation: "supersedes",
            weight: 1.0,
            evidence: "supersedesId",
          }),
        );
      }
    }

    const profile = buildRecordSignalProfile(record);
    const otherRows = this.db
      .prepare(
        `SELECT * FROM knowledge_records
         WHERE id != ? AND status != 'superseded'
         ORDER BY updated_at DESC
         LIMIT 1000`,
      )
      .all(record.id) as RecordRow[];

    for (const row of otherRows) {
      const other = rowToRecord(row);
      const candidate = computeAutoLinkCandidate(
        profile,
        buildRecordSignalProfile(other),
      );
      if (candidate) {
        links.push(this.linkRecords(candidate));
      }
    }

    return links;
  }

  /**
   * Resolves `idOrQuery` (by ID, slug, normalized title, or hybrid search) and
   * traverses the knowledge graph up to `depth` hops (default 2, max 3) via BFS.
   * Enforces per-record ACLs on the root and every traversed node and edge.
   */
  public getEntityGraph(
    idOrQuery: string,
    options: EntityGraphOptions = {},
  ): EntityGraphResult {
    const trimmed = idOrQuery.trim();
    if (!trimmed) {
      return { root: null, nodes: [], edges: [] };
    }

    const maxDepth = Math.max(0, Math.min(Math.floor(options.depth ?? 2), 3));
    const maxNodes = Math.max(
      1,
      Math.min(Math.floor(options.limit ?? 50), 200),
    );
    const viewer = options.viewer;

    let root: KnowledgeRecord | null = null;
    const exact = this.getRecordRaw(trimmed);
    if (exact) {
      if (!canAccessKnowledgeRecord(exact, viewer)) {
        return { root: null, nodes: [], edges: [] };
      }
      root = exact;
    } else {
      const targetTitle = normalizeEntityTitle(trimmed);
      if (targetTitle) {
        const activeRows = this.db
          .prepare(
            `SELECT * FROM knowledge_records
             WHERE status != 'superseded'
             ORDER BY authority_weight DESC, updated_at DESC`,
          )
          .all() as RecordRow[];
        for (const row of activeRows) {
          const candidate = rowToRecord(row);
          if (
            normalizeEntityTitle(candidate.title) === targetTitle &&
            canAccessKnowledgeRecord(candidate, viewer)
          ) {
            root = candidate;
            break;
          }
        }
      }
      if (!root) {
        const searchRes = this.search(trimmed, { limit: 1, viewer });
        if (searchRes.grounded && searchRes.hits[0]) {
          root = searchRes.hits[0].record;
        }
      }
    }

    if (!root || !canAccessKnowledgeRecord(root, viewer)) {
      return { root: null, nodes: [], edges: [] };
    }

    const visitedNodes = new Map<string, KnowledgeRecord>([[root.id, root]]);
    const collectedEdges = new Map<string, EntityLink>();
    const accessCache = new Map<string, KnowledgeRecord | null>([
      [root.id, root],
    ]);

    const getAccessibleNeighbor = (id: string): KnowledgeRecord | null => {
      if (accessCache.has(id)) {
        return accessCache.get(id) ?? null;
      }
      const rec = this.getRecord(id, viewer);
      accessCache.set(id, rec);
      return rec;
    };

    const edgeQuery = this.db.prepare(
      `SELECT * FROM entity_links
       WHERE from_id = ? OR to_id = ?
       ORDER BY weight DESC, created_at DESC`,
    );

    const queue: Array<{ id: string; depth: number }> = [
      { id: root.id, depth: 0 },
    ];
    const expanded = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.depth >= maxDepth) {
        continue;
      }
      expanded.add(current.id);
      const rows = edgeQuery.all(current.id, current.id) as EntityLinkRow[];
      for (const row of rows) {
        const edge = rowToEntityLink(row);
        const neighborId = edge.fromId === current.id ? edge.toId : edge.fromId;
        const neighbor = getAccessibleNeighbor(neighborId);
        if (!neighbor) {
          continue;
        }
        if (visitedNodes.has(neighbor.id)) {
          collectedEdges.set(edge.id, edge);
          continue;
        }
        if (visitedNodes.size < maxNodes) {
          visitedNodes.set(neighbor.id, neighbor);
          collectedEdges.set(edge.id, edge);
          if (current.depth + 1 < maxDepth) {
            queue.push({ id: neighbor.id, depth: current.depth + 1 });
          }
        }
      }
    }

    // Collect edges between frontier nodes that are both accessible and in the graph.
    if (maxDepth > 0) {
      for (const nodeId of visitedNodes.keys()) {
        if (expanded.has(nodeId)) {
          continue;
        }
        const rows = edgeQuery.all(nodeId, nodeId) as EntityLinkRow[];
        for (const row of rows) {
          if (visitedNodes.has(row.from_id) && visitedNodes.has(row.to_id)) {
            collectedEdges.set(row.id, rowToEntityLink(row));
          }
        }
      }
    }

    // Defense-in-depth ACL check across all returned nodes and edges.
    const nodes = [...visitedNodes.values()].filter((node) =>
      canAccessKnowledgeRecord(node, viewer),
    );
    const allowedIds = new Set(nodes.map((node) => node.id));
    const edges = [...collectedEdges.values()].filter(
      (edge) => allowedIds.has(edge.fromId) && allowedIds.has(edge.toId),
    );

    return {
      root,
      nodes,
      edges,
    };
  }

  /** Marks an entry as disputed (`candidate`) pending owner verification. */
  public flagWrong(
    idOrSlug: string,
    actor: string,
    reason: string,
    options?: KnowledgeWriteOptions,
  ): KnowledgeRecord | null {
    if (options?.enforceAcl) {
      const maxAuth = maxAuthorityForViewer(options.viewer);
      if (!maxAuth) {
        throw new Error(
          "Access denied: viewer lacks write permission to flag knowledge records.",
        );
      }
    }
    const record = this.getRecord(idOrSlug, options?.viewer);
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
    const updated = this.getRecordRaw(record.id)!;
    this.syncFts(updated);
    return updated;
  }

  /**
   * Completes the 1-click correction loop: supersedes the wrong record and
   * promotes the confirmed truth with ACL and authority verification.
   */
  public confirmCorrection(params: {
    recordId: string;
    correctedTruth: string;
    actor: string;
    authority?: KnowledgeAuthority;
    source?: string;
    viewer?: KnowledgeViewerContext;
    enforceAcl?: boolean;
  }): KnowledgeRecord {
    const existing = this.getRecord(params.recordId, params.viewer);
    if (!existing) {
      throw new Error(
        `Knowledge record '${params.recordId}' not found or access denied.`,
      );
    }

    let effectiveAuthority: KnowledgeAuthority;
    if (params.enforceAcl || params.viewer !== undefined) {
      const maxAuth = maxAuthorityForViewer(params.viewer);
      if (!maxAuth) {
        throw new Error(
          "Access denied: viewer lacks permission to confirm knowledge corrections.",
        );
      }
      if (AUTHORITY_WEIGHTS[maxAuth] < existing.authorityWeight) {
        throw new Error(
          `Insufficient authority ('${maxAuth}') to supersede '${existing.authority}' record '${existing.id}'.`,
        );
      }
      if (
        params.authority !== undefined &&
        AUTHORITY_WEIGHTS[params.authority] > AUTHORITY_WEIGHTS[maxAuth]
      ) {
        throw new Error(
          `Viewer authority '${maxAuth}' cannot assert '${params.authority}' authority.`,
        );
      }
      effectiveAuthority = params.authority ?? maxAuth;
    } else {
      effectiveAuthority = params.authority ?? "owner";
    }

    if (AUTHORITY_WEIGHTS[effectiveAuthority] < existing.authorityWeight) {
      throw new Error(
        `Correction authority '${effectiveAuthority}' cannot supersede '${existing.authority}' record '${existing.id}'.`,
      );
    }

    const corrected = this.upsertRecord({
      scope: existing.scope,
      type: existing.type,
      slug: `${existing.slug}-v-${Date.now().toString(36)}`,
      title: existing.title,
      compiledTruth: params.correctedTruth,
      authority: effectiveAuthority,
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
    const rows = this.db
      .prepare(
        `SELECT * FROM knowledge_records ${where} ORDER BY authority_weight DESC, updated_at DESC`,
      )
      .all(...args) as RecordRow[];
    const authorized: KnowledgeRecord[] = [];
    for (const row of rows) {
      const record = rowToRecord(row);
      if (canAccessKnowledgeRecord(record, options?.viewer)) {
        authorized.push(record);
        if (authorized.length >= limit) {
          break;
        }
      }
    }
    return authorized;
  }

  /**
   * Grounded hybrid search (FTS5 BM25 + optional semantic cosine vector RRF +
   * authority weight + recency decay). Returns `grounded: false` when no
   * matching verified record exists so agents never fabricate unsupported facts.
   *
   * When using the built-in 128-dim FNV-1a feature hash (no custom semantic
   * `EmbeddingProvider` and no explicit `queryEmbedding`), vector similarity
   * only re-ranks lexically matched candidates and never produces hits on its
   * own when FTS5/lexical matching is empty.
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

    const hasExplicitQueryEmbedding = Boolean(
      options.queryEmbedding && options.queryEmbedding.length > 0,
    );
    const hasSemanticEmbeddings =
      hasExplicitQueryEmbedding || hasCustomEmbeddingProvider();

    const vectorRanks = new Map<string, number>();
    const effectiveQueryEmbedding = hasExplicitQueryEmbedding
      ? options.queryEmbedding
      : query.trim()
        ? embedKnowledgeText(query)
        : undefined;
    if (effectiveQueryEmbedding && effectiveQueryEmbedding.length > 0) {
      const minSim = hasExplicitQueryEmbedding ? 0.15 : 0.3;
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

      let hasLexicalSubstringMatch = false;
      if (ftsRank === undefined && qLower) {
        const hay =
          `${record.title} ${record.compiledTruth} ${record.tags.join(" ")}`.toLowerCase();
        hasLexicalSubstringMatch = hay.includes(qLower);
      }

      const hasLexicalMatch = ftsRank !== undefined || hasLexicalSubstringMatch;
      if (qLower && !hasLexicalMatch && !hasSemanticEmbeddings) {
        continue;
      }

      let rrf = 0;
      if (ftsRank !== undefined) {
        rrf += 1 / (60 + ftsRank);
      } else if (hasLexicalSubstringMatch) {
        rrf += 0.012;
      }
      if (vecRank !== undefined && (hasLexicalMatch || hasSemanticEmbeddings)) {
        rrf += 1 / (60 + vecRank);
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

  /**
   * Exports active records as human-readable Markdown files under `vaultDir`.
   * When `options?.viewer` is provided, filters exported records by ACL; when
   * omitted, exports the full local store (preserving ACL frontmatter for vault round-trips).
   */
  public exportMarkdownVault(
    vaultDir: string,
    options?: { viewer?: KnowledgeViewerContext },
  ): number {
    const rawRows = this.db
      .prepare(
        `SELECT * FROM knowledge_records
         WHERE status != 'superseded'
         ORDER BY authority_weight DESC, updated_at DESC
         LIMIT 5000`,
      )
      .all() as RecordRow[];
    const records = rawRows
      .map(rowToRecord)
      .filter((r) =>
        options?.viewer !== undefined
          ? canAccessKnowledgeRecord(r, options.viewer)
          : true,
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
