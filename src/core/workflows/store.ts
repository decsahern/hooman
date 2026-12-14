import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { recordGovernanceEvent } from "../governance/index.js";
import { getCwd } from "../utils/cwd-context.js";
import { APP_FOLDER } from "../utils/paths.js";
import { ApprovalInbox } from "./approvals.js";
import {
  SaveWorkflowArtifactInputSchema,
  WorkflowDefinitionSchema,
  type ArtifactType,
  type SaveWorkflowArtifactInput,
  type WorkflowArtifactRecord,
  type WorkflowDefinition,
  type WorkflowRunRecord,
  type WorkflowRunStatus,
  type WorkflowRunWithSteps,
  type WorkflowStepResult,
  type WorkflowStepStatus,
} from "./schema.js";

export const WORKFLOWS_SQLITE_TIMEOUT_MS = 5_000;
const WORKFLOWS_SCHEMA_VERSION = 1;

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

export const workflowsDbPath = (cwd: string = getCwd()): string =>
  join(cwd, APP_FOLDER, "workflows.sqlite");

export const localWorkflowArtifactsPath = (cwd: string = getCwd()): string =>
  join(cwd, APP_FOLDER, "artifacts");

/**
 * Opens the unified workflow, artifact, and approval SQLite database with
 * `{ timeout: 5000 }` and ensures all tables and indexes exist.
 */
export function openUnifiedWorkflowDatabase(dbPath: string): DatabaseSyncType {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const DatabaseSync = getDatabaseSync();
  const db = new DatabaseSync(dbPath, { timeout: WORKFLOWS_SQLITE_TIMEOUT_MS });
  initUnifiedWorkflowSchema(db, dbPath);
  return db;
}

export function initUnifiedWorkflowSchema(
  db: DatabaseSyncType,
  dbPath: string,
): void {
  db.exec("PRAGMA foreign_keys = ON;");

  if (dbPath !== ":memory:") {
    const jm = db.prepare("PRAGMA journal_mode").get() as
      { journal_mode?: string } | undefined;
    if (jm?.journal_mode?.toLowerCase() !== "wal") {
      db.exec("PRAGMA journal_mode = WAL;");
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      workflow_name TEXT NOT NULL,
      status TEXT NOT NULL,
      current_step_index INTEGER NOT NULL DEFAULT 0,
      pending_approval_id TEXT,
      cwd TEXT NOT NULL,
      actor TEXT,
      vars_json TEXT NOT NULL,
      definition_json TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_workflow_runs_status
      ON workflow_runs(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_approval
      ON workflow_runs(pending_approval_id);

    CREATE TABLE IF NOT EXISTS workflow_step_results (
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      step_index INTEGER NOT NULL,
      step_id TEXT NOT NULL,
      step_type TEXT NOT NULL,
      status TEXT NOT NULL,
      output TEXT NOT NULL,
      artifact_id TEXT,
      artifact_path TEXT,
      approval_id TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      PRIMARY KEY (run_id, step_index)
    );

    CREATE INDEX IF NOT EXISTS idx_workflow_steps_run
      ON workflow_step_results(run_id, step_index ASC);

    CREATE TABLE IF NOT EXISTS workflow_artifacts (
      id TEXT PRIMARY KEY,
      run_id TEXT,
      step_id TEXT,
      workflow_name TEXT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      preview TEXT NOT NULL,
      file_path TEXT,
      actor TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workflow_artifacts_run
      ON workflow_artifacts(run_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_artifacts_type
      ON workflow_artifacts(type, created_at DESC);

    CREATE TABLE IF NOT EXISTS workflow_approvals (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      source TEXT NOT NULL,
      run_id TEXT,
      step_id TEXT,
      tool_name TEXT,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      payload_json TEXT,
      decided_by TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_workflow_approvals_status
      ON workflow_approvals(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_approvals_run
      ON workflow_approvals(run_id, step_id);

    PRAGMA user_version = ${WORKFLOWS_SCHEMA_VERSION};
  `);
}

export function readBusyTimeoutMs(db: DatabaseSyncType): number {
  const row = db.prepare("PRAGMA busy_timeout").get() as
    { timeout?: number; busy_timeout?: number } | undefined;
  return row?.timeout ?? row?.busy_timeout ?? 0;
}

type RawWorkflowRunRow = {
  id: string;
  workflow_id: string;
  workflow_name: string;
  status: WorkflowRunStatus;
  current_step_index: number;
  pending_approval_id: string | null;
  cwd: string;
  actor: string | null;
  vars_json: string;
  definition_json: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

type RawWorkflowStepRow = {
  run_id: string;
  step_index: number;
  step_id: string;
  step_type: string;
  status: WorkflowStepStatus;
  output: string;
  artifact_id: string | null;
  artifact_path: string | null;
  approval_id: string | null;
  started_at: string;
  completed_at: string | null;
};

type RawWorkflowArtifactRow = {
  id: string;
  run_id: string | null;
  step_id: string | null;
  workflow_name: string | null;
  type: ArtifactType;
  title: string;
  content: string;
  preview: string;
  file_path: string | null;
  actor: string | null;
  tags_json: string;
  created_at: string;
};

function parseVarsJson(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v !== undefined && v !== null) {
        out[k] = String(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function parseTagsJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function mapRunRow(row: RawWorkflowRunRow): WorkflowRunRecord {
  const definition = WorkflowDefinitionSchema.parse(
    JSON.parse(row.definition_json) as unknown,
  );
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    status: row.status,
    currentStepIndex: row.current_step_index,
    ...(row.pending_approval_id
      ? { pendingApprovalId: row.pending_approval_id }
      : {}),
    cwd: row.cwd,
    ...(row.actor ? { actor: row.actor } : {}),
    vars: parseVarsJson(row.vars_json),
    definition,
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  };
}

function mapStepRow(row: RawWorkflowStepRow): WorkflowStepResult {
  return {
    id: row.step_id,
    runId: row.run_id,
    stepIndex: row.step_index,
    type: row.step_type,
    status: row.status,
    output: row.output,
    ...(row.artifact_id ? { artifactId: row.artifact_id } : {}),
    ...(row.artifact_path ? { artifactPath: row.artifact_path } : {}),
    ...(row.approval_id ? { approvalId: row.approval_id } : {}),
    startedAt: row.started_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  };
}

function mapArtifactRow(row: RawWorkflowArtifactRow): WorkflowArtifactRecord {
  return {
    id: row.id,
    ...(row.run_id ? { runId: row.run_id } : {}),
    ...(row.step_id ? { stepId: row.step_id } : {}),
    ...(row.workflow_name ? { workflowName: row.workflow_name } : {}),
    type: row.type,
    title: row.title,
    content: row.content,
    preview: row.preview,
    ...(row.file_path ? { filePath: row.file_path } : {}),
    ...(row.actor ? { actor: row.actor } : {}),
    tags: parseTagsJson(row.tags_json),
    createdAt: row.created_at,
  };
}

function slugifyArtifactTitle(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "artifact";
}

function buildPreview(content: string): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  return normalized.length <= 240
    ? normalized
    : `${normalized.slice(0, 237)}...`;
}

export type WorkflowStoreOptions = {
  dbPath?: string;
  cwd?: string;
  artifactsDir?: string;
  writeArtifactFiles?: boolean;
  ledgerDbPath?: string;
};

export type CreateWorkflowRunInput = {
  id?: string;
  workflowId?: string;
  definition: WorkflowDefinition;
  cwd: string;
  actor?: string;
  vars?: Record<string, string>;
  status?: WorkflowRunStatus;
  currentStepIndex?: number;
  createdAt?: string;
};

export type UpdateWorkflowRunPatch = {
  status?: WorkflowRunStatus;
  currentStepIndex?: number;
  pendingApprovalId?: string | null;
  vars?: Record<string, string>;
  error?: string | null;
  updatedAt?: string;
  completedAt?: string | null;
};

/**
 * Unified Node 24 SQLite store (`DatabaseSync(dbPath, { timeout: 5000 })`)
 * persisting workflow runs, per-step execution checkpoints, durable artifacts,
 * and the cross-process `ApprovalInbox`.
 */
export class WorkflowStore {
  private readonly db: DatabaseSyncType;
  public readonly dbPath: string;
  public readonly approvals: ApprovalInbox;
  private readonly artifactsDir?: string;
  private readonly writeArtifactFiles: boolean;
  private readonly ledgerDbPath?: string;
  private closed = false;

  public constructor(dbPathOrOptions?: string | WorkflowStoreOptions) {
    const opts: WorkflowStoreOptions =
      typeof dbPathOrOptions === "string"
        ? { dbPath: dbPathOrOptions }
        : (dbPathOrOptions ?? {});

    const cwd = opts.cwd ?? getCwd();
    this.dbPath = opts.dbPath ?? workflowsDbPath(cwd);
    this.db = openUnifiedWorkflowDatabase(this.dbPath);
    this.ledgerDbPath = opts.ledgerDbPath;
    this.writeArtifactFiles =
      opts.writeArtifactFiles ?? this.dbPath !== ":memory:";
    this.artifactsDir =
      opts.artifactsDir ??
      (this.dbPath !== ":memory:"
        ? join(dirname(this.dbPath), "artifacts")
        : undefined);
    this.approvals = new ApprovalInbox({
      db: this.db,
      dbPath: this.dbPath,
      ownsDb: false,
      ...(this.ledgerDbPath ? { ledgerDbPath: this.ledgerDbPath } : {}),
    });
  }

  public getDatabase(): DatabaseSyncType {
    return this.db;
  }

  public getBusyTimeoutMs(): number {
    return readBusyTimeoutMs(this.db);
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }

  public createRun(input: CreateWorkflowRunInput): WorkflowRunRecord {
    const id = input.id?.trim() || randomUUID();
    const now = input.createdAt ?? new Date().toISOString();
    const workflowId = input.workflowId?.trim() || input.definition.name;
    const status: WorkflowRunStatus = input.status ?? "running";
    const currentStepIndex = input.currentStepIndex ?? 0;
    const vars: Record<string, string> = {
      ...(input.definition.vars ?? {}),
      ...(input.vars ?? {}),
    };

    this.db
      .prepare(
        `INSERT INTO workflow_runs (
           id, workflow_id, workflow_name, status, current_step_index,
           pending_approval_id, cwd, actor, vars_json, definition_json,
           error, created_at, updated_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, NULL)`,
      )
      .run(
        id,
        workflowId,
        input.definition.name,
        status,
        currentStepIndex,
        input.cwd,
        input.actor ?? null,
        JSON.stringify(vars),
        JSON.stringify(input.definition),
        now,
        now,
      );

    return this.getRun(id)!;
  }

  public getRun(runId: string): WorkflowRunRecord | null {
    const row = this.db
      .prepare("SELECT * FROM workflow_runs WHERE id = ?")
      .get(runId) as RawWorkflowRunRow | undefined;
    return row ? mapRunRow(row) : null;
  }

  public findRunByApprovalId(approvalId: string): WorkflowRunRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM workflow_runs WHERE pending_approval_id = ? ORDER BY updated_at DESC LIMIT 1",
      )
      .get(approvalId) as RawWorkflowRunRow | undefined;
    if (row) {
      return mapRunRow(row);
    }
    const approval = this.approvals.get(approvalId);
    if (approval?.runId) {
      return this.getRun(approval.runId);
    }
    return null;
  }

  public getStepResults(runId: string): WorkflowStepResult[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM workflow_step_results WHERE run_id = ? ORDER BY step_index ASC",
      )
      .all(runId) as RawWorkflowStepRow[];
    return rows.map(mapStepRow);
  }

  public getRunWithSteps(runId: string): WorkflowRunWithSteps | null {
    const run = this.getRun(runId);
    if (!run) {
      return null;
    }
    return {
      run,
      steps: this.getStepResults(runId),
    };
  }

  public listRuns(options?: {
    status?: WorkflowRunStatus;
    workflowName?: string;
    limit?: number;
  }): WorkflowRunRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    if (options?.workflowName) {
      clauses.push("(workflow_name = ? OR workflow_id = ?)");
      params.push(options.workflowName, options.workflowName);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, options?.limit ?? 50);
    const rows = this.db
      .prepare(
        `SELECT * FROM workflow_runs ${where} ORDER BY updated_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params, limit) as RawWorkflowRunRow[];
    return rows.map(mapRunRow);
  }

  public updateRun(
    runId: string,
    patch: UpdateWorkflowRunPatch,
  ): WorkflowRunRecord | null {
    const existing = this.db
      .prepare("SELECT * FROM workflow_runs WHERE id = ?")
      .get(runId) as RawWorkflowRunRow | undefined;
    if (!existing) {
      return null;
    }

    const updatedAt = patch.updatedAt ?? new Date().toISOString();
    const nextStatus = patch.status ?? existing.status;
    const nextStepIndex = patch.currentStepIndex ?? existing.current_step_index;
    const nextApprovalId =
      patch.pendingApprovalId !== undefined
        ? patch.pendingApprovalId
        : existing.pending_approval_id;
    const nextVarsJson =
      patch.vars !== undefined
        ? JSON.stringify(patch.vars)
        : existing.vars_json;
    const nextError = patch.error !== undefined ? patch.error : existing.error;
    const nextCompletedAt =
      patch.completedAt !== undefined
        ? patch.completedAt
        : existing.completed_at;

    this.db
      .prepare(
        `UPDATE workflow_runs
         SET status = ?,
             current_step_index = ?,
             pending_approval_id = ?,
             vars_json = ?,
             error = ?,
             updated_at = ?,
             completed_at = ?
         WHERE id = ?`,
      )
      .run(
        nextStatus,
        nextStepIndex,
        nextApprovalId,
        nextVarsJson,
        nextError,
        updatedAt,
        nextCompletedAt,
        runId,
      );

    return this.getRun(runId);
  }

  public upsertStepResult(
    runId: string,
    stepIndex: number,
    step: WorkflowStepResult,
  ): WorkflowStepResult {
    const startedAt = step.startedAt ?? new Date().toISOString();
    const completedAt =
      step.completedAt ??
      (step.status === "awaiting_approval" ? null : new Date().toISOString());

    this.db
      .prepare(
        `INSERT INTO workflow_step_results (
           run_id, step_index, step_id, step_type, status, output,
           artifact_id, artifact_path, approval_id, started_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id, step_index) DO UPDATE SET
           step_id = excluded.step_id,
           step_type = excluded.step_type,
           status = excluded.status,
           output = excluded.output,
           artifact_id = excluded.artifact_id,
           artifact_path = excluded.artifact_path,
           approval_id = excluded.approval_id,
           completed_at = excluded.completed_at`,
      )
      .run(
        runId,
        stepIndex,
        step.id,
        step.type,
        step.status,
        step.output,
        step.artifactId ?? null,
        step.artifactPath ?? null,
        step.approvalId ?? null,
        startedAt,
        completedAt,
      );

    const row = this.db
      .prepare(
        "SELECT * FROM workflow_step_results WHERE run_id = ? AND step_index = ?",
      )
      .get(runId, stepIndex) as RawWorkflowStepRow;
    return mapStepRow(row);
  }

  public saveArtifact(
    rawInput: SaveWorkflowArtifactInput,
  ): WorkflowArtifactRecord {
    const input = SaveWorkflowArtifactInputSchema.parse(rawInput);
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? new Date().toISOString();
    const preview = buildPreview(input.content);

    let filePath = input.filePath;
    if (!filePath && this.writeArtifactFiles && this.artifactsDir) {
      mkdirSync(this.artifactsDir, { recursive: true });
      const datePrefix = createdAt.slice(0, 10);
      const slug = slugifyArtifactTitle(input.title);
      const shortId = id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "art";
      filePath = join(this.artifactsDir, `${datePrefix}-${slug}-${shortId}.md`);
      const markdown = [
        "---",
        `id: "${id}"`,
        `type: "${input.type}"`,
        `title: ${JSON.stringify(input.title)}`,
        ...(input.workflowName
          ? [`workflow: ${JSON.stringify(input.workflowName)}`]
          : []),
        ...(input.runId ? [`runId: "${input.runId}"`] : []),
        ...(input.actor ? [`actor: ${JSON.stringify(input.actor)}`] : []),
        `createdAt: "${createdAt}"`,
        "---",
        "",
        input.content,
        "",
      ].join("\n");
      writeFileSync(filePath, markdown, "utf8");
    }

    this.db
      .prepare(
        `INSERT INTO workflow_artifacts (
           id, run_id, step_id, workflow_name, type, title, content,
           preview, file_path, actor, tags_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.runId ?? null,
        input.stepId ?? null,
        input.workflowName ?? null,
        input.type,
        input.title,
        input.content,
        preview,
        filePath ?? null,
        input.actor ?? null,
        JSON.stringify(input.tags ?? []),
        createdAt,
      );

    recordGovernanceEvent(
      {
        ...(input.runId ? { sessionId: input.runId } : {}),
        ...(input.actor ? { actor: input.actor } : {}),
        eventType: "artifact",
        toolName: `artifact:${input.type}`,
        decision: "saved",
        metadata: {
          artifactId: id,
          type: input.type,
          title: input.title,
          ...(filePath ? { filePath } : {}),
        },
      },
      this.ledgerDbPath,
    );

    return this.getArtifact(id)!;
  }

  public getArtifact(id: string): WorkflowArtifactRecord | null {
    const row = this.db
      .prepare("SELECT * FROM workflow_artifacts WHERE id = ?")
      .get(id) as RawWorkflowArtifactRow | undefined;
    return row ? mapArtifactRow(row) : null;
  }

  public listArtifacts(options?: {
    runId?: string;
    type?: ArtifactType;
    workflowName?: string;
    limit?: number;
  }): WorkflowArtifactRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.runId) {
      clauses.push("run_id = ?");
      params.push(options.runId);
    }
    if (options?.type) {
      clauses.push("type = ?");
      params.push(options.type);
    }
    if (options?.workflowName) {
      clauses.push("workflow_name = ?");
      params.push(options.workflowName);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, options?.limit ?? 100);
    const rows = this.db
      .prepare(
        `SELECT * FROM workflow_artifacts ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params, limit) as RawWorkflowArtifactRow[];
    return rows.map(mapArtifactRow);
  }
}
