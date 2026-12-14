import { existsSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { isAbsolute, relative, resolve } from "node:path";
import {
  BudgetCircuitBreaker,
  ExecutionLedger,
  isLedgerEnabled,
  type LedgerEventRow,
} from "../core/governance/index.js";
import {
  KNOWLEDGE_AUTHORITIES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_SCOPES,
  KnowledgeStore,
  type KnowledgeAuthority,
  type KnowledgeCitation,
  type KnowledgeEntityType,
  type KnowledgeRecord,
  type KnowledgeScope,
} from "../core/knowledge/index.js";
import {
  kpiDbPath,
  KpiStore,
  STANDARD_SAAS_KPIS,
  type KpiBaselineDocument,
  type KpiDirection,
  type KpiPointInput,
} from "../core/kpi/index.js";
import { createMcpManager } from "../core/mcp/index.js";
import {
  checkPackFreshness,
  listInstalledPacks,
  verifyInstalledPacks,
} from "../core/packs/index.js";
import { createRuntimeMcpConfig } from "../core/runtime-config.js";
import {
  createKnowledgeStoreSink,
  harvestMcpSources,
  loadMcpSyncSources,
  loadSyncState,
  syncStateJsonPath,
  type McpServerToolManager,
  type McpToolCaller,
  type SyncKnowledgeSink,
} from "../core/sync/index.js";
import { knowledgeDbPath, ledgerDbPath } from "../core/utils/paths.js";
import {
  ApprovalInbox,
  WorkflowStore,
  decideApprovalAndResume,
  findWorkflow,
  loadWorkflows,
  runWorkflow,
  workflowsDbPath,
  type ApprovalItem,
  type WorkflowExecutorDeps,
} from "../core/workflows/index.js";
import {
  authorizeRequestPrincipal,
  createControlPlaneAuth,
  readSingleHeader,
  requiredActionForRequest,
  toTrustedViewerContext,
  validateCsrfAndOrigin,
  validateRequestHost,
  type AuthPrincipal,
  type ControlPlaneAuthManager,
  type ScopedTokenConfig,
} from "./auth.js";
import {
  renderControlPlaneCss,
  renderControlPlaneHtml,
  renderControlPlaneJs,
  renderControlPlaneManifest,
  renderControlPlaneSvgIcon,
} from "./ui.js";

const MAX_JSON_BODY_BYTES = 1_048_576; // 1 MiB
const STRICT_CSP =
  "default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": STRICT_CSP,
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

export type ControlPlaneApprovalStatus = "pending" | "approved" | "rejected";

export type ControlPlaneApprovalItem = {
  id: string;
  status: ControlPlaneApprovalStatus;
  title: string;
  prompt?: string;
  source?: string;
  runId?: string;
  stepId?: string;
  toolName?: string;
  payload?: Record<string, unknown>;
  decidedBy?: string;
  decisionNote?: string;
  createdAt: string;
  decidedAt?: string;
};

export type ApprovalDecideInput = {
  approvalId: string;
  decision: "approved" | "rejected";
  decidedBy: string;
  note?: string;
};

export interface ApprovalControlAdapter {
  list(options?: {
    status?: ControlPlaneApprovalStatus;
    limit?: number;
  }): ControlPlaneApprovalItem[] | Promise<ControlPlaneApprovalItem[]>;
  decide(
    input: ApprovalDecideInput,
  ): ControlPlaneApprovalItem | null | Promise<ControlPlaneApprovalItem | null>;
  subscribe?(
    listener: (event: {
      type: "approval.created" | "approval.decided";
      approval: ControlPlaneApprovalItem;
    }) => void,
  ): (() => void) | void;
}

export type ControlPlaneWorkflowSummary = {
  id: string;
  name: string;
  description?: string;
  stepCount?: number;
  scheduleCron?: string;
  sourcePath?: string;
};

export type ControlPlaneWorkflowRunSummary = {
  id: string;
  workflowId: string;
  status: "running" | "awaiting_approval" | "completed" | "failed" | "rejected";
  startedAt?: string;
  updatedAt?: string;
  completedAt?: string;
  error?: string;
  output?: unknown;
};

export interface WorkflowControlAdapter {
  listWorkflows():
    ControlPlaneWorkflowSummary[] | Promise<ControlPlaneWorkflowSummary[]>;
  listRuns?(options?: {
    limit?: number;
  }):
    | ControlPlaneWorkflowRunSummary[]
    | Promise<ControlPlaneWorkflowRunSummary[]>;
  runWorkflow(input: {
    workflowId: string;
    vars?: Record<string, unknown>;
    triggeredBy: string;
  }): ControlPlaneWorkflowRunSummary | Promise<ControlPlaneWorkflowRunSummary>;
}

export type ControlPlaneSyncHarvestResult = {
  ok: boolean;
  harvestedCount?: number;
  linkedCount?: number;
  sources?: Array<{
    sourceId: string;
    ok: boolean;
    upserted?: number;
    error?: string;
  }>;
  syncedAt: string;
};

export interface SyncControlAdapter {
  harvest(input?: {
    sourceId?: string;
    dryRun?: boolean;
    triggeredBy?: string;
  }): ControlPlaneSyncHarvestResult | Promise<ControlPlaneSyncHarvestResult>;
  status?(): Record<string, unknown> | Promise<Record<string, unknown>>;
}

export type ControlPlaneEvent = {
  type: string;
  timestamp?: string;
  [key: string]: unknown;
};

export type ControlPlaneServerOptions = {
  cwd?: string;
  orgName?: string;
  host?: string;
  port?: number;
  /** Additional DNS hostnames (or `host:port`) permitted past DNS-rebinding checks. */
  allowedHosts?: readonly string[];
  knowledgeDb?: string;
  ledgerDb?: string;
  kpiDb?: string;
  workflowsDb?: string;
  dailyBudgetUsd?: number;
  /** Explicit admin token; defaults to `HOOMAN_CONTROL_PLANE_TOKEN` or a random 256-bit boot token. */
  authToken?: string;
  /** Additional role-scoped bearer/login tokens (e.g. `viewer`, `operator`, `approver`). */
  additionalTokens?: readonly ScopedTokenConfig[];
  /** Trust reverse-proxy SSO headers when running behind an authenticating proxy. */
  trustProxyHeaders?: boolean;
  /** Optional secret for signing `HttpOnly; SameSite=Strict` session cookies. */
  sessionSecret?: string;
  /** Optional executor overrides for the default Slice 3 SQLite workflow/approval adapters. */
  workflowDeps?: Omit<WorkflowExecutorDeps, "store" | "cwd" | "dbPath">;
  /** Optional MCP tool caller override for the default Slice 2 MCP sync harvester adapter. */
  syncCallTool?: McpToolCaller;
  /** Optional MCP manager override for the default Slice 2 MCP sync harvester adapter. */
  syncMcpManager?: McpServerToolManager;
  /** Pluggable Slice 3 approval inbox adapter (defaults to live SQLite `ApprovalInbox`; pass `null` to disable). */
  approvalAdapter?: ApprovalControlAdapter | null;
  /** Pluggable Slice 3 workflow engine adapter (defaults to live SQLite `WorkflowStore` + `WorkflowRunner`; pass `null` to disable). */
  workflowAdapter?: WorkflowControlAdapter | null;
  /** Pluggable Slice 2 MCP sync harvester adapter (defaults to live `harvestMcpSources`; pass `null` to disable). */
  syncAdapter?: SyncControlAdapter | null;
};

export type ControlPlaneServer = {
  readonly server: Server;
  readonly auth: ControlPlaneAuthManager;
  readonly bootToken: string;
  start(): Promise<{ host: string; port: number; bootstrapUrl: string }>;
  close(): Promise<void>;
  broadcast(event: ControlPlaneEvent): void;
  notifyApproval(
    type: "approval.created" | "approval.decided",
    approval: ControlPlaneApprovalItem,
  ): void;
};

class BodyParseError extends Error {
  public readonly status: number;

  public constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: OutgoingHttpHeaders,
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function sendText(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  extraHeaders?: OutgoingHttpHeaders,
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": contentType,
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        settled = true;
        rejectPromise(
          new BodyParseError(413, "Request JSON body exceeds 1 MiB limit."),
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        rejectPromise(
          new BodyParseError(
            400,
            err instanceof Error ? err.message : "Failed to read request body.",
          ),
        );
      }
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolvePromise({});
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          resolvePromise(parsed as Record<string, unknown>);
          return;
        }
        rejectPromise(
          new BodyParseError(400, "JSON request body must be an object."),
        );
      } catch {
        rejectPromise(new BodyParseError(400, "Malformed JSON request body."));
      }
    });
  });
}

function isSecureRequest(req: IncomingMessage): boolean {
  const proto = readSingleHeader(req, "x-forwarded-proto");
  return proto?.toLowerCase() === "https";
}

function recordToCitation(record: KnowledgeRecord): KnowledgeCitation {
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

function isKnowledgeAuthority(value: unknown): value is KnowledgeAuthority {
  return (
    typeof value === "string" &&
    (KNOWLEDGE_AUTHORITIES as readonly string[]).includes(value)
  );
}

function isKnowledgeScope(value: unknown): value is KnowledgeScope {
  return (
    typeof value === "string" &&
    (KNOWLEDGE_SCOPES as readonly string[]).includes(value)
  );
}

function isKnowledgeEntityType(value: unknown): value is KnowledgeEntityType {
  return (
    typeof value === "string" &&
    (KNOWLEDGE_ENTITY_TYPES as readonly string[]).includes(value)
  );
}

function resolveWorkspaceSafePath(cwd: string, candidatePath: string): string {
  const resolvedCwd = resolve(cwd);
  const resolvedTarget = resolve(resolvedCwd, candidatePath);
  const rel = relative(resolvedCwd, resolvedTarget);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new BodyParseError(
      403,
      "Baseline file path must reside within the current workspace directory.",
    );
  }
  return resolvedTarget;
}

type SseClient = {
  res: ServerResponse;
  principal: AuthPrincipal;
};

export type DefaultControlPlaneAdaptersOptions = {
  cwd?: string;
  knowledgeDb?: string;
  ledgerDb?: string;
  workflowsDb?: string;
  workflowDeps?: Omit<WorkflowExecutorDeps, "store" | "cwd" | "dbPath">;
  syncCallTool?: McpToolCaller;
  syncMcpManager?: McpServerToolManager;
  onEvent?: (event: ControlPlaneEvent) => void;
  onApproval?: (
    type: "approval.created" | "approval.decided",
    approval: ControlPlaneApprovalItem,
  ) => void;
};

function toControlPlaneApprovalItem(
  item: ApprovalItem,
): ControlPlaneApprovalItem {
  return {
    id: item.id,
    status: item.status,
    title: item.title,
    prompt: item.prompt,
    source: item.source,
    ...(item.runId ? { runId: item.runId } : {}),
    ...(item.stepId ? { stepId: item.stepId } : {}),
    ...(item.toolName ? { toolName: item.toolName } : {}),
    ...(item.payload ? { payload: item.payload } : {}),
    ...(item.decidedBy ? { decidedBy: item.decidedBy } : {}),
    ...(item.decisionNote !== undefined
      ? { decisionNote: item.decisionNote }
      : {}),
    createdAt: item.createdAt,
    ...(item.decidedAt ? { decidedAt: item.decidedAt } : {}),
  };
}

function coerceWorkflowVars(
  rawVars?: Record<string, unknown>,
): Record<string, string> | undefined {
  if (!rawVars) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(rawVars)) {
    if (val === undefined || val === null) {
      continue;
    }
    out[key] =
      typeof val === "string"
        ? val
        : typeof val === "number" || typeof val === "boolean"
          ? String(val)
          : JSON.stringify(val);
  }
  return out;
}

/**
 * Builds live cross-slice Control Plane adapters backed by Slice 3's SQLite
 * `ApprovalInbox` + `WorkflowStore` + `WorkflowRunner` and Slice 2's
 * declarative `harvestMcpSources` harvester.
 */
export function createDefaultControlPlaneAdapters(
  opts: DefaultControlPlaneAdaptersOptions = {},
): {
  approvalAdapter: ApprovalControlAdapter;
  workflowAdapter: WorkflowControlAdapter;
  syncAdapter: SyncControlAdapter;
} {
  const cwd = opts.cwd ?? process.cwd();
  const kPath = opts.knowledgeDb ?? knowledgeDbPath("project", cwd);
  const lPath = opts.ledgerDb ?? ledgerDbPath();
  const wfPath = opts.workflowsDb ?? workflowsDbPath(cwd);

  const approvalAdapter: ApprovalControlAdapter = {
    list: (listOpts) => {
      if (wfPath !== ":memory:" && !existsSync(wfPath)) {
        return [];
      }
      const inbox = new ApprovalInbox({
        dbPath: wfPath,
        cwd,
        ledgerDbPath: lPath,
      });
      try {
        return inbox
          .list({
            ...(listOpts?.status ? { status: listOpts.status } : {}),
            ...(listOpts?.limit !== undefined ? { limit: listOpts.limit } : {}),
          })
          .map(toControlPlaneApprovalItem);
      } finally {
        inbox.close();
      }
    },
    decide: async (input) => {
      if (wfPath !== ":memory:" && !existsSync(wfPath)) {
        return null;
      }
      const { approval, run } = await decideApprovalAndResume(
        input.approvalId,
        input.decision,
        {
          ...opts.workflowDeps,
          cwd,
          dbPath: wfPath,
          ledgerDbPath: lPath,
          decidedBy: input.decidedBy,
          ...(input.note ? { decisionNote: input.note } : {}),
          actor: input.decidedBy,
        },
      );
      if (!approval) {
        return null;
      }
      if (run) {
        opts.onEvent?.({
          type: "workflow.resumed",
          workflowId: run.workflowId,
          runId: run.runId,
          status: run.status,
          ok: run.ok,
        });
        if (run.status === "awaiting_approval" && run.pendingApprovalId) {
          const inbox = new ApprovalInbox({
            dbPath: wfPath,
            cwd,
            ledgerDbPath: lPath,
          });
          try {
            const nextPending = inbox.get(run.pendingApprovalId);
            if (nextPending) {
              opts.onApproval?.(
                "approval.created",
                toControlPlaneApprovalItem(nextPending),
              );
            }
          } finally {
            inbox.close();
          }
        }
      }
      return toControlPlaneApprovalItem(approval);
    },
  };

  const workflowAdapter: WorkflowControlAdapter = {
    listWorkflows: () =>
      loadWorkflows({ cwd }).map((item) => ({
        id: item.id,
        name: item.definition.name,
        ...(item.definition.description
          ? { description: item.definition.description }
          : {}),
        stepCount: item.definition.steps.length,
        ...(item.scheduleCron ? { scheduleCron: item.scheduleCron } : {}),
        sourcePath: item.filePath,
      })),
    listRuns: (runOpts) => {
      if (wfPath !== ":memory:" && !existsSync(wfPath)) {
        return [];
      }
      const store = new WorkflowStore({
        dbPath: wfPath,
        cwd,
        ledgerDbPath: lPath,
      });
      try {
        return store.listRuns({ limit: runOpts?.limit ?? 25 }).map((r) => ({
          id: r.id,
          workflowId: r.workflowId,
          status: r.status,
          startedAt: r.createdAt,
          updatedAt: r.updatedAt,
          ...(r.completedAt ? { completedAt: r.completedAt } : {}),
          ...(r.error ? { error: r.error } : {}),
        }));
      } finally {
        store.close();
      }
    },
    runWorkflow: async (input) => {
      const found = findWorkflow(input.workflowId, { cwd });
      if (!found) {
        throw new BodyParseError(
          404,
          `Workflow "${input.workflowId}" not found.`,
        );
      }
      const vars = coerceWorkflowVars(input.vars);
      const store = new WorkflowStore({
        dbPath: wfPath,
        cwd,
        ledgerDbPath: lPath,
      });
      try {
        const result = await runWorkflow(found.definition, {
          ...opts.workflowDeps,
          cwd,
          workflowId: found.id,
          store,
          ledgerDbPath: lPath,
          actor: input.triggeredBy,
          ...(vars ? { vars } : {}),
        });
        if (result.status === "awaiting_approval" && result.pendingApprovalId) {
          const pending = store.approvals.get(result.pendingApprovalId);
          if (pending) {
            opts.onApproval?.(
              "approval.created",
              toControlPlaneApprovalItem(pending),
            );
          }
        }
        const record = store.getRun(result.runId);
        return {
          id: result.runId,
          workflowId: result.workflowId,
          status: result.status,
          ...(record?.createdAt ? { startedAt: record.createdAt } : {}),
          ...(record?.updatedAt ? { updatedAt: record.updatedAt } : {}),
          ...(record?.completedAt ? { completedAt: record.completedAt } : {}),
          ...(result.error ? { error: result.error } : {}),
          output: {
            ok: result.ok,
            ...(result.pendingApprovalId
              ? { pendingApprovalId: result.pendingApprovalId }
              : {}),
            steps: result.steps,
            artifacts: result.artifacts,
          },
        };
      } finally {
        store.close();
      }
    },
  };

  const syncAdapter: SyncControlAdapter = {
    harvest: async (input) => {
      const dryRun = Boolean(input?.dryRun);
      const sourceId = input?.sourceId?.trim() || undefined;
      const config = loadMcpSyncSources(cwd);
      const matching = config.sources.filter(
        (src) => src.enabled !== false && (!sourceId || src.id === sourceId),
      );
      if (matching.length === 0) {
        return {
          ok: true,
          harvestedCount: 0,
          linkedCount: 0,
          sources: [],
          syncedAt: new Date().toISOString(),
        };
      }

      let kStore: KnowledgeStore | undefined;
      let ownedManager:
        | (McpServerToolManager & { disconnect?: () => Promise<void> })
        | undefined;
      try {
        const sink: SyncKnowledgeSink = dryRun
          ? { upsertRecord: () => undefined }
          : (() => {
              kStore = new KnowledgeStore(kPath);
              return createKnowledgeStoreSink(kStore);
            })();

        if (!opts.syncCallTool && !opts.syncMcpManager) {
          ownedManager = createMcpManager(createRuntimeMcpConfig(cwd));
        }
        const summary = await harvestMcpSources({
          cwd,
          sources: config.sources,
          sink,
          statePath: syncStateJsonPath(cwd),
          ...(sourceId ? { sourceIds: [sourceId] } : {}),
          dryRun,
          ...(opts.syncCallTool
            ? { callTool: opts.syncCallTool }
            : { mcpManager: (opts.syncMcpManager ?? ownedManager)! }),
        });

        return {
          ok: summary.failedSources === 0,
          harvestedCount: summary.totalItemsSynced,
          linkedCount: summary.totalLinksCreated,
          sources: summary.results.map((r) => ({
            sourceId: r.sourceId,
            ok: r.ok,
            upserted: r.itemsSynced,
            ...(r.error ? { error: r.error } : {}),
          })),
          syncedAt: summary.harvestedAt,
        };
      } finally {
        kStore?.close();
        if (ownedManager?.disconnect) {
          await ownedManager.disconnect().catch(() => undefined);
        }
      }
    },
    status: () => {
      const config = loadMcpSyncSources(cwd);
      const state = loadSyncState(syncStateJsonPath(cwd), cwd);
      return {
        sources: config.sources,
        state,
      };
    },
  };

  return {
    approvalAdapter,
    workflowAdapter,
    syncAdapter,
  };
}

/**
 * Creates the hardened HTTP + SSE Executive Control Plane server.
 */
export function createControlPlaneServer(
  options: ControlPlaneServerOptions = {},
): ControlPlaneServer {
  const cwd = options.cwd ?? process.cwd();
  const configuredHost = options.host ?? "127.0.0.1";
  const kPath = options.knowledgeDb ?? knowledgeDbPath("project", cwd);
  const lPath = options.ledgerDb ?? ledgerDbPath();
  const kpiPath = options.kpiDb ?? kpiDbPath(cwd);
  const wfPath = options.workflowsDb ?? workflowsDbPath(cwd);

  const auth = createControlPlaneAuth({
    cwd,
    authToken: options.authToken,
    additionalTokens: options.additionalTokens,
    trustProxyHeaders: options.trustProxyHeaders,
    sessionSecret: options.sessionSecret,
  });

  let kpiStoreInstance: KpiStore | null = null;
  const sseClients = new Set<SseClient>();
  let recentApprovalEventKey = "";

  function getKpiStore(): KpiStore {
    if (!kpiStoreInstance) {
      kpiStoreInstance = new KpiStore(kpiPath);
    }
    return kpiStoreInstance;
  }

  function resolveOrgName(override?: string | null): string {
    if (override?.trim()) {
      return override.trim();
    }
    if (options.orgName?.trim()) {
      return options.orgName.trim();
    }
    const meta = getKpiStore().getMetadata();
    return meta.orgName?.trim() || "Organization";
  }

  function writeSseFrame(res: ServerResponse, event: ControlPlaneEvent): void {
    const payload: ControlPlaneEvent = {
      ...event,
      timestamp: event.timestamp ?? new Date().toISOString(),
    };
    const safeEventName =
      payload.type.replace(/[^a-zA-Z0-9._-]/g, "") || "message";
    res.write(`event: ${safeEventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  function broadcast(event: ControlPlaneEvent): void {
    for (const client of sseClients) {
      try {
        writeSseFrame(client.res, event);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function notifyApproval(
    type: "approval.created" | "approval.decided",
    approval: ControlPlaneApprovalItem,
  ): void {
    const dedupeKey = `${type}:${approval.id}:${approval.status}:${approval.decidedAt ?? ""}`;
    if (dedupeKey === recentApprovalEventKey) {
      return;
    }
    recentApprovalEventKey = dedupeKey;
    broadcast({
      type,
      approval,
    });
  }

  const defaultAdapters = createDefaultControlPlaneAdapters({
    cwd,
    knowledgeDb: kPath,
    ledgerDb: lPath,
    workflowsDb: wfPath,
    ...(options.workflowDeps ? { workflowDeps: options.workflowDeps } : {}),
    ...(options.syncCallTool ? { syncCallTool: options.syncCallTool } : {}),
    ...(options.syncMcpManager
      ? { syncMcpManager: options.syncMcpManager }
      : {}),
    onEvent: broadcast,
    onApproval: notifyApproval,
  });

  const usingDefaultApprovalAdapter = options.approvalAdapter === undefined;
  const approvalAdapter: ApprovalControlAdapter | undefined =
    options.approvalAdapter === undefined
      ? defaultAdapters.approvalAdapter
      : (options.approvalAdapter ?? undefined);
  const workflowAdapter: WorkflowControlAdapter | undefined =
    options.workflowAdapter === undefined
      ? defaultAdapters.workflowAdapter
      : (options.workflowAdapter ?? undefined);
  const syncAdapter: SyncControlAdapter | undefined =
    options.syncAdapter === undefined
      ? defaultAdapters.syncAdapter
      : (options.syncAdapter ?? undefined);

  const unsubscribeApprovals =
    approvalAdapter?.subscribe?.((evt) => {
      notifyApproval(evt.type, evt.approval);
    }) ?? undefined;

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.res.write(": ping\n\n");
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25_000);
  heartbeatTimer.unref();

  function readLedgerSummary(params: {
    periodDays: number;
    profileId?: string;
    dailyBudgetUsd?: number;
  }) {
    const sinceIso = new Date(
      Date.now() - params.periodDays * 86_400_000,
    ).toISOString();
    const budgetCap = params.dailyBudgetUsd ?? options.dailyBudgetUsd;

    if (lPath !== ":memory:" && !existsSync(lPath)) {
      return {
        available: false,
        periodDays: params.periodDays,
        sinceIso,
        todaySpendUsd: 0,
        periodSpendUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        turnCount: 0,
        toolCallCount: 0,
        policyDenyCount: 0,
        hookBlockCount: 0,
        budgetHaltCount: 0,
        denialCount: 0,
        eventCount: 0,
        ...(budgetCap !== undefined && budgetCap > 0
          ? {
              dailyBudgetUsd: budgetCap,
              budgetStatus: {
                status: "ok" as const,
                spentUsd: 0,
                capUsd: budgetCap,
              },
            }
          : {}),
        recentEvents: [] as LedgerEventRow[],
      };
    }

    const ledger = new ExecutionLedger(lPath);
    try {
      const today = ledger.spendForDay({
        ...(params.profileId ? { profileId: params.profileId } : {}),
      });
      const events = ledger.query({
        sinceIso,
        ...(params.profileId ? { profileId: params.profileId } : {}),
        limit: 10_000,
      });

      let periodSpendUsd = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let turnCount = 0;
      let toolCallCount = 0;
      let policyDenyCount = 0;
      let hookBlockCount = 0;
      let budgetHaltCount = 0;

      for (const ev of events) {
        periodSpendUsd += ev.costUsd;
        inputTokens += ev.inputTokens;
        outputTokens += ev.outputTokens;
        if (ev.eventType === "turn_start") turnCount += 1;
        else if (ev.eventType === "tool_call") toolCallCount += 1;
        else if (ev.eventType === "policy_deny") policyDenyCount += 1;
        else if (ev.eventType === "hook_block") hookBlockCount += 1;
        else if (ev.eventType === "budget_halt") budgetHaltCount += 1;
      }

      const budgetStatus =
        budgetCap !== undefined && budgetCap > 0
          ? new BudgetCircuitBreaker(ledger).checkDailyBudget({
              capUsd: budgetCap,
              ...(params.profileId ? { profileId: params.profileId } : {}),
            })
          : undefined;

      return {
        available: true,
        periodDays: params.periodDays,
        sinceIso,
        todaySpendUsd: today.costUsd,
        periodSpendUsd: Number(Math.max(0, periodSpendUsd).toFixed(6)),
        inputTokens,
        outputTokens,
        turnCount,
        toolCallCount,
        policyDenyCount,
        hookBlockCount,
        budgetHaltCount,
        denialCount: policyDenyCount + hookBlockCount,
        eventCount: events.length,
        ...(budgetCap !== undefined && budgetCap > 0
          ? { dailyBudgetUsd: budgetCap }
          : {}),
        ...(budgetStatus ? { budgetStatus } : {}),
        recentEvents: events.slice(0, 25),
      };
    } finally {
      ledger.close();
    }
  }

  const server = createServer(async (req, res) => {
    try {
      // 1. Strict Host header allowlist (DNS-rebinding defense)
      const hostCheck = validateRequestHost(req, {
        boundHost: configuredHost,
        allowedHosts: options.allowedHosts,
      });
      if (!hostCheck.ok) {
        sendJson(res, hostCheck.status, { error: hostCheck.error });
        return;
      }

      const method = (req.method ?? "GET").toUpperCase();
      const secure = isSecureRequest(req);
      const url = new URL(
        req.url ?? "/",
        `${secure ? "https" : "http"}://${hostCheck.host.rawHost}`,
      );

      // 2. Strict Origin / Sec-Fetch-Site / Content-Type: application/json CSRF defense
      const csrfCheck = validateCsrfAndOrigin({
        req,
        method,
        pathname: url.pathname,
        validatedHost: hostCheck.host,
        isSecure: secure,
        hasValidBearer: auth.hasValidBearerToken(req),
      });
      if (!csrfCheck.ok) {
        sendJson(res, csrfCheck.status, { error: csrfCheck.error });
        return;
      }

      // 3. Zero-terminal web app static shell & strict-CSP assets
      if (method === "GET" && url.pathname === "/") {
        sendText(
          res,
          200,
          "text/html; charset=utf-8",
          renderControlPlaneHtml({ orgName: resolveOrgName() }),
        );
        return;
      }

      if (method === "GET" && url.pathname === "/styles.css") {
        sendText(res, 200, "text/css; charset=utf-8", renderControlPlaneCss());
        return;
      }

      if (method === "GET" && url.pathname === "/app.js") {
        sendText(
          res,
          200,
          "application/javascript; charset=utf-8",
          renderControlPlaneJs(),
        );
        return;
      }

      if (method === "GET" && url.pathname === "/icon.svg") {
        sendText(
          res,
          200,
          "image/svg+xml; charset=utf-8",
          renderControlPlaneSvgIcon(),
        );
        return;
      }

      if (method === "GET" && url.pathname === "/manifest.json") {
        sendText(
          res,
          200,
          "application/manifest+json; charset=utf-8",
          renderControlPlaneManifest(resolveOrgName()),
        );
        return;
      }

      // 4. One-time /auth/bootstrap?token=... exchange into HttpOnly; SameSite=Strict cookie
      if (method === "GET" && url.pathname === "/auth/bootstrap") {
        const token = url.searchParams.get("token") ?? "";
        const actor = url.searchParams.get("actor") ?? undefined;
        const exchange = auth.exchangeBootstrapToken({
          token,
          ...(actor ? { actor } : {}),
          secure,
        });
        if (!exchange.ok) {
          sendJson(res, 401, { ok: false, error: exchange.error });
          return;
        }
        const accept = readSingleHeader(req, "accept") ?? "";
        if (accept.includes("text/html")) {
          sendText(
            res,
            200,
            "text/html; charset=utf-8",
            renderControlPlaneHtml({ orgName: resolveOrgName() }),
            {
              "set-cookie": exchange.setCookieHeader,
              "cache-control": "no-store",
            },
          );
          return;
        }
        sendJson(
          res,
          200,
          { ok: true, authenticated: true, user: exchange.user },
          { "set-cookie": exchange.setCookieHeader },
        );
        return;
      }

      // 5. Explicit JSON token login
      if (method === "POST" && url.pathname === "/api/auth/login") {
        const body = await readJsonBody(req);
        const token = typeof body.token === "string" ? body.token : "";
        const actor = typeof body.actor === "string" ? body.actor : undefined;
        const email = typeof body.email === "string" ? body.email : undefined;
        const loginRes = auth.login({
          token,
          ...(actor ? { actor } : {}),
          ...(email ? { email } : {}),
          secure,
        });
        if (!loginRes.ok) {
          sendJson(res, 401, { ok: false, error: loginRes.error });
          return;
        }
        sendJson(
          res,
          200,
          { ok: true, authenticated: true, user: loginRes.user },
          { "set-cookie": loginRes.setCookieHeader },
        );
        return;
      }

      // 6. Mandatory Authentication & RBAC Gate (ZERO local-bypass!)
      const principal = auth.authenticate(req);
      if (!principal) {
        sendJson(res, 401, {
          error: "Authentication required.",
          authRequired: true,
        });
        return;
      }

      const requiredAction = requiredActionForRequest(method, url.pathname);
      if (requiredAction) {
        const authz = authorizeRequestPrincipal(principal, requiredAction);
        if (!authz.allowed) {
          sendJson(res, 403, {
            error: authz.reason,
            requiredAction,
            actualRole: principal.role,
          });
          return;
        }
      }

      const trustedViewer = toTrustedViewerContext(principal);
      const trustedActor = principal.email ?? principal.id;

      if (method === "GET" && url.pathname === "/api/auth/me") {
        sendJson(res, 200, {
          authenticated: true,
          user: principal,
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/auth/logout") {
        sendJson(
          res,
          200,
          { ok: true },
          { "set-cookie": auth.logoutHeader(secure) },
        );
        return;
      }

      // 7. Live Server-Sent Events stream (/api/events)
      if (method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        res.flushHeaders();

        const client: SseClient = { res, principal };
        sseClients.add(client);

        writeSseFrame(res, {
          type: "connected",
          role: principal.role,
          actor: trustedActor,
        });

        req.on("close", () => {
          sseClients.delete(client);
        });
        return;
      }

      // 8. Unified Executive Overview (/api/overview)
      if (method === "GET" && url.pathname === "/api/overview") {
        const ledger = readLedgerSummary({ periodDays: 30 });
        const packs = listInstalledPacks(cwd);
        const scorecard = getKpiStore().computeScorecard({
          orgName: resolveOrgName(),
          ledgerDb: lPath,
          periodDays: 30,
        });

        let knowledgeStats = {
          totalAccessible: 0,
          confirmedCount: 0,
          candidateCount: 0,
          byType: {} as Record<string, number>,
        };
        if (kPath === ":memory:" || existsSync(kPath)) {
          const kStore = new KnowledgeStore(kPath);
          try {
            const records = kStore.listRecords({
              limit: 500,
              viewer: trustedViewer,
            });
            const byType: Record<string, number> = {};
            let confirmedCount = 0;
            let candidateCount = 0;
            for (const rec of records) {
              if (rec.status === "confirmed") confirmedCount += 1;
              else if (rec.status === "candidate") candidateCount += 1;
              byType[rec.type] = (byType[rec.type] ?? 0) + 1;
            }
            knowledgeStats = {
              totalAccessible: records.length,
              confirmedCount,
              candidateCount,
              byType,
            };
          } finally {
            kStore.close();
          }
        }

        const pendingApprovals = approvalAdapter
          ? await approvalAdapter.list({
              status: "pending",
              limit: 100,
            })
          : [];
        const workflows = workflowAdapter
          ? await workflowAdapter.listWorkflows()
          : [];

        sendJson(res, 200, {
          orgName: scorecard.orgName,
          generatedAt: new Date().toISOString(),
          user: principal,
          ledger,
          packs: {
            count: packs.length,
            items: packs,
          },
          knowledge: knowledgeStats,
          kpis: {
            totals: scorecard.totals,
            aiRoi: scorecard.aiRoi,
            levers: scorecard.levers,
          },
          approvals: {
            configured: Boolean(approvalAdapter),
            pendingCount: pendingApprovals.length,
          },
          workflows: {
            configured: Boolean(workflowAdapter),
            count: workflows.length,
          },
          sync: {
            configured: Boolean(syncAdapter),
          },
        });
        return;
      }

      // 9. ExecutionLedger summary (/api/ledger/summary)
      if (method === "GET" && url.pathname === "/api/ledger/summary") {
        const daysParam = url.searchParams.get("days");
        const periodDays = daysParam
          ? Math.max(1, Number.parseInt(daysParam, 10) || 30)
          : 30;
        const profileId =
          url.searchParams.get("profileId")?.trim() || undefined;
        const budgetParam = url.searchParams.get("dailyBudgetUsd");
        const parsedBudget =
          budgetParam !== null ? Number(budgetParam) : undefined;
        const summary = readLedgerSummary({
          periodDays,
          ...(profileId ? { profileId } : {}),
          ...(parsedBudget !== undefined &&
          Number.isFinite(parsedBudget) &&
          parsedBudget > 0
            ? { dailyBudgetUsd: parsedBudget }
            : {}),
        });
        sendJson(res, 200, summary);
        return;
      }

      // 10. 5-Lever KPI Scorecard endpoints
      if (method === "GET" && url.pathname === "/api/kpis/scorecard") {
        const daysParam = url.searchParams.get("days");
        const periodDays = daysParam
          ? Math.max(1, Number.parseInt(daysParam, 10) || 30)
          : 30;
        const rateParam = url.searchParams.get("hourlyRateUsd");
        const hourlyRateUsd =
          rateParam !== null && Number(rateParam) > 0
            ? Number(rateParam)
            : undefined;
        const orgParam = url.searchParams.get("orgName");
        const scorecard = getKpiStore().computeScorecard({
          orgName: resolveOrgName(orgParam),
          ledgerDb: lPath,
          periodDays,
          ...(hourlyRateUsd !== undefined ? { hourlyRateUsd } : {}),
        });
        sendJson(res, 200, {
          scorecard,
          catalog: STANDARD_SAAS_KPIS,
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/kpis/record") {
        const body = await readJsonBody(req);
        if (typeof body.metricKey !== "string" || !body.metricKey.trim()) {
          sendJson(res, 400, { ok: false, error: "metricKey is required." });
          return;
        }
        if (typeof body.value !== "number" || !Number.isFinite(body.value)) {
          sendJson(res, 400, {
            ok: false,
            error: "Finite numeric value is required.",
          });
          return;
        }
        const direction =
          body.direction === "higher_is_better" ||
          body.direction === "lower_is_better"
            ? (body.direction as KpiDirection)
            : undefined;
        const input: KpiPointInput = {
          metricKey: body.metricKey.trim(),
          value: body.value,
          ...(typeof body.lever === "string" ? { lever: body.lever } : {}),
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          ...(typeof body.unit === "string" ? { unit: body.unit } : {}),
          ...(direction ? { direction } : {}),
          ...(typeof body.isBaseline === "boolean"
            ? { isBaseline: body.isBaseline }
            : {}),
          ...(typeof body.target90d === "number" &&
          Number.isFinite(body.target90d)
            ? { target90d: body.target90d }
            : body.target90d === null
              ? { target90d: null }
              : {}),
          ...(typeof body.source === "string" ? { source: body.source } : {}),
          ...(typeof body.recordedAt === "string"
            ? { recordedAt: body.recordedAt }
            : {}),
          ...(typeof body.notes === "string" ? { notes: body.notes } : {}),
        };
        try {
          const store = getKpiStore();
          const point = store.recordSnapshot(input);
          const scorecard = store.computeScorecard({
            orgName: resolveOrgName(),
            ledgerDb: lPath,
          });
          broadcast({
            type: "kpi.updated",
            metricKey: point.metricKey,
            lever: point.lever,
            value: point.value,
          });
          sendJson(res, 200, { ok: true, point, scorecard });
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (method === "POST" && url.pathname === "/api/kpis/import-baseline") {
        const body = await readJsonBody(req);
        const replaceExistingBaselines =
          typeof body.replaceExistingBaselines === "boolean"
            ? body.replaceExistingBaselines
            : true;

        let source: string | KpiBaselineDocument;
        if (typeof body.filePath === "string" && body.filePath.trim()) {
          source = resolveWorkspaceSafePath(cwd, body.filePath.trim());
        } else if (
          body.baseline &&
          typeof body.baseline === "object" &&
          !Array.isArray(body.baseline)
        ) {
          source = body.baseline as KpiBaselineDocument;
        } else {
          source = body as unknown as KpiBaselineDocument;
        }

        try {
          const store = getKpiStore();
          const imported = store.importBaseline(source, {
            replaceExistingBaselines,
          });
          const scorecard = store.computeScorecard({
            orgName: resolveOrgName(imported.orgName),
            ledgerDb: lPath,
          });
          broadcast({
            type: "kpi.baseline_imported",
            importedCount: imported.importedCount,
          });
          sendJson(res, 200, {
            ok: true,
            ...imported,
            scorecard,
          });
        } catch (err) {
          const status = err instanceof BodyParseError ? err.status : 400;
          sendJson(res, status, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      // 11. Company Brain Knowledge endpoints (strictly ACL-enforced with trustedViewer!)
      if (method === "GET" && url.pathname === "/api/knowledge/search") {
        const q = (
          url.searchParams.get("q") ??
          url.searchParams.get("query") ??
          ""
        ).trim();
        const limitParam = url.searchParams.get("limit");
        const limit = limitParam
          ? Math.max(1, Math.min(Number.parseInt(limitParam, 10) || 20, 100))
          : 20;
        const scopeParam = url.searchParams.get("scope");
        const typeParam = url.searchParams.get("type");
        const includeSuperseded =
          url.searchParams.get("includeSuperseded") === "true";

        const store = new KnowledgeStore(kPath);
        try {
          if (!q) {
            const records = store.listRecords({
              ...(isKnowledgeScope(scopeParam) ? { scope: scopeParam } : {}),
              ...(isKnowledgeEntityType(typeParam) ? { type: typeParam } : {}),
              ...(!includeSuperseded ? { status: "confirmed" } : {}),
              limit,
              viewer: trustedViewer,
            });
            sendJson(res, 200, {
              grounded: records.length > 0,
              hits: records.map((record) => ({
                record,
                score: 1,
                citation: recordToCitation(record),
              })),
            });
            return;
          }

          const response = store.search(q, {
            ...(isKnowledgeScope(scopeParam) ? { scopes: [scopeParam] } : {}),
            ...(isKnowledgeEntityType(typeParam) ? { types: [typeParam] } : {}),
            includeSuperseded,
            limit,
            viewer: trustedViewer,
          });
          sendJson(res, 200, response);
        } finally {
          store.close();
        }
        return;
      }

      if (
        method === "GET" &&
        url.pathname.startsWith("/api/knowledge/entity/")
      ) {
        const rawId = url.pathname.slice("/api/knowledge/entity/".length);
        const decodedId = decodeURIComponent(rawId).trim();
        if (!decodedId) {
          sendJson(res, 400, { error: "Entity id is required." });
          return;
        }
        const store = new KnowledgeStore(kPath);
        try {
          const entity = store.getEntityWithTimeline(decodedId, trustedViewer);
          if (!entity) {
            sendJson(res, 404, {
              error: "Knowledge record not found or access denied.",
            });
            return;
          }
          sendJson(res, 200, entity);
        } finally {
          store.close();
        }
        return;
      }

      if (method === "GET" && url.pathname === "/api/knowledge/graph") {
        const target = (
          url.searchParams.get("id") ??
          url.searchParams.get("q") ??
          url.searchParams.get("query") ??
          ""
        ).trim();
        if (!target) {
          sendJson(res, 400, { error: "Query parameter id or q is required." });
          return;
        }
        const depthParam = url.searchParams.get("depth");
        const limitParam = url.searchParams.get("limit");
        const depth = depthParam ? Number.parseInt(depthParam, 10) : undefined;
        const limit = limitParam ? Number.parseInt(limitParam, 10) : undefined;

        const store = new KnowledgeStore(kPath);
        try {
          const graph = store.getEntityGraph(target, {
            ...(depth !== undefined && Number.isFinite(depth) ? { depth } : {}),
            ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
            viewer: trustedViewer,
          });
          sendJson(res, 200, graph);
        } finally {
          store.close();
        }
        return;
      }

      if (method === "POST" && url.pathname === "/api/knowledge/correct") {
        const body = await readJsonBody(req);
        const recordId =
          typeof body.recordId === "string" ? body.recordId.trim() : "";
        const correctedTruth =
          typeof body.correctedTruth === "string"
            ? body.correctedTruth.trim()
            : "";
        if (!recordId || !correctedTruth) {
          sendJson(res, 400, {
            ok: false,
            error: "recordId and correctedTruth are required.",
          });
          return;
        }

        // Explicitly ignore any client-supplied `isAdmin`, `role`, `viewer`, or `actor` fields.
        const requestedAuthority = isKnowledgeAuthority(body.authority)
          ? body.authority
          : undefined;
        const source =
          typeof body.source === "string" && body.source.trim()
            ? body.source.trim()
            : undefined;

        const store = new KnowledgeStore(kPath);
        try {
          const corrected = store.confirmCorrection({
            recordId,
            correctedTruth,
            actor: trustedActor,
            ...(requestedAuthority ? { authority: requestedAuthority } : {}),
            ...(source ? { source } : {}),
            viewer: trustedViewer,
            enforceAcl: true,
          });
          broadcast({
            type: "knowledge.corrected",
            recordId: corrected.id,
            supersedesId: recordId,
            actor: trustedActor,
          });
          sendJson(res, 200, { ok: true, record: corrected });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const recordExistsInStore =
            store.getRecord(recordId, { isAdmin: true }) !== null;
          const status = recordExistsInStore ? 403 : 404;
          sendJson(res, status, { ok: false, error: msg });
        } finally {
          store.close();
        }
        return;
      }

      // 12. Installed Packs endpoints (/api/packs & /api/packs/verify)
      if (method === "GET" && url.pathname === "/api/packs") {
        const packs = listInstalledPacks(cwd);
        const freshness = checkPackFreshness({ cwd });
        sendJson(res, 200, { packs, freshness });
        return;
      }

      if (method === "POST" && url.pathname === "/api/packs/verify") {
        const results = verifyInstalledPacks(cwd);
        const ok = results.every((r) => r.ok);
        sendJson(res, 200, { ok, results });
        return;
      }

      // 13. Pluggable Slice 3 Approvals endpoints (/api/approvals & /api/approvals/decide)
      if (method === "GET" && url.pathname === "/api/approvals") {
        if (!approvalAdapter) {
          sendJson(res, 200, {
            configured: false,
            approvals: [],
            pendingCount: 0,
          });
          return;
        }
        const statusParam = url.searchParams.get("status");
        const statusFilter: ControlPlaneApprovalStatus | undefined =
          statusParam === "pending" ||
          statusParam === "approved" ||
          statusParam === "rejected"
            ? statusParam
            : undefined;
        const limitParam = url.searchParams.get("limit");
        const limit = limitParam
          ? Math.max(1, Math.min(Number.parseInt(limitParam, 10) || 50, 200))
          : 50;

        const approvals = await approvalAdapter.list({
          ...(statusFilter ? { status: statusFilter } : {}),
          limit,
        });
        const pendingList =
          statusFilter === "pending"
            ? approvals
            : await approvalAdapter.list({
                status: "pending",
                limit: 200,
              });

        sendJson(res, 200, {
          configured: true,
          approvals,
          pendingCount: pendingList.length,
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/approvals/decide") {
        const body = await readJsonBody(req);
        const approvalId =
          typeof body.approvalId === "string" && body.approvalId.trim()
            ? body.approvalId.trim()
            : typeof body.id === "string" && body.id.trim()
              ? body.id.trim()
              : "";
        const decision = body.decision;
        const note =
          typeof body.note === "string" && body.note.trim()
            ? body.note.trim()
            : undefined;

        if (!approvalId) {
          sendJson(res, 400, { ok: false, error: "approvalId is required." });
          return;
        }
        if (decision !== "approved" && decision !== "rejected") {
          sendJson(res, 400, {
            ok: false,
            error: 'decision must be "approved" or "rejected".',
          });
          return;
        }
        if (!approvalAdapter) {
          sendJson(res, 200, {
            ok: false,
            configured: false,
            status: "unconfigured",
            message: "Approval adapter is not configured.",
          });
          return;
        }

        const updated = await approvalAdapter.decide({
          approvalId,
          decision,
          decidedBy: trustedActor,
          ...(note ? { note } : {}),
        });
        if (!updated) {
          sendJson(res, 404, {
            ok: false,
            error: `Approval "${approvalId}" not found.`,
          });
          return;
        }

        if (!usingDefaultApprovalAdapter || !isLedgerEnabled()) {
          try {
            const ledger = new ExecutionLedger(lPath);
            try {
              ledger.record({
                actor: trustedActor,
                eventType: "approval",
                ...(updated.toolName ? { toolName: updated.toolName } : {}),
                decision,
                metadata: {
                  approvalId: updated.id,
                  ...(updated.runId ? { runId: updated.runId } : {}),
                  ...(note ? { note } : {}),
                },
              });
            } finally {
              ledger.close();
            }
          } catch {
            // Best-effort ledger audit logging
          }
        }

        notifyApproval("approval.decided", updated);
        sendJson(res, 200, {
          ok: true,
          configured: true,
          approval: updated,
        });
        return;
      }

      // 14. Pluggable Slice 3 Workflows endpoints (/api/workflows & /api/workflows/run)
      if (method === "GET" && url.pathname === "/api/workflows") {
        if (!workflowAdapter) {
          sendJson(res, 200, {
            configured: false,
            workflows: [],
            runs: [],
          });
          return;
        }
        const workflows = await workflowAdapter.listWorkflows();
        const runs = workflowAdapter.listRuns
          ? await workflowAdapter.listRuns({ limit: 25 })
          : [];
        sendJson(res, 200, {
          configured: true,
          workflows,
          runs,
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/workflows/run") {
        const body = await readJsonBody(req);
        const workflowId =
          typeof body.workflowId === "string" ? body.workflowId.trim() : "";
        if (!workflowId) {
          sendJson(res, 400, { ok: false, error: "workflowId is required." });
          return;
        }
        if (!workflowAdapter) {
          sendJson(res, 200, {
            ok: false,
            configured: false,
            status: "unconfigured",
            message: "Workflow adapter is not configured.",
          });
          return;
        }
        const vars =
          body.vars &&
          typeof body.vars === "object" &&
          !Array.isArray(body.vars)
            ? (body.vars as Record<string, unknown>)
            : undefined;

        const run = await workflowAdapter.runWorkflow({
          workflowId,
          ...(vars ? { vars } : {}),
          triggeredBy: trustedActor,
        });
        broadcast({
          type: "workflow.run",
          workflowId,
          run,
        });
        sendJson(res, 200, {
          ok: true,
          configured: true,
          run,
        });
        return;
      }

      // 15. Pluggable Slice 2 MCP Harvester endpoint (/api/sync/harvest)
      if (method === "POST" && url.pathname === "/api/sync/harvest") {
        const body = await readJsonBody(req);
        if (!syncAdapter) {
          sendJson(res, 200, {
            ok: false,
            configured: false,
            status: "unconfigured",
            message: "Sync adapter is not configured.",
          });
          return;
        }
        const sourceId =
          typeof body.sourceId === "string" && body.sourceId.trim()
            ? body.sourceId.trim()
            : undefined;
        const dryRun = body.dryRun === true;
        const result = await syncAdapter.harvest({
          ...(sourceId ? { sourceId } : {}),
          dryRun,
          triggeredBy: trustedActor,
        });
        broadcast({
          type: "sync.completed",
          result,
        });
        sendJson(res, 200, {
          configured: true,
          ...result,
        });
        return;
      }

      sendJson(res, 404, { error: "Not found." });
    } catch (err) {
      if (err instanceof BodyParseError) {
        sendJson(res, err.status, { ok: false, error: err.message });
        return;
      }
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : "Internal server error.",
      });
    }
  });

  return {
    server,
    auth,
    bootToken: auth.bootToken,
    broadcast,
    notifyApproval,
    start: () =>
      new Promise<{ host: string; port: number; bootstrapUrl: string }>(
        (resolvePromise, rejectPromise) => {
          const onError = (err: Error) => {
            server.off("error", onError);
            rejectPromise(err);
          };
          server.once("error", onError);
          server.listen(options.port ?? 4173, configuredHost, () => {
            server.off("error", onError);
            const addr = server.address();
            const boundPort =
              addr && typeof addr === "object"
                ? addr.port
                : (options.port ?? 4173);
            const urlHost =
              configuredHost.includes(":") && !configuredHost.startsWith("[")
                ? `[${configuredHost}]`
                : configuredHost;
            const ticket = auth.issueBootstrapTicket();
            const bootstrapUrl = `http://${urlHost}:${boundPort}/auth/bootstrap?token=${ticket}`;
            resolvePromise({
              host: configuredHost,
              port: boundPort,
              bootstrapUrl,
            });
          });
        },
      ),
    close: () =>
      new Promise<void>((resolvePromise) => {
        clearInterval(heartbeatTimer);
        if (typeof unsubscribeApprovals === "function") {
          try {
            unsubscribeApprovals();
          } catch {
            // ignore
          }
        }
        for (const client of sseClients) {
          try {
            client.res.end();
          } catch {
            // ignore
          }
        }
        sseClients.clear();
        server.closeAllConnections?.();
        const finish = () => {
          try {
            kpiStoreInstance?.close();
          } catch {
            // ignore
          }
          kpiStoreInstance = null;
          resolvePromise();
        };
        if (!server.listening) {
          finish();
          return;
        }
        server.close(() => finish());
      }),
  };
}
