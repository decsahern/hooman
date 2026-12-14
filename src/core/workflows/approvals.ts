import { randomUUID } from "node:crypto";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { recordGovernanceEvent } from "../governance/index.js";
import { getCwd } from "../utils/cwd-context.js";
import type {
  ApprovalDecision,
  ApprovalItem,
  ApprovalStatus,
} from "./schema.js";
import {
  openUnifiedWorkflowDatabase,
  readBusyTimeoutMs,
  workflowsDbPath,
} from "./store.js";

export type ApprovalDecisionInput =
  ApprovalDecision | "approve" | "reject" | "allow" | "deny";

export function normalizeApprovalDecision(
  decision: ApprovalDecisionInput,
): ApprovalDecision {
  switch (decision) {
    case "approved":
    case "approve":
    case "allow":
      return "approved";
    case "rejected":
    case "reject":
    case "deny":
      return "rejected";
  }
}

export type ApprovalInboxOptions = {
  dbPath?: string;
  cwd?: string;
  db?: DatabaseSyncType;
  ownsDb?: boolean;
  ledgerDbPath?: string;
};

export type EnqueueApprovalInput = {
  id?: string;
  source?: string;
  runId?: string;
  stepId?: string;
  toolName?: string;
  title: string;
  prompt?: string;
  /** Optional alias accepted for cross-adapter compatibility when `prompt` is omitted. */
  summary?: string;
  payloadJson?: string;
  payload?: Record<string, unknown>;
  createdAt?: string;
};

export type ListApprovalsOptions = {
  status?: ApprovalStatus;
  source?: string;
  runId?: string;
  limit?: number;
};

export type DecideApprovalOptions = {
  decidedBy?: string;
  decisionNote?: string;
  /** Convenience alias for `decisionNote`. */
  note?: string;
  decidedAt?: string;
};

type RawApprovalRow = {
  id: string;
  status: ApprovalStatus;
  source: string;
  run_id: string | null;
  step_id: string | null;
  tool_name: string | null;
  title: string;
  prompt: string;
  payload_json: string | null;
  decided_by: string | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
};

function parsePayloadObject(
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

function mapApprovalRow(row: RawApprovalRow): ApprovalItem {
  const payload = parsePayloadObject(row.payload_json);
  return {
    id: row.id,
    status: row.status,
    source: row.source,
    ...(row.run_id ? { runId: row.run_id } : {}),
    ...(row.step_id ? { stepId: row.step_id } : {}),
    ...(row.tool_name ? { toolName: row.tool_name } : {}),
    title: row.title,
    prompt: row.prompt,
    ...(row.payload_json !== null ? { payloadJson: row.payload_json } : {}),
    ...(payload ? { payload } : {}),
    ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
    ...(row.decision_note !== null ? { decisionNote: row.decision_note } : {}),
    createdAt: row.created_at,
    ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
  };
}

/**
 * Durable cross-process SQLite `ApprovalInbox` (`workflow_approvals` table in
 * `.hooman/workflows.sqlite`) shared across Workflows, CLI, Slack `@river`, and
 * the Executive Control Plane.
 */
export class ApprovalInbox {
  private readonly db: DatabaseSyncType;
  public readonly dbPath: string;
  private readonly ownsDb: boolean;
  private readonly ledgerDbPath?: string;
  private closed = false;

  public constructor(dbPathOrOptions?: string | ApprovalInboxOptions) {
    const opts: ApprovalInboxOptions =
      typeof dbPathOrOptions === "string"
        ? { dbPath: dbPathOrOptions }
        : (dbPathOrOptions ?? {});

    const cwd = opts.cwd ?? getCwd();
    this.dbPath = opts.dbPath ?? workflowsDbPath(cwd);
    this.ledgerDbPath = opts.ledgerDbPath;

    if (opts.db) {
      this.db = opts.db;
      this.ownsDb = opts.ownsDb ?? false;
    } else {
      this.db = openUnifiedWorkflowDatabase(this.dbPath);
      this.ownsDb = opts.ownsDb ?? true;
    }
  }

  public getBusyTimeoutMs(): number {
    return readBusyTimeoutMs(this.db);
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.ownsDb) {
      this.db.close();
    }
  }

  public enqueue(input: EnqueueApprovalInput): ApprovalItem {
    const id = input.id?.trim() || randomUUID();
    const title = input.title.trim();
    const prompt = (input.prompt ?? input.summary ?? input.title).trim();
    if (!title) {
      throw new Error("Approval title must not be empty.");
    }
    if (!prompt) {
      throw new Error("Approval prompt must not be empty.");
    }
    const source = input.source?.trim() || "workflow";
    const createdAt = input.createdAt ?? new Date().toISOString();
    const payloadJson =
      input.payloadJson !== undefined
        ? input.payloadJson
        : input.payload !== undefined
          ? JSON.stringify(input.payload)
          : null;

    this.db
      .prepare(
        `INSERT INTO workflow_approvals (
           id, status, source, run_id, step_id, tool_name, title, prompt,
           payload_json, decided_by, decision_note, created_at, decided_at
         ) VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)`,
      )
      .run(
        id,
        source,
        input.runId?.trim() || null,
        input.stepId?.trim() || null,
        input.toolName?.trim() || null,
        title,
        prompt,
        payloadJson,
        createdAt,
      );

    return this.get(id)!;
  }

  public get(id: string): ApprovalItem | null {
    const row = this.db
      .prepare("SELECT * FROM workflow_approvals WHERE id = ?")
      .get(id) as RawApprovalRow | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  public findByRunAndStep(runId: string, stepId: string): ApprovalItem | null {
    const row = this.db
      .prepare(
        `SELECT * FROM workflow_approvals
         WHERE run_id = ? AND step_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(runId, stepId) as RawApprovalRow | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  public list(filter?: ApprovalStatus | ListApprovalsOptions): ApprovalItem[] {
    const opts: ListApprovalsOptions =
      typeof filter === "string" ? { status: filter } : (filter ?? {});

    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (opts.status) {
      clauses.push("status = ?");
      params.push(opts.status);
    }
    if (opts.source) {
      clauses.push("source = ?");
      params.push(opts.source);
    }
    if (opts.runId) {
      clauses.push("run_id = ?");
      params.push(opts.runId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, opts.limit ?? 100);
    const rows = this.db
      .prepare(
        `SELECT * FROM workflow_approvals ${where}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params, limit) as RawApprovalRow[];
    return rows.map(mapApprovalRow);
  }

  public decide(
    id: string,
    decision: ApprovalDecisionInput,
    options?: string | DecideApprovalOptions,
  ): ApprovalItem | null {
    const existing = this.get(id);
    if (!existing) {
      return null;
    }

    const normalized = normalizeApprovalDecision(decision);
    const opts: DecideApprovalOptions =
      typeof options === "string" ? { decisionNote: options } : (options ?? {});
    const decidedBy = opts.decidedBy?.trim() || undefined;
    const rawNote = opts.decisionNote ?? opts.note;
    const decisionNote = rawNote?.trim() || undefined;
    const decidedAt = opts.decidedAt ?? new Date().toISOString();

    this.db
      .prepare(
        `UPDATE workflow_approvals
         SET status = ?,
             decided_by = ?,
             decision_note = ?,
             decided_at = ?
         WHERE id = ?`,
      )
      .run(normalized, decidedBy ?? null, decisionNote ?? null, decidedAt, id);

    if (normalized === "rejected" && existing.runId) {
      const actorPart = decidedBy ? ` by ${decidedBy}` : "";
      const notePart = decisionNote ? `: ${decisionNote}` : "";
      const rejectionMessage = `Approval rejected${actorPart}${notePart}`;

      this.db
        .prepare(
          `UPDATE workflow_step_results
           SET status = 'rejected',
               output = ?,
               completed_at = ?
           WHERE run_id = ? AND approval_id = ? AND status = 'awaiting_approval'`,
        )
        .run(rejectionMessage, decidedAt, existing.runId, id);

      this.db
        .prepare(
          `UPDATE workflow_runs
           SET status = 'rejected',
               error = ?,
               updated_at = ?,
               completed_at = ?
           WHERE id = ? AND pending_approval_id = ? AND status = 'awaiting_approval'`,
        )
        .run(rejectionMessage, decidedAt, decidedAt, existing.runId, id);
    }

    recordGovernanceEvent(
      {
        ...(existing.runId ? { sessionId: existing.runId } : {}),
        actor: decidedBy ?? "approver",
        eventType: "approval",
        toolName: existing.toolName ?? existing.stepId ?? existing.title,
        decision: `${normalized}${decisionNote ? `: ${decisionNote}` : ""}`,
        metadata: {
          approvalId: id,
          source: existing.source,
          ...(existing.runId ? { runId: existing.runId } : {}),
          ...(existing.stepId ? { stepId: existing.stepId } : {}),
        },
      },
      this.ledgerDbPath,
    );

    return this.get(id);
  }
}
