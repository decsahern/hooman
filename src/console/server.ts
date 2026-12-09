import { existsSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import { ArtifactStore } from "../core/artifacts/index.js";
import {
  generateMorningBrief,
  processMeetingWriteback,
} from "../core/chief-of-staff/index.js";
import {
  checkConnectorStatuses,
  listCustomMcpServers,
  removeMcpServer,
  saveConnectorToMcpConfig,
  saveCustomMcpServer,
} from "../core/connectors/index.js";
import {
  ExecutionLedger,
  generateAutoCompoundProposals,
} from "../core/governance/index.js";
import { getGitHooksStatus, loadEffectiveHooks } from "../core/hooks/index.js";
import {
  JOB_STATUSES,
  JobRunner,
  JobStore,
  jobsDbPath,
  type JobStatus,
  type JobStepExecutor,
} from "../core/jobs/index.js";
import {
  autoIngestWorkspaceContext,
  KnowledgeStore,
  type KnowledgeViewerContext,
} from "../core/knowledge/index.js";
import {
  generateTurnaroundReport,
  kpiDbPath,
  KpiStore,
  STANDARD_SAAS_KPIS,
  type ActiveJobSummaryItem,
  type KpiPointInput,
} from "../core/kpi/index.js";
import { checkPackFreshness, listInstalledPacks } from "../core/packs/index.js";
import { loadEffectivePolicy } from "../core/policy/index.js";
import {
  BUILT_IN_SYNC_ADAPTERS,
  completeOAuthCallback,
  getOAuthProvider,
  listOAuthProviderStatuses,
  loadSyncState,
  oauthTokensPath,
  startOAuthFlow,
  SyncEngine,
  syncStateJsonPath,
} from "../core/sync/index.js";
import {
  knowledgeDbPath,
  ledgerDbPath,
  localArtifactsPath,
  localWorkflowsPath,
  mcpJsonPath,
} from "../core/utils/paths.js";
import {
  draftWorkflowFromDescription,
  findWorkflow,
  loadWorkflows,
  runWorkflow,
  saveWorkflowDefinition,
  type WorkflowDefinition,
} from "../core/workflows/index.js";
import { loadDaemonProfiles } from "../daemon/profiles/index.js";
import { ApprovalInbox, type ApprovalStatus } from "./approval-queue.js";
import {
  createConsoleAuth,
  hasRequiredRole,
  requiredRoleForRequest,
} from "./auth.js";
import { getCockpitSetupStatus, saveCockpitSetup } from "./setup.js";
import {
  renderConsoleHtml,
  renderConsoleManifest,
  renderConsoleSvgIcon,
} from "./ui.js";

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: OutgoingHttpHeaders,
): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        ) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
          return;
        }
      } catch {
        // ignore invalid json
      }
      resolve({});
    });
  });
}

function isSecureRequest(req: IncomingMessage): boolean {
  const proto = req.headers["x-forwarded-proto"];
  const first = Array.isArray(proto) ? proto[0] : proto;
  return first?.split(",")[0]?.trim().toLowerCase() === "https";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderOAuthCallbackHtml(input: {
  ok: boolean;
  title: string;
  message: string;
}): string {
  const accent = input.ok ? "#8ec06c" : "#ee4c58";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)} — Hooman Cockpit</title>
  <style>
    body { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; background: #0f1419; color: #eef3f7; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 420px; width: 100%; background: #161d24; border: 1px solid #27323d; border-radius: 6px; padding: 20px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 11px; border: 1px solid ${accent}; color: ${accent}; margin-bottom: 10px; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #9ba5a8; margin: 0 0 16px; }
    a { display: inline-flex; align-items: center; height: 32px; padding: 0 12px; border-radius: 6px; background: #0091cd; color: #fff; text-decoration: none; font-size: 12px; font-weight: 500; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">${input.ok ? "Connected" : "OAuth error"}</span>
    <h1>${escapeHtml(input.title)}</h1>
    <p>${escapeHtml(input.message)}</p>
    <a href="/?tab=connectors">Return to Hooman Cockpit</a>
  </div>
</body>
</html>`;
}

export type DeliverDigestInput = {
  channel: "slack" | "teams" | "email";
  webhookUrl: string;
  title: string;
  markdown: string;
};

export type DeliverDigestResult = {
  ok: boolean;
  status?: number;
  error?: string;
};

export type DeliverDigestFn = (
  input: DeliverDigestInput,
) => Promise<DeliverDigestResult>;

export type ConsoleServerOptions = {
  cwd?: string;
  host?: string;
  port?: number;
  knowledgeDb?: string;
  ledgerDb?: string;
  jobsDb?: string;
  kpiDb?: string;
  artifactsDir?: string;
  mcpConfigPath?: string;
  configPath?: string;
  approvalInbox?: ApprovalInbox;
  /** Optional custom step executors for the Cockpit JobRunner. */
  jobStepExecutors?: {
    executeAgentStep?: JobStepExecutor;
    executeShellStep?: JobStepExecutor;
    evaluateKpiStep?: JobStepExecutor;
  };
  /** Optional shared bearer/login token enabling enterprise auth gate. */
  authToken?: string;
  /** Trust reverse-proxy SSO headers (`X-Forwarded-Email`, `X-Forwarded-User`, `Cf-Access-Authenticated-User-Email`). */
  trustProxyHeaders?: boolean;
  /** Optional secret for signing HttpOnly session cookies. */
  sessionSecret?: string;
  /** Optional live agent turn runner for `/api/chat`; falls back to grounded knowledge search when omitted. */
  runChatTurn?: (input: { message: string; mode: string }) => Promise<string>;
  /** Optional digest delivery handler for `POST /api/chief-of-staff/deliver`. */
  deliverDigest?: DeliverDigestFn;
  /** Optional OAuth token vault path override (defaults to `~/.hooman/oauth-tokens.json`). */
  oauthVaultPath?: string;
  /** Optional sync state file path override (defaults to `<cwd>/.hooman/sync-state.json`). */
  syncStatePath?: string;
  /** Optional custom fetch implementation for OAuth callback & SyncEngine (useful in tests). */
  syncFetchImpl?: typeof fetch;
};

/**
 * Self-hosted local Enterprise/CEO Web Cockpit bound strictly to `127.0.0.1`
 * by default: live chat, 1-click Approval Inbox, Chief-of-Staff morning brief &
 * meeting writeback, Knowledge Explorer, Workflows, Connectors, Spend Ledger,
 * First-Run Setup Wizard, and optional Enterprise Auth/SSO + RBAC.
 */
export function createConsoleServer(options: ConsoleServerOptions = {}) {
  const cwd = options.cwd ?? process.cwd();
  const kPath = options.knowledgeDb ?? knowledgeDbPath("project", cwd);
  const lPath = options.ledgerDb ?? ledgerDbPath();
  const jPath = options.jobsDb ?? jobsDbPath(cwd);
  const kpiPath = options.kpiDb ?? kpiDbPath(cwd);
  const aDir = options.artifactsDir ?? localArtifactsPath(cwd);
  const mcpPath = options.mcpConfigPath ?? mcpJsonPath();
  const vaultPath = options.oauthVaultPath ?? oauthTokensPath();
  const syncStatePath = options.syncStatePath ?? syncStateJsonPath(cwd);
  const inbox = options.approvalInbox ?? new ApprovalInbox({ ledgerDb: lPath });
  const auth = createConsoleAuth({
    cwd,
    authToken: options.authToken,
    trustProxyHeaders: options.trustProxyHeaders,
    sessionSecret: options.sessionSecret,
  });

  let jobStoreInstance: JobStore | null = null;
  let jobRunnerInstance: JobRunner | null = null;
  let kpiStoreInstance: KpiStore | null = null;

  function getJobsContext(): { store: JobStore; runner: JobRunner } {
    if (!jobStoreInstance) {
      jobStoreInstance = new JobStore(jPath);
      jobRunnerInstance = new JobRunner({
        store: jobStoreInstance,
        approvalInbox: inbox,
        ...(options.jobStepExecutors?.executeAgentStep
          ? { executeAgentStep: options.jobStepExecutors.executeAgentStep }
          : {}),
        ...(options.jobStepExecutors?.executeShellStep
          ? { executeShellStep: options.jobStepExecutors.executeShellStep }
          : {}),
        ...(options.jobStepExecutors?.evaluateKpiStep
          ? { evaluateKpiStep: options.jobStepExecutors.evaluateKpiStep }
          : {}),
      });
    }
    return { store: jobStoreInstance, runner: jobRunnerInstance! };
  }

  function hasJobsDbAvailable(): boolean {
    return (
      jobStoreInstance !== null || jPath === ":memory:" || existsSync(jPath)
    );
  }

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
    const status = getCockpitSetupStatus({
      cwd,
      configPath: options.configPath,
    });
    return status.orgName?.trim() || "Organization";
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(renderConsoleHtml());
      return;
    }

    if (method === "GET" && url.pathname === "/manifest.json") {
      res.writeHead(200, {
        "content-type": "application/manifest+json; charset=utf-8",
      });
      res.end(renderConsoleManifest());
      return;
    }

    if (method === "GET" && url.pathname === "/icon.svg") {
      res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8" });
      res.end(renderConsoleSvgIcon());
      return;
    }

    // Auth endpoints (always reachable so UI can bootstrap sign-in state)
    if (method === "GET" && url.pathname === "/api/auth/me") {
      const user = auth.authenticate(req);
      sendJson(res, 200, {
        authEnabled: auth.enabled,
        hasTokenAuth: auth.hasTokenAuth,
        trustProxyHeaders: auth.trustProxyHeaders,
        authenticated: Boolean(user),
        user,
      });
      return;
    }

    if (method === "POST" && url.pathname === "/api/auth/login") {
      const body = await readJsonBody(req);
      const token = typeof body.token === "string" ? body.token : "";
      const email = typeof body.email === "string" ? body.email : undefined;
      const result = auth.login({
        token,
        email,
        secure: isSecureRequest(req),
      });
      if (!result.ok) {
        sendJson(res, 401, { ok: false, error: result.error });
        return;
      }
      sendJson(
        res,
        200,
        { ok: true, user: result.user },
        { "set-cookie": result.setCookieHeader },
      );
      return;
    }

    if (method === "POST" && url.pathname === "/api/auth/logout") {
      sendJson(
        res,
        200,
        { ok: true },
        { "set-cookie": auth.logoutHeader(isSecureRequest(req)) },
      );
      return;
    }

    // Enterprise auth & RBAC gate (no-op when auth is disabled on localhost)
    const principal = auth.authenticate(req);
    const requiredRole = requiredRoleForRequest(method, url.pathname);
    if (requiredRole) {
      if (!principal) {
        sendJson(res, 401, {
          error: "Authentication required",
          authRequired: true,
        });
        return;
      }
      if (!hasRequiredRole(principal.role, requiredRole)) {
        sendJson(res, 403, {
          error: `Insufficient permissions: requires ${requiredRole} role.`,
          requiredRole,
          actualRole: principal.role,
        });
        return;
      }
    }

    const viewer: KnowledgeViewerContext | undefined =
      auth.enabled && principal
        ? {
            actor: principal.email ?? principal.id,
            role: principal.role,
            isAdmin: principal.role === "admin",
          }
        : undefined;

    if (method === "GET" && url.pathname === "/api/setup/status") {
      sendJson(
        res,
        200,
        getCockpitSetupStatus({ cwd, configPath: options.configPath }),
      );
      return;
    }

    if (method === "POST" && url.pathname === "/api/setup/save") {
      const body = await readJsonBody(req);
      const companyName =
        typeof body.companyName === "string" ? body.companyName : "";
      const provider = typeof body.provider === "string" ? body.provider : "";
      const apiKey = typeof body.apiKey === "string" ? body.apiKey : undefined;
      const modelId =
        typeof body.modelId === "string" ? body.modelId : undefined;
      const baseUrl =
        typeof body.baseUrl === "string" ? body.baseUrl : undefined;
      const fastModelId =
        typeof body.fastModelId === "string" ? body.fastModelId : undefined;
      const deepModelId =
        typeof body.deepModelId === "string" ? body.deepModelId : undefined;
      const dailyBudgetUsd =
        typeof body.dailyBudgetUsd === "number"
          ? body.dailyBudgetUsd
          : typeof body.dailyBudgetUsd === "string" &&
              body.dailyBudgetUsd.trim() !== ""
            ? Number(body.dailyBudgetUsd)
            : undefined;
      try {
        const result = saveCockpitSetup({
          cwd,
          configPath: options.configPath,
          companyName,
          provider,
          apiKey,
          modelId,
          fastModelId,
          deepModelId,
          baseUrl,
          dailyBudgetUsd,
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/overview") {
      const kStore = new KnowledgeStore(kPath);
      const ledger = new ExecutionLedger(lPath);
      const artifacts = new ArtifactStore({
        dir: aDir,
        knowledgeDbPath: kPath,
      });
      try {
        const policy = loadEffectivePolicy({ cwd });
        const hooks = loadEffectiveHooks({ cwd });
        const todaySpend = ledger.spendForDay({});
        const recentEvents = ledger.query({ limit: 25 });
        const knowledgeCount = kStore.listRecords({
          limit: 5000,
          viewer,
        }).length;
        const artifactCount = artifacts.list({ limit: 5000 }).length;
        sendJson(res, 200, {
          todaySpend,
          knowledgeCount,
          artifactCount,
          policyRules: policy.deny.length + policy.requireApproval.length,
          hookCount:
            hooks.PreToolUse.length +
            hooks.PostToolUse.length +
            hooks.Stop.length,
          recentEvents,
          pendingApprovals: inbox.list("pending").length,
        });
      } finally {
        kStore.close();
        ledger.close();
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/chat") {
      const body = await readJsonBody(req);
      const message =
        typeof body.message === "string" ? body.message.trim() : "";
      const mode = typeof body.mode === "string" ? body.mode : "report-only";
      if (!message) {
        sendJson(res, 400, { error: "message is required" });
        return;
      }
      if (options.runChatTurn) {
        const reply = await options.runChatTurn({ message, mode });
        sendJson(res, 200, { reply, mode });
        return;
      }
      const kStore = new KnowledgeStore(kPath);
      try {
        const search = kStore.search(message, { limit: 5, viewer });
        if (!search.grounded || search.hits.length === 0) {
          sendJson(res, 200, {
            mode,
            grounded: false,
            reply:
              search.message ??
              "I don't have verified information on that yet. Try saving meeting notes in Chief of Staff or connecting your tools under Connectors.",
          });
          return;
        }
        const reply = [
          "Grounded answer from company knowledge:",
          "",
          ...search.hits.map(
            (h) =>
              `• [${h.record.type} · ${h.record.authority}] ${h.record.title}: ${h.record.compiledTruth} (source: ${h.record.source})`,
          ),
        ].join("\n");
        sendJson(res, 200, {
          mode,
          grounded: true,
          citations: search.hits.map((h) => h.citation),
          reply,
        });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/approvals") {
      const statusParam = url.searchParams.get("status");
      const status =
        statusParam === "pending" ||
        statusParam === "allowed" ||
        statusParam === "denied"
          ? (statusParam as ApprovalStatus)
          : undefined;
      sendJson(res, 200, { approvals: inbox.list(status) });
      return;
    }

    if (method === "POST" && url.pathname === "/api/approvals/decide") {
      const body = await readJsonBody(req);
      const id = typeof body.id === "string" ? body.id : "";
      const decision = body.decision === "allow" ? "allow" : "deny";
      const note = typeof body.note === "string" ? body.note : undefined;
      const updated = inbox.decide(id, decision, note);
      let resumedJob = null;
      if (updated && hasJobsDbAvailable()) {
        const { runner } = getJobsContext();
        resumedJob = await runner.resumeFromApproval({
          approvalId: updated.id,
          approved: decision === "allow",
          decidedBy: principal?.email ?? principal?.id ?? "cockpit-approver",
          ...(note ? { note } : {}),
          runImmediately: body.runImmediately !== false,
        });
      }
      sendJson(res, updated ? 200 : 404, {
        approval: updated,
        ...(resumedJob ? { job: resumedJob.job, jobDetails: resumedJob } : {}),
      });
      return;
    }

    if (method === "GET" && url.pathname === "/api/jobs") {
      const rawStatus = url.searchParams.get("status")?.trim();
      const status =
        rawStatus && (JOB_STATUSES as readonly string[]).includes(rawStatus)
          ? (rawStatus as JobStatus)
          : undefined;
      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
      const limit =
        parsedLimit !== undefined &&
        Number.isFinite(parsedLimit) &&
        parsedLimit > 0
          ? Math.min(500, parsedLimit)
          : 100;
      const { store } = getJobsContext();
      const listed = store.listJobs({
        ...(status ? { status } : {}),
        limit,
      });
      const jobs = listed.map((job) => {
        const details = store.getJobWithDetails(job.id);
        const steps = details?.steps ?? [];
        const events = details?.events ?? [];
        const completed = steps.filter((s) => s.status === "completed").length;
        const waitingApproval = steps.filter(
          (s) => s.status === "waiting_approval",
        ).length;
        const waitingSchedule = steps.filter(
          (s) => s.status === "waiting_schedule",
        ).length;
        const failed = steps.filter((s) => s.status === "failed").length;
        return {
          ...job,
          steps,
          events,
          stepsSummary: {
            total: steps.length,
            completed,
            waitingApproval,
            waitingSchedule,
            failed,
          },
        };
      });
      sendJson(res, 200, { jobs });
      return;
    }

    if (method === "POST" && url.pathname === "/api/jobs") {
      const body = await readJsonBody(req);
      const goal = typeof body.goal === "string" ? body.goal.trim() : "";
      const rawTitle = typeof body.title === "string" ? body.title.trim() : "";
      const title = rawTitle || (goal ? goal.slice(0, 80) : "");
      if (!title || !goal) {
        sendJson(res, 400, {
          ok: false,
          error: "goal (and optional title) is required",
        });
        return;
      }
      const rawBudget =
        typeof body.maxBudgetUsd === "number"
          ? body.maxBudgetUsd
          : typeof body.maxBudgetUsd === "string" &&
              body.maxBudgetUsd.trim() !== ""
            ? Number(body.maxBudgetUsd)
            : undefined;
      if (
        rawBudget !== undefined &&
        (!Number.isFinite(rawBudget) || rawBudget < 0)
      ) {
        sendJson(res, 400, {
          ok: false,
          error: "maxBudgetUsd must be a non-negative finite number",
        });
        return;
      }
      const ownerActor =
        typeof body.ownerActor === "string" && body.ownerActor.trim()
          ? body.ownerActor.trim()
          : (principal?.email ?? principal?.id ?? "cockpit-user");
      try {
        const { store, runner } = getJobsContext();
        let details = store.createJob({
          title,
          goal,
          ownerActor,
          ...(typeof body.profileId === "string" && body.profileId.trim()
            ? { profileId: body.profileId.trim() }
            : {}),
          ...(typeof body.channelId === "string" && body.channelId.trim()
            ? { channelId: body.channelId.trim() }
            : {}),
          ...(typeof body.threadTs === "string" && body.threadTs.trim()
            ? { threadTs: body.threadTs.trim() }
            : {}),
          ...(rawBudget !== undefined ? { maxBudgetUsd: rawBudget } : {}),
          ...(body.kpiTarget && typeof body.kpiTarget === "object"
            ? {
                kpiTarget: body.kpiTarget as {
                  metricKey: string;
                  targetValue?: number;
                  baselineValue?: number;
                },
              }
            : {}),
          ...(Array.isArray(body.steps)
            ? {
                steps: body.steps as Parameters<
                  JobStore["createJob"]
                >[0]["steps"],
              }
            : {}),
        });
        if (body.runNow === true || body.startImmediately === true) {
          const ran = await runner.runJobOnce(details.job.id);
          if (ran) {
            details = ran;
          }
        }
        sendJson(res, 201, {
          ok: true,
          job: details.job,
          steps: details.steps,
          events: details.events,
        });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/jobs/tick") {
      const body = await readJsonBody(req);
      const nowIso =
        typeof body.nowIso === "string" && body.nowIso.trim()
          ? body.nowIso.trim()
          : undefined;
      const { runner } = getJobsContext();
      const tick = await runner.tick(nowIso);
      sendJson(res, 200, { ok: true, ...tick });
      return;
    }

    if (method === "GET" && url.pathname === "/api/kpi/scorecard") {
      const orgName = resolveOrgName(url.searchParams.get("orgName"));
      const rawPeriod = url.searchParams.get("periodDays");
      const parsedPeriod = rawPeriod
        ? Number.parseInt(rawPeriod, 10)
        : undefined;
      const periodDays =
        parsedPeriod !== undefined &&
        Number.isFinite(parsedPeriod) &&
        parsedPeriod > 0
          ? parsedPeriod
          : undefined;
      const rawRate = url.searchParams.get("hourlyRateUsd");
      const parsedRate = rawRate ? Number(rawRate) : undefined;
      const hourlyRateUsd =
        parsedRate !== undefined &&
        Number.isFinite(parsedRate) &&
        parsedRate > 0
          ? parsedRate
          : undefined;

      const store = getKpiStore();
      const scorecard = store.computeScorecard({
        orgName,
        ledgerDb: lPath,
        ...(periodDays !== undefined ? { periodDays } : {}),
        ...(hourlyRateUsd !== undefined ? { hourlyRateUsd } : {}),
      });
      sendJson(res, 200, {
        scorecard,
        standardKpis: Object.values(STANDARD_SAAS_KPIS),
      });
      return;
    }

    if (method === "POST" && url.pathname === "/api/kpi/record") {
      const body = await readJsonBody(req);
      const store = getKpiStore();
      try {
        if (Array.isArray(body.metrics)) {
          const points = store.recordBaseline(
            body.metrics as readonly KpiPointInput[],
          );
          sendJson(res, 201, { ok: true, points });
          return;
        }
        const metricKey =
          typeof body.metricKey === "string" ? body.metricKey.trim() : "";
        const rawValue =
          typeof body.value === "number"
            ? body.value
            : typeof body.value === "string" && body.value.trim() !== ""
              ? Number(body.value)
              : NaN;
        if (!metricKey || !Number.isFinite(rawValue)) {
          sendJson(res, 400, {
            ok: false,
            error: "metricKey and a finite numeric value are required",
          });
          return;
        }
        const point = store.recordMetric({
          metricKey,
          value: rawValue,
          ...(typeof body.lever === "string" && body.lever.trim()
            ? { lever: body.lever.trim() as KpiPointInput["lever"] }
            : {}),
          ...(typeof body.label === "string" && body.label.trim()
            ? { label: body.label.trim() }
            : {}),
          ...(typeof body.unit === "string" && body.unit.trim()
            ? { unit: body.unit.trim() }
            : {}),
          ...(typeof body.direction === "string" && body.direction.trim()
            ? { direction: body.direction.trim() as KpiPointInput["direction"] }
            : {}),
          ...(typeof body.isBaseline === "boolean"
            ? { isBaseline: body.isBaseline }
            : {}),
          ...(typeof body.source === "string" && body.source.trim()
            ? { source: body.source.trim() }
            : {}),
          ...(typeof body.recordedAt === "string" && body.recordedAt.trim()
            ? { recordedAt: body.recordedAt.trim() }
            : {}),
          ...(typeof body.notes === "string" && body.notes.trim()
            ? { notes: body.notes.trim() }
            : {}),
        });
        sendJson(res, 201, { ok: true, point });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/kpi/report") {
      const orgName = resolveOrgName(url.searchParams.get("orgName"));
      const rawPeriod = url.searchParams.get("periodDays");
      const parsedPeriod = rawPeriod
        ? Number.parseInt(rawPeriod, 10)
        : undefined;
      const periodDays =
        parsedPeriod !== undefined &&
        Number.isFinite(parsedPeriod) &&
        parsedPeriod > 0
          ? parsedPeriod
          : undefined;
      const rawRate = url.searchParams.get("hourlyRateUsd");
      const parsedRate = rawRate ? Number(rawRate) : undefined;
      const hourlyRateUsd =
        parsedRate !== undefined &&
        Number.isFinite(parsedRate) &&
        parsedRate > 0
          ? parsedRate
          : undefined;

      let activeJobsSummary: ActiveJobSummaryItem[] | undefined;
      if (hasJobsDbAvailable()) {
        const { store } = getJobsContext();
        const jobs = store.listJobs({ limit: 50 });
        if (jobs.length > 0) {
          activeJobsSummary = jobs.map((j) => ({
            id: j.id,
            name: j.title,
            schedule: j.nextRunAt ?? "on-demand",
            status: j.status,
            lastRunAt: j.updatedAt,
            summary: `${j.goal} ($${j.spentUsd.toFixed(2)}/$${j.maxBudgetUsd.toFixed(2)})`,
          }));
        }
      }

      const report = generateTurnaroundReport({
        kpiStore: getKpiStore(),
        orgName,
        ledgerDb: lPath,
        ...(periodDays !== undefined ? { periodDays } : {}),
        ...(hourlyRateUsd !== undefined ? { hourlyRateUsd } : {}),
        ...(activeJobsSummary ? { activeJobsSummary } : {}),
      });

      if (url.searchParams.get("format") === "markdown") {
        res.writeHead(200, {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": 'attachment; filename="turnaround-report.md"',
        });
        res.end(report.markdown);
        return;
      }

      sendJson(res, 200, report);
      return;
    }

    if (
      method === "POST" &&
      url.pathname === "/api/chief-of-staff/morning-brief"
    ) {
      const result = generateMorningBrief({
        cwd,
        knowledgeDb: kPath,
        ledgerDb: lPath,
        artifactsDir: aDir,
      });
      sendJson(res, 200, result);
      return;
    }

    if (
      method === "POST" &&
      url.pathname === "/api/chief-of-staff/meeting-writeback"
    ) {
      const body = await readJsonBody(req);
      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim()
          : "Meeting Notes";
      const notes = typeof body.notes === "string" ? body.notes.trim() : "";
      if (!notes) {
        sendJson(res, 400, { error: "notes is required" });
        return;
      }
      const result = processMeetingWriteback({
        cwd,
        title,
        notes,
        knowledgeDb: kPath,
        artifactsDir: aDir,
      });
      if (body.enqueueFollowUps === true) {
        for (const item of result.draftFollowUps) {
          inbox.enqueue({
            title: `Follow-up from ${title}`,
            summary: item,
            toolName: "chief-of-staff:follow-up",
            actor: "chief-of-staff",
          });
        }
      }
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && url.pathname === "/api/chief-of-staff/deliver") {
      const body = await readJsonBody(req);
      const rawChannel = typeof body.channel === "string" ? body.channel : "";
      if (
        rawChannel !== "slack" &&
        rawChannel !== "teams" &&
        rawChannel !== "email"
      ) {
        sendJson(res, 400, {
          ok: false,
          error: 'channel must be one of "slack", "teams", or "email".',
        });
        return;
      }
      const webhookUrl =
        typeof body.webhookUrl === "string" ? body.webhookUrl.trim() : "";
      if (!webhookUrl || !/^https?:\/\//i.test(webhookUrl)) {
        sendJson(res, 400, {
          ok: false,
          error: "A valid http(s) webhookUrl is required.",
        });
        return;
      }
      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim()
          : "Executive Morning Brief";
      const markdown =
        typeof body.markdown === "string" ? body.markdown.trim() : "";
      if (!markdown) {
        sendJson(res, 400, { ok: false, error: "markdown is required." });
        return;
      }
      if (!options.deliverDigest) {
        sendJson(res, 501, {
          ok: false,
          error: "Digest delivery is not configured on this server.",
        });
        return;
      }
      try {
        const result = await options.deliverDigest({
          channel: rawChannel,
          webhookUrl,
          title,
          markdown,
        });
        sendJson(res, result.ok ? 200 : 502, result);
      } catch (err) {
        sendJson(res, 502, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/knowledge") {
      const slug = url.searchParams.get("slug")?.trim() ?? "";
      const q = url.searchParams.get("q")?.trim() ?? "";
      const kStore = new KnowledgeStore(kPath);
      try {
        if (slug) {
          const entity = kStore.getEntity(slug, viewer);
          sendJson(res, 200, {
            entity,
            records: entity ? [entity] : [],
          });
          return;
        }
        const records = q
          ? kStore.search(q, { limit: 25, viewer }).hits.map((h) => h.record)
          : kStore.listRecords({ limit: 100, viewer });
        sendJson(res, 200, { records });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/knowledge/graph") {
      const q =
        url.searchParams.get("q")?.trim() ||
        url.searchParams.get("id")?.trim() ||
        "";
      if (!q) {
        sendJson(res, 400, { error: "q is required" });
        return;
      }
      const rawDepth = url.searchParams.get("depth");
      const parsedDepth = rawDepth ? Number.parseInt(rawDepth, 10) : 2;
      const depth =
        Number.isFinite(parsedDepth) && parsedDepth >= 0 ? parsedDepth : 2;
      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
      const limit =
        parsedLimit !== undefined &&
        Number.isFinite(parsedLimit) &&
        parsedLimit > 0
          ? parsedLimit
          : undefined;
      const kStore = new KnowledgeStore(kPath);
      try {
        const graph = kStore.getEntityGraph(q, {
          depth,
          ...(limit !== undefined ? { limit } : {}),
          viewer,
        });
        sendJson(res, 200, {
          graph,
          root: graph.root,
          nodes: graph.nodes,
          edges: graph.edges,
        });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/automations/status") {
      const gitHooks = getGitHooksStatus({ cwd });
      const packs = checkPackFreshness({ cwd });
      const compoundProposals = generateAutoCompoundProposals({
        ledgerDb: lPath,
        sinceDays: 14,
        minOccurrences: 2,
        limit: 10,
      });
      sendJson(res, 200, {
        gitHooks,
        packs,
        compoundProposals,
      });
      return;
    }

    if (
      method === "POST" &&
      url.pathname === "/api/automations/compound-queue"
    ) {
      const body = await readJsonBody(req);
      const rawLimit = body.limit;
      const limit =
        typeof rawLimit === "number" &&
        Number.isFinite(rawLimit) &&
        rawLimit > 0
          ? Math.min(20, Math.floor(rawLimit))
          : 5;
      const rawSinceDays = body.sinceDays;
      const sinceDays =
        typeof rawSinceDays === "number" &&
        Number.isFinite(rawSinceDays) &&
        rawSinceDays > 0
          ? Math.floor(rawSinceDays)
          : 14;
      const rawMinOccurrences = body.minOccurrences;
      const minOccurrences =
        typeof rawMinOccurrences === "number" &&
        Number.isFinite(rawMinOccurrences) &&
        rawMinOccurrences > 0
          ? Math.floor(rawMinOccurrences)
          : 2;
      const proposalIds = Array.isArray(body.proposalIds)
        ? new Set(
            body.proposalIds.filter(
              (id): id is string => typeof id === "string",
            ),
          )
        : null;

      let proposals = generateAutoCompoundProposals({
        ledgerDb: lPath,
        sinceDays,
        minOccurrences,
        limit,
      });
      if (proposalIds && proposalIds.size > 0) {
        proposals = proposals.filter((p) => proposalIds.has(p.id));
      }

      const existingPending = inbox.list("pending");
      const actor = principal?.email ?? principal?.id ?? "auto-compound";
      const queued = [];
      let skipped = 0;
      for (const proposal of proposals) {
        const tag = `[${proposal.id}]`;
        const alreadyPending = existingPending.some(
          (item) =>
            item.toolName === "auto-compound" && item.summary.includes(tag),
        );
        if (alreadyPending) {
          skipped += 1;
          continue;
        }
        const item = inbox.enqueue({
          title: `${proposal.title} (${proposal.targetFile})`,
          summary: `${tag} ${proposal.rationale}\n\nTarget: ${proposal.targetFile} (risk: ${proposal.risk}, occurrences: ${proposal.occurrences})\n\n${proposal.suggestedMarkdown}`,
          toolName: "auto-compound",
          actor,
        });
        queued.push(item);
      }

      sendJson(res, 200, {
        ok: true,
        queued,
        skipped,
        totalProposals: proposals.length,
      });
      return;
    }

    if (method === "GET" && url.pathname === "/api/knowledge/entity") {
      const slug = url.searchParams.get("slug")?.trim() ?? "";
      if (!slug) {
        sendJson(res, 400, { error: "slug is required" });
        return;
      }
      const includeTimeline = url.searchParams.get("timeline") === "1";
      const kStore = new KnowledgeStore(kPath);
      try {
        if (includeTimeline) {
          const result = kStore.getEntityWithTimeline(slug, viewer);
          if (!result) {
            sendJson(res, 404, { error: "Entity not found" });
            return;
          }
          sendJson(res, 200, {
            entity: result.record,
            timeline: result.timeline,
          });
          return;
        }
        const entity = kStore.getEntity(slug, viewer);
        if (!entity) {
          sendJson(res, 404, { error: "Entity not found" });
          return;
        }
        sendJson(res, 200, { entity });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/knowledge/flag") {
      const body = await readJsonBody(req);
      const recordId = typeof body.recordId === "string" ? body.recordId : "";
      const reason =
        typeof body.reason === "string" ? body.reason : "Flagged in console";
      if (!recordId) {
        sendJson(res, 400, { error: "recordId is required" });
        return;
      }
      const kStore = new KnowledgeStore(kPath);
      try {
        if (viewer && !kStore.getRecord(recordId, viewer)) {
          sendJson(res, 404, { record: null, error: "Record not found" });
          return;
        }
        const actor = principal?.email ?? principal?.id ?? "console-user";
        const updated = kStore.flagWrong(recordId, actor, reason);
        sendJson(res, updated ? 200 : 404, { record: updated });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/knowledge/correct") {
      const body = await readJsonBody(req);
      const recordId = typeof body.recordId === "string" ? body.recordId : "";
      const correctedTruth =
        typeof body.correctedTruth === "string" ? body.correctedTruth : "";
      if (!recordId || !correctedTruth.trim()) {
        sendJson(res, 400, {
          error: "recordId and correctedTruth are required",
        });
        return;
      }
      const kStore = new KnowledgeStore(kPath);
      try {
        if (viewer && !kStore.getRecord(recordId, viewer)) {
          sendJson(res, 404, { record: null, error: "Record not found" });
          return;
        }
        const actor = principal?.email ?? principal?.id ?? "console-owner";
        const record = kStore.confirmCorrection({
          recordId,
          correctedTruth,
          actor,
          authority: "owner",
        });
        sendJson(res, 200, { record });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/knowledge/auto-ingest") {
      const body = await readJsonBody(req);
      const includeSync = body.includeSync === true;
      const kStore = new KnowledgeStore(kPath);
      try {
        const workspace = autoIngestWorkspaceContext({
          cwd,
          store: kStore,
        });
        let syncResults;
        if (includeSync) {
          const engine = new SyncEngine({
            store: kStore,
            statePath: syncStatePath,
            vaultPath,
            ...(options.syncFetchImpl
              ? { fetchImpl: options.syncFetchImpl }
              : {}),
          });
          syncResults = await engine.syncAllConnected({});
        }
        sendJson(res, 200, {
          ok: true,
          workspace,
          ...(syncResults ? { sync: syncResults } : {}),
        });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/workflows") {
      sendJson(res, 200, { workflows: loadWorkflows(localWorkflowsPath(cwd)) });
      return;
    }

    if (method === "POST" && url.pathname === "/api/workflows/draft") {
      const body = await readJsonBody(req);
      const description =
        typeof body.description === "string" ? body.description : "";
      const name = typeof body.name === "string" ? body.name : undefined;
      const requireApprovalForExternal =
        body.requireApprovalForExternal !== false;
      try {
        const draft = draftWorkflowFromDescription({
          description,
          ...(name ? { name } : {}),
          availableConnectors: checkConnectorStatuses(mcpPath),
          requireApprovalForExternal,
        });
        sendJson(res, 200, { ok: true, draft });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/workflows/save") {
      const body = await readJsonBody(req);
      const id = typeof body.id === "string" ? body.id : "";
      const definition = body.definition as WorkflowDefinition | undefined;
      if (!id || !definition || typeof definition !== "object") {
        sendJson(res, 400, {
          ok: false,
          error: "id and validated workflow definition are required",
        });
        return;
      }
      try {
        const saved = saveWorkflowDefinition({
          id,
          definition,
          workflowsDir: localWorkflowsPath(cwd),
          overwrite: body.overwrite !== false,
        });
        sendJson(res, 200, { ok: true, workflow: saved });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/workflows/run") {
      const body = await readJsonBody(req);
      const name = typeof body.name === "string" ? body.name : "";
      const found = findWorkflow(name, localWorkflowsPath(cwd));
      if (!found) {
        sendJson(res, 404, { error: `Workflow "${name}" not found` });
        return;
      }
      const result = await runWorkflow(found.definition, { cwd });
      sendJson(res, 200, result);
      return;
    }

    if (method === "GET" && url.pathname === "/api/connectors") {
      sendJson(res, 200, {
        connectors: checkConnectorStatuses(mcpPath),
        customServers: listCustomMcpServers(mcpPath),
      });
      return;
    }

    if (method === "POST" && url.pathname === "/api/connectors/configure") {
      const body = await readJsonBody(req);
      const id = typeof body.id === "string" ? body.id : "";
      const env =
        body.env && typeof body.env === "object" && !Array.isArray(body.env)
          ? (body.env as Record<string, string>)
          : {};
      try {
        const saved = saveConnectorToMcpConfig(id, env, mcpPath);
        sendJson(res, 200, { connector: saved, configured: true });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/connectors/custom") {
      const body = await readJsonBody(req);
      const name = typeof body.name === "string" ? body.name : "";
      const endpointUrl = typeof body.url === "string" ? body.url : "";
      const apiKey = typeof body.apiKey === "string" ? body.apiKey : undefined;
      const headerName =
        typeof body.headerName === "string" ? body.headerName : undefined;
      const headerPrefix =
        typeof body.headerPrefix === "string" ? body.headerPrefix : undefined;
      try {
        const server = saveCustomMcpServer(
          {
            name,
            url: endpointUrl,
            ...(apiKey ? { apiKey } : {}),
            ...(headerName ? { headerName } : {}),
            ...(headerPrefix !== undefined ? { headerPrefix } : {}),
          },
          mcpPath,
        );
        sendJson(res, 200, { ok: true, server });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/connectors/remove") {
      const body = await readJsonBody(req);
      const name = typeof body.name === "string" ? body.name : "";
      const removed = removeMcpServer(name, mcpPath);
      if (!removed) {
        sendJson(res, 404, {
          ok: false,
          error: `MCP server "${name}" was not found.`,
        });
        return;
      }
      sendJson(res, 200, { ok: true, removed: name });
      return;
    }

    if (method === "GET" && url.pathname === "/api/sync/status") {
      const providers = listOAuthProviderStatuses({ vaultPath });
      const state = loadSyncState(syncStatePath);
      const adapters = BUILT_IN_SYNC_ADAPTERS.map((adapter) => ({
        id: adapter.id,
        providerId: adapter.providerId,
        label: adapter.label,
        watermark: state.connectors[adapter.id] ?? null,
      }));
      sendJson(res, 200, {
        providers,
        adapters,
        state,
      });
      return;
    }

    if (method === "POST" && url.pathname === "/api/sync/oauth/start") {
      const body = await readJsonBody(req);
      const rawProviderId =
        typeof body.providerId === "string" ? body.providerId.trim() : "";
      const provider = getOAuthProvider(rawProviderId);
      if (!provider) {
        sendJson(res, 400, {
          ok: false,
          error: `Unknown OAuth provider "${rawProviderId}".`,
        });
        return;
      }
      const proto = isSecureRequest(req) ? "https" : "http";
      const hostHeader =
        req.headers.host ||
        `${options.host ?? "127.0.0.1"}:${options.port ?? 4173}`;
      const redirectUri =
        typeof body.redirectUri === "string" && body.redirectUri.trim()
          ? body.redirectUri.trim()
          : `${proto}://${hostHeader}/api/sync/oauth/callback`;
      const clientId =
        typeof body.clientId === "string" && body.clientId.trim()
          ? body.clientId.trim()
          : undefined;
      const scopes = Array.isArray(body.scopes)
        ? body.scopes.filter((s): s is string => typeof s === "string")
        : undefined;
      const authorizationUrl =
        typeof body.authorizationUrl === "string" &&
        body.authorizationUrl.trim()
          ? body.authorizationUrl.trim()
          : undefined;
      const tokenUrl =
        typeof body.tokenUrl === "string" && body.tokenUrl.trim()
          ? body.tokenUrl.trim()
          : undefined;
      try {
        const flow = startOAuthFlow({
          providerId: provider.id,
          redirectUri,
          ...(clientId ? { clientId } : {}),
          ...(scopes && scopes.length > 0 ? { scopes } : {}),
          ...(authorizationUrl ? { authorizationUrl } : {}),
          ...(tokenUrl ? { tokenUrl } : {}),
        });
        sendJson(res, 200, { ok: true, ...flow });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/sync/oauth/callback") {
      const wantsHtml =
        (req.headers.accept ?? "").includes("text/html") &&
        url.searchParams.get("format") !== "json";
      const oauthError = url.searchParams.get("error")?.trim();
      if (oauthError) {
        const desc =
          url.searchParams.get("error_description")?.trim() || oauthError;
        if (wantsHtml) {
          res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
          res.end(
            renderOAuthCallbackHtml({
              ok: false,
              title: "Authorization cancelled",
              message: desc,
            }),
          );
        } else {
          sendJson(res, 400, { ok: false, error: desc });
        }
        return;
      }

      const state = url.searchParams.get("state")?.trim() ?? "";
      const code = url.searchParams.get("code")?.trim() ?? "";
      if (!state || !code) {
        const msg = "Missing required OAuth callback parameters (state, code).";
        if (wantsHtml) {
          res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
          res.end(
            renderOAuthCallbackHtml({
              ok: false,
              title: "Invalid OAuth callback",
              message: msg,
            }),
          );
        } else {
          sendJson(res, 400, { ok: false, error: msg });
        }
        return;
      }

      try {
        const token = await completeOAuthCallback({
          state,
          code,
          vaultPath,
          ...(options.syncFetchImpl
            ? { fetchImpl: options.syncFetchImpl }
            : {}),
        });
        if (wantsHtml) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            renderOAuthCallbackHtml({
              ok: true,
              title: `Connected ${token.providerId}`,
              message:
                "OAuth credentials were saved locally to your Hooman vault. You can close this tab or return to Connectors to run a sync.",
            }),
          );
        } else {
          sendJson(res, 200, {
            ok: true,
            providerId: token.providerId,
            scopes: token.scopes,
            ...(token.accountLabel ? { accountLabel: token.accountLabel } : {}),
            ...(token.expiresAt ? { expiresAt: token.expiresAt } : {}),
            updatedAt: token.updatedAt,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (wantsHtml) {
          res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
          res.end(
            renderOAuthCallbackHtml({
              ok: false,
              title: "OAuth connection failed",
              message: msg,
            }),
          );
        } else {
          sendJson(res, 400, { ok: false, error: msg });
        }
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/sync/run") {
      const body = await readJsonBody(req);
      const adapterId =
        typeof body.adapterId === "string" && body.adapterId.trim()
          ? body.adapterId.trim()
          : undefined;
      const providerId =
        typeof body.providerId === "string" && body.providerId.trim()
          ? body.providerId.trim()
          : undefined;
      const adapterIds = Array.isArray(body.adapterIds)
        ? body.adapterIds.filter((id): id is string => typeof id === "string")
        : undefined;
      const limit =
        typeof body.limit === "number" &&
        Number.isFinite(body.limit) &&
        body.limit > 0
          ? Math.floor(body.limit)
          : undefined;
      const resetCursor = body.resetCursor === true;

      const kStore = new KnowledgeStore(kPath);
      try {
        const engine = new SyncEngine({
          store: kStore,
          statePath: syncStatePath,
          vaultPath,
          ...(options.syncFetchImpl
            ? { fetchImpl: options.syncFetchImpl }
            : {}),
        });
        let results;
        if (adapterId) {
          results = [
            await engine.syncConnector(adapterId, {
              ...(limit !== undefined ? { limit } : {}),
              resetCursor,
            }),
          ];
        } else {
          const targetAdapterIds = providerId
            ? engine
                .listAdapters()
                .filter((a) => a.providerId === providerId)
                .map((a) => a.id)
            : adapterIds;
          results = await engine.syncAllConnected({
            ...(targetAdapterIds && targetAdapterIds.length > 0
              ? { adapterIds: targetAdapterIds }
              : {}),
            ...(limit !== undefined ? { limit } : {}),
          });
        }
        sendJson(res, 200, {
          ok: results.every((r) => r.ok),
          results,
          syncedAt: new Date().toISOString(),
        });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/artifacts") {
      const artifacts = new ArtifactStore({
        dir: aDir,
        knowledgeDbPath: kPath,
      });
      sendJson(res, 200, { artifacts: artifacts.list({ limit: 100 }) });
      return;
    }

    if (method === "GET" && url.pathname === "/api/governance") {
      const policy = loadEffectivePolicy({ cwd });
      const hooks = loadEffectiveHooks({ cwd });
      const packs = listInstalledPacks(cwd);
      const profiles = loadDaemonProfiles(`${cwd}/.hooman/profiles`);
      sendJson(res, 200, { policy, hooks, packs, profiles });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  return {
    server,
    inbox,
    auth,
    start: () =>
      new Promise<{ host: string; port: number }>((resolve) => {
        const host = options.host ?? "127.0.0.1";
        server.listen(options.port ?? 4173, host, () => {
          const addr = server.address();
          const port =
            addr && typeof addr === "object"
              ? addr.port
              : (options.port ?? 4173);
          resolve({ host, port });
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          try {
            jobStoreInstance?.close();
          } catch {
            // ignore
          }
          jobStoreInstance = null;
          jobRunnerInstance = null;
          try {
            kpiStoreInstance?.close();
          } catch {
            // ignore
          }
          kpiStoreInstance = null;
          resolve();
        });
      }),
  };
}
