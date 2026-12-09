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
  saveConnectorToMcpConfig,
} from "../core/connectors/index.js";
import { ExecutionLedger } from "../core/governance/index.js";
import { loadEffectiveHooks } from "../core/hooks/index.js";
import { KnowledgeStore } from "../core/knowledge/index.js";
import { listInstalledPacks } from "../core/packs/index.js";
import { loadEffectivePolicy } from "../core/policy/index.js";
import {
  knowledgeDbPath,
  ledgerDbPath,
  localArtifactsPath,
  localWorkflowsPath,
  mcpJsonPath,
} from "../core/utils/paths.js";
import {
  findWorkflow,
  loadWorkflows,
  runWorkflow,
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
  artifactsDir?: string;
  mcpConfigPath?: string;
  configPath?: string;
  approvalInbox?: ApprovalInbox;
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
  const aDir = options.artifactsDir ?? localArtifactsPath(cwd);
  const mcpPath = options.mcpConfigPath ?? mcpJsonPath();
  const inbox = options.approvalInbox ?? new ApprovalInbox({ ledgerDb: lPath });
  const auth = createConsoleAuth({
    cwd,
    authToken: options.authToken,
    trustProxyHeaders: options.trustProxyHeaders,
    sessionSecret: options.sessionSecret,
  });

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
    const requiredRole = requiredRoleForRequest(method, url.pathname);
    if (requiredRole) {
      const principal = auth.authenticate(req);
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
        const knowledgeCount = kStore.listRecords({ limit: 5000 }).length;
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
        const search = kStore.search(message, { limit: 5 });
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
      sendJson(res, updated ? 200 : 404, { approval: updated });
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
      const q = url.searchParams.get("q")?.trim() ?? "";
      const kStore = new KnowledgeStore(kPath);
      try {
        const records = q
          ? kStore.search(q, { limit: 25 }).hits.map((h) => h.record)
          : kStore.listRecords({ limit: 100 });
        sendJson(res, 200, { records });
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
        const updated = kStore.flagWrong(recordId, "console-user", reason);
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
        const record = kStore.confirmCorrection({
          recordId,
          correctedTruth,
          actor: "console-owner",
          authority: "owner",
        });
        sendJson(res, 200, { record });
      } finally {
        kStore.close();
      }
      return;
    }

    if (method === "GET" && url.pathname === "/api/workflows") {
      sendJson(res, 200, { workflows: loadWorkflows(localWorkflowsPath(cwd)) });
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
      sendJson(res, 200, { connectors: checkConnectorStatuses(mcpPath) });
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
        server.close(() => resolve());
      }),
  };
}
