import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getCwd } from "../utils/cwd-context.js";
import { APP_FOLDER } from "../utils/paths.js";
import {
  buildDefaultJobSteps,
  CreateJobInputSchema,
  DEFAULT_JOB_MAX_BUDGET_USD,
  JobKpiTargetSchema,
  type CreateJobInput,
  type JobEvent,
  type JobKpiTarget,
  type JobRecord,
  type JobStatus,
  type JobStep,
  type JobStepKind,
  type JobStepStatus,
  type JobWithDetails,
} from "./schema.js";

export const jobsDbPath = (cwd: string = getCwd()): string =>
  join(cwd, APP_FOLDER, "jobs.sqlite");

export type JobUpdatePatch = {
  status?: JobStatus;
  maxBudgetUsd?: number;
  spentUsd?: number;
  nextRunAt?: string | null;
  kpiTarget?: JobKpiTarget | null;
  updatedAt?: string;
  completedAt?: string | null;
  lastError?: string | null;
};

export type JobStepUpdatePatch = {
  status?: JobStepStatus;
  requiresApproval?: boolean;
  waitUntil?: string | null;
  approvalId?: string | null;
  output?: string | null;
  error?: string | null;
  costUsd?: number;
  startedAt?: string | null;
  completedAt?: string | null;
};

export type JobEventInput = {
  jobId: string;
  stepId?: string;
  type: string;
  message: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
};

type RawJobRow = {
  id: string;
  title: string;
  goal: string;
  profile_id: string | null;
  owner_actor: string | null;
  channel_id: string | null;
  thread_ts: string | null;
  status: JobStatus;
  max_budget_usd: number;
  spent_usd: number;
  next_run_at: string | null;
  kpi_target_json: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  last_error: string | null;
};

type RawJobStepRow = {
  id: string;
  job_id: string;
  seq: number;
  title: string;
  kind: JobStepKind;
  status: JobStepStatus;
  prompt: string | null;
  command: string | null;
  metric_key: string | null;
  requires_approval: number;
  wait_until: string | null;
  approval_id: string | null;
  output: string | null;
  error: string | null;
  cost_usd: number;
  started_at: string | null;
  completed_at: string | null;
};

type RawJobEventRow = {
  id: string;
  job_id: string;
  step_id: string | null;
  type: string;
  message: string;
  metadata_json: string | null;
  created_at: string;
};

function normalizeIso(value?: string): string {
  if (!value) {
    return new Date().toISOString();
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
}

function normalizeOptionalIso(value?: string | null): string | null {
  if (!value) {
    return null;
  }
  return normalizeIso(value);
}

function parseKpiTarget(raw: string | null): JobKpiTarget | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = JobKpiTargetSchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parseMetadata(
  raw: string | null,
): Record<string, unknown> | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function mapJobRow(row: RawJobRow): JobRecord {
  const kpiTarget = parseKpiTarget(row.kpi_target_json);
  return {
    id: row.id,
    title: row.title,
    goal: row.goal,
    ...(row.profile_id ? { profileId: row.profile_id } : {}),
    ...(row.owner_actor ? { ownerActor: row.owner_actor } : {}),
    ...(row.channel_id ? { channelId: row.channel_id } : {}),
    ...(row.thread_ts ? { threadTs: row.thread_ts } : {}),
    status: row.status,
    maxBudgetUsd: row.max_budget_usd,
    spentUsd: Number(row.spent_usd.toFixed(6)),
    ...(row.next_run_at ? { nextRunAt: row.next_run_at } : {}),
    ...(kpiTarget ? { kpiTarget } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
  };
}

function mapStepRow(row: RawJobStepRow): JobStep {
  return {
    id: row.id,
    jobId: row.job_id,
    seq: row.seq,
    title: row.title,
    kind: row.kind,
    status: row.status,
    ...(row.prompt !== null ? { prompt: row.prompt } : {}),
    ...(row.command !== null ? { command: row.command } : {}),
    ...(row.metric_key !== null ? { metricKey: row.metric_key } : {}),
    requiresApproval: row.requires_approval === 1,
    ...(row.wait_until ? { waitUntil: row.wait_until } : {}),
    ...(row.approval_id ? { approvalId: row.approval_id } : {}),
    ...(row.output !== null ? { output: row.output } : {}),
    ...(row.error !== null ? { error: row.error } : {}),
    costUsd: Number(row.cost_usd.toFixed(6)),
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  };
}

function mapEventRow(row: RawJobEventRow): JobEvent {
  const metadata = parseMetadata(row.metadata_json);
  return {
    id: row.id,
    jobId: row.job_id,
    ...(row.step_id ? { stepId: row.step_id } : {}),
    type: row.type,
    message: row.message,
    ...(metadata ? { metadata } : {}),
    createdAt: row.created_at,
  };
}

/**
 * Local-first durable SQLite store for autonomous multi-day outcome Jobs,
 * their sequential steps, and their immutable execution audit trail.
 */
export class JobStore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  public constructor(dbPath: string = jobsDbPath()) {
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
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        profile_id TEXT,
        owner_actor TEXT,
        channel_id TEXT,
        thread_ts TEXT,
        status TEXT NOT NULL,
        max_budget_usd REAL NOT NULL,
        spent_usd REAL NOT NULL DEFAULT 0,
        next_run_at TEXT,
        kpi_target_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        last_error TEXT
      );

      CREATE TABLE IF NOT EXISTS job_steps (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        prompt TEXT,
        command TEXT,
        metric_key TEXT,
        requires_approval INTEGER NOT NULL DEFAULT 0,
        wait_until TEXT,
        approval_id TEXT,
        output TEXT,
        error TEXT,
        cost_usd REAL NOT NULL DEFAULT 0,
        started_at TEXT,
        completed_at TEXT,
        UNIQUE(job_id, seq)
      );

      CREATE TABLE IF NOT EXISTS job_events (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        step_id TEXT,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
      CREATE INDEX IF NOT EXISTS idx_jobs_next_run_at ON jobs(next_run_at);
      CREATE INDEX IF NOT EXISTS idx_jobs_status_next_run ON jobs(status, next_run_at);
      CREATE INDEX IF NOT EXISTS idx_job_steps_job_id ON job_steps(job_id, seq);
      CREATE INDEX IF NOT EXISTS idx_job_steps_approval_id ON job_steps(approval_id);
      CREATE INDEX IF NOT EXISTS idx_job_events_job_id ON job_events(job_id, created_at);
    `);
  }

  public close(): void {
    this.db.close();
  }

  public createJob(input: CreateJobInput): JobWithDetails {
    const parsed = CreateJobInputSchema.parse(input);
    const now = new Date().toISOString();
    const jobId = randomUUID();
    const maxBudgetUsd = parsed.maxBudgetUsd ?? DEFAULT_JOB_MAX_BUDGET_USD;
    const stepInputs =
      parsed.steps && parsed.steps.length > 0
        ? parsed.steps
        : buildDefaultJobSteps(parsed.goal, parsed.kpiTarget);

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO jobs (
             id, title, goal, profile_id, owner_actor, channel_id, thread_ts,
             status, max_budget_usd, spent_usd, next_run_at, kpi_target_json,
             created_at, updated_at, completed_at, last_error
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          jobId,
          parsed.title,
          parsed.goal,
          parsed.profileId ?? null,
          parsed.ownerActor ?? null,
          parsed.channelId ?? null,
          parsed.threadTs ?? null,
          "queued",
          maxBudgetUsd,
          0,
          null,
          parsed.kpiTarget ? JSON.stringify(parsed.kpiTarget) : null,
          now,
          now,
          null,
          null,
        );

      const insertStep = this.db.prepare(
        `INSERT INTO job_steps (
           id, job_id, seq, title, kind, status, prompt, command, metric_key,
           requires_approval, wait_until, approval_id, output, error, cost_usd,
           started_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (let i = 0; i < stepInputs.length; i += 1) {
        const s = stepInputs[i];
        if (!s) {
          continue;
        }
        const requiresApproval = Boolean(
          s.requiresApproval || s.kind === "approval",
        );
        insertStep.run(
          randomUUID(),
          jobId,
          i + 1,
          s.title,
          s.kind,
          "pending",
          s.prompt ?? null,
          s.command ?? null,
          s.metricKey ?? null,
          requiresApproval ? 1 : 0,
          normalizeOptionalIso(s.waitUntil),
          null,
          null,
          null,
          0,
          null,
          null,
        );
      }

      this.db
        .prepare(
          `INSERT INTO job_events (
             id, job_id, step_id, type, message, metadata_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          jobId,
          null,
          "job_created",
          `Job created with ${stepInputs.length} step(s): ${parsed.title}`,
          JSON.stringify({
            stepCount: stepInputs.length,
            maxBudgetUsd,
            scaffolded: !(parsed.steps && parsed.steps.length > 0),
          }),
          now,
        );

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    const details = this.getJobWithDetails(jobId);
    if (!details) {
      throw new Error(`Failed to reload newly created job ${jobId}`);
    }
    return details;
  }

  public getJob(id: string): JobRecord | null {
    const row = this.db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) as
      RawJobRow | undefined;
    return row ? mapJobRow(row) : null;
  }

  public getJobWithDetails(id: string): JobWithDetails | null {
    const job = this.getJob(id);
    if (!job) {
      return null;
    }
    const stepRows = this.db
      .prepare(`SELECT * FROM job_steps WHERE job_id = ? ORDER BY seq ASC`)
      .all(id) as RawJobStepRow[];
    const eventRows = this.db
      .prepare(
        `SELECT * FROM job_events WHERE job_id = ? ORDER BY created_at ASC, rowid ASC`,
      )
      .all(id) as RawJobEventRow[];
    return {
      job,
      steps: stepRows.map(mapStepRow),
      events: eventRows.map(mapEventRow),
    };
  }

  public listJobs(filter?: {
    status?: JobStatus;
    limit?: number;
  }): JobRecord[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.status) {
      clauses.push("status = ?");
      args.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = filter?.limit ?? 100;
    const rows = this.db
      .prepare(
        `SELECT * FROM jobs ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...args, limit) as RawJobRow[];
    return rows.map(mapJobRow);
  }

  public updateJob(id: string, patch: JobUpdatePatch): JobRecord | null {
    const existing = this.getJob(id);
    if (!existing) {
      return null;
    }

    const sets: string[] = [];
    const args: Array<string | number | null> = [];

    if (patch.status !== undefined) {
      sets.push("status = ?");
      args.push(patch.status);
    }
    if (patch.maxBudgetUsd !== undefined) {
      sets.push("max_budget_usd = ?");
      args.push(patch.maxBudgetUsd);
    }
    if (patch.spentUsd !== undefined) {
      sets.push("spent_usd = ?");
      args.push(Number(patch.spentUsd.toFixed(6)));
    }
    if (patch.nextRunAt !== undefined) {
      sets.push("next_run_at = ?");
      args.push(normalizeOptionalIso(patch.nextRunAt));
    }
    if (patch.kpiTarget !== undefined) {
      sets.push("kpi_target_json = ?");
      args.push(patch.kpiTarget ? JSON.stringify(patch.kpiTarget) : null);
    }
    if (patch.completedAt !== undefined) {
      sets.push("completed_at = ?");
      args.push(normalizeOptionalIso(patch.completedAt));
    }
    if (patch.lastError !== undefined) {
      sets.push("last_error = ?");
      args.push(patch.lastError);
    }

    const updatedAt = normalizeIso(patch.updatedAt);
    sets.push("updated_at = ?");
    args.push(updatedAt);

    this.db
      .prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`)
      .run(...args, id);

    return this.getJob(id);
  }

  public updateStep(stepId: string, patch: JobStepUpdatePatch): JobStep | null {
    const existing = this.db
      .prepare(`SELECT * FROM job_steps WHERE id = ?`)
      .get(stepId) as RawJobStepRow | undefined;
    if (!existing) {
      return null;
    }

    const sets: string[] = [];
    const args: Array<string | number | null> = [];

    if (patch.status !== undefined) {
      sets.push("status = ?");
      args.push(patch.status);
    }
    if (patch.requiresApproval !== undefined) {
      sets.push("requires_approval = ?");
      args.push(patch.requiresApproval ? 1 : 0);
    }
    if (patch.waitUntil !== undefined) {
      sets.push("wait_until = ?");
      args.push(normalizeOptionalIso(patch.waitUntil));
    }
    if (patch.approvalId !== undefined) {
      sets.push("approval_id = ?");
      args.push(patch.approvalId);
    }
    if (patch.output !== undefined) {
      sets.push("output = ?");
      args.push(patch.output);
    }
    if (patch.error !== undefined) {
      sets.push("error = ?");
      args.push(patch.error);
    }
    if (patch.costUsd !== undefined) {
      sets.push("cost_usd = ?");
      args.push(Number(patch.costUsd.toFixed(6)));
    }
    if (patch.startedAt !== undefined) {
      sets.push("started_at = ?");
      args.push(normalizeOptionalIso(patch.startedAt));
    }
    if (patch.completedAt !== undefined) {
      sets.push("completed_at = ?");
      args.push(normalizeOptionalIso(patch.completedAt));
    }

    if (sets.length > 0) {
      this.db
        .prepare(`UPDATE job_steps SET ${sets.join(", ")} WHERE id = ?`)
        .run(...args, stepId);
    }

    const updated = this.db
      .prepare(`SELECT * FROM job_steps WHERE id = ?`)
      .get(stepId) as RawJobStepRow | undefined;
    return updated ? mapStepRow(updated) : null;
  }

  public appendEvent(input: JobEventInput): JobEvent {
    const id = randomUUID();
    const createdAt = normalizeIso(input.createdAt);
    this.db
      .prepare(
        `INSERT INTO job_events (
           id, job_id, step_id, type, message, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.jobId,
        input.stepId ?? null,
        input.type,
        input.message,
        input.metadata ? JSON.stringify(input.metadata) : null,
        createdAt,
      );

    return {
      id,
      jobId: input.jobId,
      ...(input.stepId ? { stepId: input.stepId } : {}),
      type: input.type,
      message: input.message,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      createdAt,
    };
  }

  /**
   * Returns jobs eligible to advance right now:
   * - `queued` and `running` jobs (immediately or once `next_run_at <= now`)
   * - `waiting_schedule` jobs whose `next_run_at <= now`
   */
  public claimDueJobs(nowIso?: string): JobRecord[] {
    const now = normalizeIso(nowIso);
    const rows = this.db
      .prepare(
        `SELECT * FROM jobs
         WHERE (
           status IN ('queued', 'running')
           AND (next_run_at IS NULL OR next_run_at <= ?)
         ) OR (
           status = 'waiting_schedule'
           AND (next_run_at IS NULL OR next_run_at <= ?)
         )
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(now, now) as RawJobRow[];
    return rows.map(mapJobRow);
  }

  public findStepByApprovalId(approvalId: string): JobStep | null {
    const row = this.db
      .prepare(`SELECT * FROM job_steps WHERE approval_id = ? LIMIT 1`)
      .get(approvalId) as RawJobStepRow | undefined;
    return row ? mapStepRow(row) : null;
  }
}
