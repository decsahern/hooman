import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type {
  ApprovalInbox,
  ConsoleApprovalItem,
} from "../../console/approval-queue.js";
import {
  hasPermission,
  resolveActorRole,
  type OrgRole,
} from "../../core/governance/rbac.js";
import {
  JobRunner,
  JobStore,
  jobsDbPath,
  type JobStepExecutor,
  type JobWithDetails,
} from "../../core/jobs/index.js";
import type {
  KnowledgeCitation,
  KnowledgeViewerContext,
} from "../../core/knowledge/schema.js";
import { KnowledgeStore } from "../../core/knowledge/store.js";
import { knowledgeDbPath } from "../../core/utils/paths.js";
import {
  evaluateChannelPolicy,
  routeProfileForChannel,
  type ChannelGateResult,
} from "../profiles/router.js";
import type { DaemonProfile } from "../profiles/schema.js";

const SLACK_API_BASE = "https://slack.com/api";
const SLACK_REPLAY_WINDOW_SEC = 5 * 60;
const DEFAULT_USER_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const DEDUPE_TTL_MS = 5 * 60 * 1000;
const MAX_DEDUPE_ENTRIES = 1000;

const ROLE_RANK: Readonly<Record<OrgRole, number>> = {
  viewer: 0,
  operator: 1,
  approver: 2,
  admin: 3,
};

export type VerifySlackSignatureParams = {
  signingSecret: string;
  timestamp: string | number | undefined;
  rawBody: string | Buffer;
  signature: string | undefined;
  nowSec?: number;
};

/**
 * Verifies a Slack Events / Interactivity HTTP signature (`v0=<hex>`) using
 * HMAC-SHA256, timing-safe comparison, and a 5-minute replay window.
 */
export function verifySlackSignature(
  params: VerifySlackSignatureParams,
): boolean {
  const { signingSecret, timestamp, rawBody, signature } = params;
  if (!signingSecret || timestamp === undefined || !signature) {
    return false;
  }

  const tsStr = String(timestamp).trim();
  if (!/^\d+$/.test(tsStr)) {
    return false;
  }
  const tsSec = Number.parseInt(tsStr, 10);
  if (!Number.isSafeInteger(tsSec)) {
    return false;
  }

  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsSec) > SLACK_REPLAY_WINDOW_SEC) {
    return false;
  }

  const trimmedSig = signature.trim();
  const match = /^v0=([0-9a-f]{64})$/i.exec(trimmedSig);
  if (!match || !match[1]) {
    return false;
  }
  const providedHex = match[1].toLowerCase();

  const bodyText =
    typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const baseString = `v0:${tsStr}:${bodyText}`;
  const expectedHex = createHmac("sha256", signingSecret)
    .update(baseString)
    .digest("hex");

  const actualBuf = Buffer.from(providedHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export type SlackUserIdentity = {
  userId: string;
  email?: string;
  displayName?: string;
};

type CachedSlackUser = {
  identity: SlackUserIdentity;
  expiresAt: number;
};

const slackUserCache = new Map<string, CachedSlackUser>();

function cacheKeyForUser(botToken: string, userId: string): string {
  const tokenHash = createHash("sha256")
    .update(botToken)
    .digest("hex")
    .slice(0, 16);
  return `${tokenHash}:${userId}`;
}

export function clearSlackUserCache(): void {
  slackUserCache.clear();
}

type SlackUsersInfoResponse = {
  ok?: boolean;
  user?: {
    id?: string;
    name?: string;
    real_name?: string;
    profile?: {
      email?: string;
      display_name?: string;
      real_name?: string;
    };
  };
};

/**
 * Resolves a Slack user ID (`U...`) into a lowercase email and display name
 * via `users.info` with an in-memory TTL cache. Never throws on API errors;
 * returns `{ userId }` as a safe fallback.
 */
export async function resolveSlackUserEmail(
  userId: string,
  botToken: string,
  fetchImpl: typeof fetch = fetch,
  options?: { ttlMs?: number; nowMs?: number },
): Promise<SlackUserIdentity> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) {
    return { userId: "" };
  }
  if (!botToken.trim()) {
    return { userId: cleanUserId };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_USER_CACHE_TTL_MS;
  const key = cacheKeyForUser(botToken, cleanUserId);
  const cached = slackUserCache.get(key);
  if (cached && cached.expiresAt > nowMs) {
    return cached.identity;
  }

  try {
    const url = `${SLACK_API_BASE}/users.info?user=${encodeURIComponent(cleanUserId)}`;
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        authorization: `Bearer ${botToken}`,
      },
    });
    if (!response.ok) {
      return { userId: cleanUserId };
    }
    const payload = (await response.json()) as SlackUsersInfoResponse;
    if (!payload.ok || !payload.user) {
      return { userId: cleanUserId };
    }

    const email =
      payload.user.profile?.email?.trim().toLowerCase() || undefined;
    const displayName =
      payload.user.profile?.display_name?.trim() ||
      payload.user.profile?.real_name?.trim() ||
      payload.user.real_name?.trim() ||
      payload.user.name?.trim() ||
      undefined;

    const identity: SlackUserIdentity = {
      userId: cleanUserId,
      ...(email ? { email } : {}),
      ...(displayName ? { displayName } : {}),
    };
    slackUserCache.set(key, {
      identity,
      expiresAt: nowMs + Math.max(0, ttlMs),
    });
    return identity;
  } catch {
    return { userId: cleanUserId };
  }
}

export type ResolvedSlackCaller = {
  identity: SlackUserIdentity;
  actor: string;
  role: OrgRole;
  viewer: KnowledgeViewerContext;
};

/**
 * Resolves a Slack user's email/display name, RBAC `OrgRole` from `.hooman/org/people.json`,
 * and ACL `KnowledgeViewerContext`.
 */
export async function resolveSlackViewerContext(params: {
  userId: string;
  botToken: string;
  cwd?: string;
  peoplePath?: string;
  fetchImpl?: typeof fetch;
}): Promise<ResolvedSlackCaller> {
  const identity = await resolveSlackUserEmail(
    params.userId,
    params.botToken,
    params.fetchImpl,
  );
  const actor = identity.email || identity.userId || "anonymous";

  let role = resolveActorRole({
    actor,
    cwd: params.cwd,
    peoplePath: params.peoplePath,
  });

  // Support people.json entries keyed by Slack user ID in addition to email.
  if (
    identity.email &&
    identity.userId &&
    identity.email.toLowerCase() !== identity.userId.toLowerCase() &&
    role === "viewer"
  ) {
    const bySlackIdRole = resolveActorRole({
      actor: identity.userId,
      cwd: params.cwd,
      peoplePath: params.peoplePath,
    });
    if (ROLE_RANK[bySlackIdRole] > ROLE_RANK[role]) {
      role = bySlackIdRole;
    }
  }

  const viewer: KnowledgeViewerContext = {
    actor,
    role,
    isAdmin: role === "admin",
  };

  return {
    identity,
    actor,
    role,
    viewer,
  };
}

export type SlackPlainTextObject = {
  type: "plain_text";
  text: string;
  emoji?: boolean;
};

export type SlackMrkdwnTextObject = {
  type: "mrkdwn";
  text: string;
};

export type SlackButtonElement = {
  type: "button";
  text: SlackPlainTextObject;
  action_id: string;
  value?: string;
  style?: "primary" | "danger";
};

export type SlackBlock =
  | {
      type: "header";
      text: SlackPlainTextObject;
    }
  | {
      type: "section";
      text: SlackMrkdwnTextObject;
    }
  | {
      type: "context";
      elements: Array<SlackMrkdwnTextObject | SlackPlainTextObject>;
    }
  | {
      type: "actions";
      elements: SlackButtonElement[];
    }
  | {
      type: "divider";
    };

function truncateText(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Builds crisp Slack Block Kit blocks for an approval request with
 * 1-click Approve / Deny action buttons (`hooman_approve:<id>` / `hooman_deny:<id>`).
 */
export function buildApprovalBlocks(
  approval: ConsoleApprovalItem,
): SlackBlock[] {
  const statusLabel =
    approval.status === "pending"
      ? "Pending approval"
      : approval.status === "allowed"
        ? "Approved"
        : "Denied";

  const blocks: SlackBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: truncateText(approval.title, 150),
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: truncateText(approval.summary, 2900),
      },
    },
  ];

  const metaParts: string[] = [`*Status:* ${statusLabel}`];
  if (approval.toolName) {
    metaParts.push(`*Tool:* \`${approval.toolName}\``);
  }
  if (approval.actor) {
    metaParts.push(`*Requested by:* ${approval.actor}`);
  }
  if (approval.note) {
    metaParts.push(`*Note:* ${approval.note}`);
  }
  metaParts.push(`*ID:* \`${approval.id}\``);

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: truncateText(metaParts.join("  ·  "), 2900),
      },
    ],
  });

  if (approval.status === "pending") {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          style: "primary",
          text: { type: "plain_text", text: "Approve" },
          action_id: `hooman_approve:${approval.id}`,
          value: approval.id,
        },
        {
          type: "button",
          style: "danger",
          text: { type: "plain_text", text: "Deny" },
          action_id: `hooman_deny:${approval.id}`,
          value: approval.id,
        },
      ],
    });
  }

  return blocks;
}

/**
 * Builds crisp Slack Block Kit blocks for a grounded knowledge/agent reply,
 * including inline source citations and 1-click `Flag wrong` buttons.
 */
export function buildGroundedReplyBlocks(
  answer: string,
  citations: readonly KnowledgeCitation[] = [],
): SlackBlock[] {
  const body =
    answer.trim() ||
    "I don't have verified information on that in the knowledge store.";
  const blocks: SlackBlock[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: truncateText(body, 2900),
      },
    },
  ];

  if (citations.length > 0) {
    const sourceLines = citations.map(
      (citation, index) =>
        `[${index + 1}] *${citation.title}* (${citation.authority} · \`${citation.source}\`)`,
    );

    blocks.push({ type: "divider" });
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: truncateText(`*Sources:* ${sourceLines.join("  |  ")}`, 2900),
        },
      ],
    });

    const flagButtons: SlackButtonElement[] = citations
      .slice(0, 3)
      .map((citation, index) => ({
        type: "button",
        text: {
          type: "plain_text",
          text:
            citations.length === 1
              ? "Flag wrong"
              : truncateText(`Flag wrong (#${index + 1})`, 75),
        },
        action_id: `hooman_flag_wrong:${citation.id}`,
        value: citation.id,
      }));

    blocks.push({
      type: "actions",
      elements: flagButtons,
    });
  }

  return blocks;
}

export type SlackRiverTurnInput = {
  profile: DaemonProfile;
  prompt: string;
  channelId: string;
  threadTs?: string;
  isDm: boolean;
  actor: string;
  role: OrgRole;
  viewer: KnowledgeViewerContext;
};

export type CreateSlackRiverServerOptions = {
  host?: string;
  port?: number;
  signingSecret: string;
  botToken: string;
  cwd?: string;
  peoplePath?: string;
  profiles: readonly DaemonProfile[];
  defaultProfileId?: string;
  knowledgeDb?: string;
  jobsDb?: string;
  jobStore?: JobStore;
  jobRunner?: JobRunner;
  jobStepExecutors?: {
    executeAgentStep?: JobStepExecutor;
    executeShellStep?: JobStepExecutor;
    evaluateKpiStep?: JobStepExecutor;
  };
  approvalInbox?: ApprovalInbox;
  fetchImpl?: typeof fetch;
  runTurn?: (input: SlackRiverTurnInput) => Promise<string>;
};

export type SlackRiverServer = {
  server: Server;
  start: () => Promise<{ host: string; port: number }>;
  close: () => Promise<void>;
};

type SlackEventPayload = {
  type?: string;
  challenge?: string;
  event_id?: string;
  event?: {
    type?: string;
    subtype?: string;
    bot_id?: string;
    user?: string;
    text?: string;
    channel?: string;
    channel_type?: string;
    ts?: string;
    thread_ts?: string;
  };
};

type SlackInteractionPayload = {
  type?: string;
  user?: {
    id?: string;
    username?: string;
    name?: string;
  };
  channel?: {
    id?: string;
  };
  response_url?: string;
  actions?: Array<{
    action_id?: string;
    value?: string;
  }>;
};

function stripSlackMentions(text: string): string {
  return text
    .replace(/<@[A-Z0-9_-]+(?:\|[^>]*)?>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function selectProfileForSlackEvent(
  profiles: readonly DaemonProfile[],
  context: { channelId: string; isDm: boolean; defaultProfileId?: string },
): DaemonProfile | null {
  if (profiles.length === 0) {
    return null;
  }
  const channel = context.channelId.trim();
  const byChannel = profiles.find((profile) =>
    profile.channelPolicy?.allowedChannels.includes(channel),
  );
  if (byChannel) {
    return byChannel;
  }
  if (context.defaultProfileId) {
    const byDefault = profiles.find(
      (profile) => profile.id === context.defaultProfileId,
    );
    if (byDefault) {
      return byDefault;
    }
  }
  if (context.isDm) {
    const dmProfile = profiles.find(
      (profile) => profile.channelPolicy?.allowDm === true,
    );
    if (dmProfile) {
      return dmProfile;
    }
  }
  return routeProfileForChannel(profiles, channel);
}

function checkSlackChannelPolicy(
  profile: DaemonProfile,
  context: { channelId: string; isDm: boolean },
): ChannelGateResult {
  const policy = profile.channelPolicy;
  if (!policy) {
    return evaluateChannelPolicy(undefined, context);
  }
  // DM channels in Slack carry dynamic per-user `D...` IDs that are not listed
  // in public channel allowlists. When a profile explicitly opts into DMs
  // (`allowDm: true`), allow DMs while keeping public channels governed by
  // `allowedChannels` / `failClosed`.
  if (context.isDm && policy.allowDm) {
    return evaluateChannelPolicy(
      { ...policy, failClosed: false, allowedChannels: [] },
      context,
    );
  }
  return evaluateChannelPolicy(policy, context);
}

function readRawBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_REQUEST_BODY_BYTES) {
        settled = true;
        reject(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    });
  });
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
): void {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(body));
}

function headerAsString(
  header: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(header)) {
    return header[0];
  }
  return header;
}

async function postSlackMessage(params: {
  botToken: string;
  fetchImpl: typeof fetch;
  channelId: string;
  threadTs?: string;
  text: string;
  blocks?: readonly SlackBlock[];
}): Promise<void> {
  const body: Record<string, unknown> = {
    channel: params.channelId,
    text: params.text,
  };
  if (params.threadTs) {
    body.thread_ts = params.threadTs;
  }
  if (params.blocks && params.blocks.length > 0) {
    body.blocks = params.blocks;
  }

  await params.fetchImpl(`${SLACK_API_BASE}/chat.postMessage`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${params.botToken}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
}

async function postSlackResponseUrl(params: {
  responseUrl: string | undefined;
  fetchImpl: typeof fetch;
  payload: Record<string, unknown>;
}): Promise<void> {
  const url = params.responseUrl?.trim();
  if (!url) {
    return;
  }
  try {
    await params.fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(params.payload),
    });
  } catch {
    // Non-fatal; Slack already receives the direct HTTP interaction response.
  }
}

function formatKnowledgeFallback(
  prompt: string,
  viewer: KnowledgeViewerContext,
  dbPath: string,
): { answer: string; citations: KnowledgeCitation[] } {
  const store = new KnowledgeStore(dbPath);
  try {
    const result = store.search(prompt, { viewer, limit: 5 });
    if (!result.grounded || result.hits.length === 0) {
      return {
        answer:
          result.message ??
          "I don't have verified information on that in the knowledge store.",
        citations: [],
      };
    }

    const citations = result.hits.map((hit) => hit.citation);
    const lines = result.hits.map(
      (hit, index) =>
        `*[${index + 1}] ${hit.record.title}*\n${hit.record.compiledTruth}`,
    );
    return {
      answer: lines.join("\n\n"),
      citations,
    };
  } finally {
    store.close();
  }
}

function formatJobDetailsForSlack(details: JobWithDetails): string {
  const { job, steps } = details;
  const completedCount = steps.filter((s) => s.status === "completed").length;
  const lines = [
    `*Job:* ${job.title} (\`${job.id}\`)`,
    `*Status:* \`${job.status}\` · *Budget:* $${job.spentUsd.toFixed(2)} / $${job.maxBudgetUsd.toFixed(2)} · *Steps:* ${completedCount}/${steps.length}`,
    `*Goal:* ${job.goal}`,
  ];
  if (steps.length > 0) {
    lines.push(
      "",
      ...steps.map(
        (s) =>
          `${s.seq}. *${s.title}* (\`${s.kind}\`) — \`${s.status}\`${s.approvalId ? ` [approval \`${s.approvalId}\`]` : ""}`,
      ),
    );
  }
  if (job.lastError) {
    lines.push("", `*Last error:* ${job.lastError}`);
  }
  return lines.join("\n");
}

/**
 * Creates a local HTTP server implementing a Slack Events API & Interactivity
 * bridge ("River" surface) with request signature verification, caller identity
 * & RBAC resolution, profile channel policy enforcement, ACL-filtered grounded
 * knowledge fallback, 1-click approval buttons, and 1-click `Flag wrong`.
 */
export function createSlackRiverServer(
  options: CreateSlackRiverServerOptions,
): SlackRiverServer {
  const fetchImpl = options.fetchImpl ?? fetch;
  const seenEvents = new Map<string, number>();
  let ownedJobStore: JobStore | null = null;
  let resolvedJobRunner: JobRunner | null = options.jobRunner ?? null;

  function resolveJobsDbPath(): string {
    return options.jobsDb ?? jobsDbPath(options.cwd);
  }

  function getJobsContext(): { store: JobStore; runner: JobRunner } {
    const store =
      options.jobStore ?? (ownedJobStore ??= new JobStore(resolveJobsDbPath()));
    if (!resolvedJobRunner) {
      resolvedJobRunner = new JobRunner({
        store,
        ...(options.approvalInbox
          ? { approvalInbox: options.approvalInbox }
          : {}),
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
    return { store, runner: resolvedJobRunner };
  }

  function hasJobsContextAvailable(): boolean {
    if (options.jobStore || options.jobRunner || ownedJobStore) {
      return true;
    }
    const dbPath = resolveJobsDbPath();
    return dbPath === ":memory:" || existsSync(dbPath);
  }

  function isDuplicateEvent(eventId: string | undefined): boolean {
    const id = eventId?.trim();
    if (!id) {
      return false;
    }
    const now = Date.now();
    const prev = seenEvents.get(id);
    if (prev !== undefined && prev > now) {
      return true;
    }
    if (seenEvents.size >= MAX_DEDUPE_ENTRIES) {
      for (const [key, expiresAt] of seenEvents) {
        if (expiresAt <= now) {
          seenEvents.delete(key);
        }
      }
    }
    seenEvents.set(id, now + DEDUPE_TTL_MS);
    return false;
  }

  function resolveKnowledgeDbPath(): string {
    return options.knowledgeDb ?? knowledgeDbPath("project", options.cwd);
  }

  async function handleEvents(
    rawBody: string,
    res: ServerResponse,
  ): Promise<void> {
    let payload: SlackEventPayload;
    try {
      payload = JSON.parse(rawBody) as SlackEventPayload;
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid JSON payload" });
      return;
    }

    if (
      payload.type === "url_verification" &&
      typeof payload.challenge === "string"
    ) {
      sendJson(res, 200, { challenge: payload.challenge });
      return;
    }

    if (payload.type !== "event_callback" || !payload.event) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    if (isDuplicateEvent(payload.event_id)) {
      sendJson(res, 200, { ok: true, duplicate: true });
      return;
    }

    const event = payload.event;
    if (
      event.bot_id ||
      event.subtype === "bot_message" ||
      event.subtype === "message_changed" ||
      event.subtype === "message_deleted"
    ) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    const isAppMention = event.type === "app_mention";
    const isDmMessage = event.type === "message" && event.channel_type === "im";
    if (!isAppMention && !isDmMessage) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    const channelId = event.channel?.trim() ?? "";
    if (!channelId) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    const isDm = isDmMessage || event.channel_type === "im";
    const threadTs = event.thread_ts || event.ts;
    const prompt = stripSlackMentions(event.text ?? "");
    const userId = event.user?.trim() ?? "";

    const profile = selectProfileForSlackEvent(options.profiles, {
      channelId,
      isDm,
      defaultProfileId: options.defaultProfileId,
    });
    if (!profile) {
      sendJson(res, 200, {
        ok: true,
        blocked: true,
        reason: "No daemon profile configured",
      });
      return;
    }

    const gate = checkSlackChannelPolicy(profile, { channelId, isDm });
    if (!gate.allowed) {
      const notice = gate.redirectMessage ?? gate.reason;
      await postSlackMessage({
        botToken: options.botToken,
        fetchImpl,
        channelId,
        threadTs,
        text: notice,
      });
      sendJson(res, 200, {
        ok: true,
        blocked: true,
        profileId: profile.id,
        reason: gate.reason,
      });
      return;
    }

    const caller = await resolveSlackViewerContext({
      userId,
      botToken: options.botToken,
      cwd: options.cwd,
      peoplePath: options.peoplePath,
      fetchImpl,
    });

    const jobCmdMatch = /^job(?:\s+(.*))?$/i.exec(prompt);
    if (jobCmdMatch) {
      const rest = (jobCmdMatch[1] ?? "").trim();
      const [subRaw = "list", ...argParts] = rest.split(/\s+/).filter(Boolean);
      const sub = subRaw.toLowerCase();
      const argText = argParts.join(" ").trim();
      const { store, runner } = getJobsContext();

      if (sub === "list") {
        const jobs = store.listJobs({ limit: 15 });
        const text =
          jobs.length === 0
            ? "No autonomous jobs found. Start one with `@river job start <goal>`."
            : [
                `*Autonomous jobs (${jobs.length}):*`,
                ...jobs.map(
                  (j) =>
                    `• \`${j.id}\` · *${j.title}* — \`${j.status}\` ($${j.spentUsd.toFixed(2)}/$${j.maxBudgetUsd.toFixed(2)})`,
                ),
              ].join("\n");
        await postSlackMessage({
          botToken: options.botToken,
          fetchImpl,
          channelId,
          threadTs,
          text,
          blocks: buildGroundedReplyBlocks(text),
        });
        sendJson(res, 200, {
          ok: true,
          profileId: profile.id,
          actor: caller.actor,
          role: caller.role,
          jobCommand: "list",
          jobs,
        });
        return;
      }

      if (sub === "status") {
        if (!argText) {
          const text = "Usage: `@river job status <id>`";
          await postSlackMessage({
            botToken: options.botToken,
            fetchImpl,
            channelId,
            threadTs,
            text,
          });
          sendJson(res, 200, {
            ok: true,
            profileId: profile.id,
            actor: caller.actor,
            role: caller.role,
            jobCommand: "status",
            found: false,
          });
          return;
        }
        const matched =
          store.getJob(argText) ??
          store.listJobs({ limit: 100 }).find((j) => j.id.startsWith(argText));
        const details = matched ? store.getJobWithDetails(matched.id) : null;
        const text = details
          ? formatJobDetailsForSlack(details)
          : `Job \`${argText}\` not found.`;
        await postSlackMessage({
          botToken: options.botToken,
          fetchImpl,
          channelId,
          threadTs,
          text,
          blocks: buildGroundedReplyBlocks(text),
        });
        sendJson(res, 200, {
          ok: true,
          profileId: profile.id,
          actor: caller.actor,
          role: caller.role,
          jobCommand: "status",
          found: Boolean(details),
          ...(details ? { job: details.job, steps: details.steps } : {}),
        });
        return;
      }

      if (sub === "start") {
        if (!hasPermission(caller.role, "run_workflow")) {
          const deniedText = `Permission denied: "${caller.actor}" (role "${caller.role}") cannot start autonomous jobs.`;
          await postSlackMessage({
            botToken: options.botToken,
            fetchImpl,
            channelId,
            threadTs,
            text: deniedText,
          });
          sendJson(res, 200, {
            ok: true,
            blocked: true,
            profileId: profile.id,
            actor: caller.actor,
            role: caller.role,
            jobCommand: "start",
            reason: deniedText,
          });
          return;
        }

        if (!argText) {
          const text = "Usage: `@river job start <goal>`";
          await postSlackMessage({
            botToken: options.botToken,
            fetchImpl,
            channelId,
            threadTs,
            text,
          });
          sendJson(res, 200, {
            ok: true,
            profileId: profile.id,
            actor: caller.actor,
            role: caller.role,
            jobCommand: "start",
            error: "goal is required",
          });
          return;
        }

        const created = store.createJob({
          title: argText.slice(0, 80),
          goal: argText,
          profileId: profile.id,
          ownerActor: caller.actor,
          channelId,
          ...(threadTs ? { threadTs } : {}),
        });
        const advanced = (await runner.runJobOnce(created.job.id)) ?? created;
        const waitingStep = advanced.steps.find(
          (s) => s.status === "waiting_approval" && s.approvalId,
        );
        const pendingApproval =
          waitingStep?.approvalId && options.approvalInbox
            ? options.approvalInbox
                .list("pending")
                .find((item) => item.id === waitingStep.approvalId)
            : undefined;
        const text = formatJobDetailsForSlack(advanced);
        const blocks: SlackBlock[] = pendingApproval
          ? [
              ...buildGroundedReplyBlocks(text),
              { type: "divider" },
              ...buildApprovalBlocks(pendingApproval),
            ]
          : buildGroundedReplyBlocks(text);
        await postSlackMessage({
          botToken: options.botToken,
          fetchImpl,
          channelId,
          threadTs,
          text,
          blocks,
        });
        sendJson(res, 200, {
          ok: true,
          profileId: profile.id,
          actor: caller.actor,
          role: caller.role,
          jobCommand: "start",
          job: advanced.job,
          steps: advanced.steps,
          ...(waitingStep?.approvalId
            ? { approvalId: waitingStep.approvalId }
            : {}),
        });
        return;
      }

      const usage =
        "Unknown job command. Use `@river job list`, `@river job status <id>`, or `@river job start <goal>`.";
      await postSlackMessage({
        botToken: options.botToken,
        fetchImpl,
        channelId,
        threadTs,
        text: usage,
      });
      sendJson(res, 200, {
        ok: true,
        profileId: profile.id,
        actor: caller.actor,
        role: caller.role,
        jobCommand: sub,
      });
      return;
    }

    let answer: string;
    let citations: KnowledgeCitation[] = [];

    if (options.runTurn) {
      answer = await options.runTurn({
        profile,
        prompt,
        channelId,
        ...(threadTs ? { threadTs } : {}),
        isDm,
        actor: caller.actor,
        role: caller.role,
        viewer: caller.viewer,
      });
    } else {
      const fallback = formatKnowledgeFallback(
        prompt,
        caller.viewer,
        resolveKnowledgeDbPath(),
      );
      answer = fallback.answer;
      citations = fallback.citations;
    }

    const blocks = buildGroundedReplyBlocks(answer, citations);
    await postSlackMessage({
      botToken: options.botToken,
      fetchImpl,
      channelId,
      threadTs,
      text: answer,
      blocks,
    });

    sendJson(res, 200, {
      ok: true,
      profileId: profile.id,
      actor: caller.actor,
      role: caller.role,
      citationCount: citations.length,
    });
  }

  async function handleInteractions(
    rawBody: string,
    res: ServerResponse,
  ): Promise<void> {
    const params = new URLSearchParams(rawBody);
    const rawPayload = params.get("payload");
    if (!rawPayload) {
      sendJson(res, 400, { ok: false, error: "Missing interaction payload" });
      return;
    }

    let payload: SlackInteractionPayload;
    try {
      payload = JSON.parse(rawPayload) as SlackInteractionPayload;
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid interaction JSON" });
      return;
    }

    const action = payload.actions?.[0];
    const actionId = action?.action_id?.trim() ?? "";
    if (!actionId) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    const userId = payload.user?.id?.trim() ?? "";
    const caller = await resolveSlackViewerContext({
      userId,
      botToken: options.botToken,
      cwd: options.cwd,
      peoplePath: options.peoplePath,
      fetchImpl,
    });

    if (
      actionId.startsWith("hooman_approve:") ||
      actionId.startsWith("hooman_deny:")
    ) {
      const isApprove = actionId.startsWith("hooman_approve:");
      const prefix = isApprove ? "hooman_approve:" : "hooman_deny:";
      const approvalId =
        actionId.slice(prefix.length).trim() || action?.value?.trim() || "";

      if (!hasPermission(caller.role, "approve_tool")) {
        const message = `Permission denied: "${caller.actor}" (role "${caller.role}") cannot approve or deny actions.`;
        await postSlackResponseUrl({
          responseUrl: payload.response_url,
          fetchImpl,
          payload: {
            response_type: "ephemeral",
            replace_original: false,
            text: message,
          },
        });
        sendJson(res, 403, {
          ok: false,
          response_type: "ephemeral",
          error: message,
          actor: caller.actor,
          role: caller.role,
        });
        return;
      }

      if (!options.approvalInbox) {
        sendJson(res, 503, {
          ok: false,
          error: "Approval inbox is not configured",
        });
        return;
      }

      if (!approvalId) {
        sendJson(res, 400, { ok: false, error: "Missing approval ID" });
        return;
      }

      const decision = isApprove ? "allow" : "deny";
      const note = `${isApprove ? "Approved" : "Denied"} via Slack by ${caller.actor}`;
      const updated = options.approvalInbox.decide(approvalId, decision, note);
      if (!updated) {
        sendJson(res, 404, {
          ok: false,
          error: `Approval item "${approvalId}" not found`,
        });
        return;
      }

      let resumedJob: JobWithDetails | null = null;
      if (hasJobsContextAvailable()) {
        const { runner } = getJobsContext();
        resumedJob = await runner.resumeFromApproval({
          approvalId: updated.id,
          approved: isApprove,
          decidedBy: caller.actor,
          note,
          runImmediately: true,
        });
      }

      const jobSuffix = resumedJob
        ? ` Job "${resumedJob.job.title}" -> ${resumedJob.job.status}.`
        : "";
      const confirmationText = `${isApprove ? "Approved" : "Denied"} "${updated.title}" (${caller.actor}).${jobSuffix}`;
      await postSlackResponseUrl({
        responseUrl: payload.response_url,
        fetchImpl,
        payload: {
          replace_original: true,
          text: confirmationText,
          blocks: buildApprovalBlocks(updated),
        },
      });

      sendJson(res, 200, {
        ok: true,
        decision,
        approval: updated,
        ...(resumedJob ? { job: resumedJob.job, jobDetails: resumedJob } : {}),
        text: confirmationText,
      });
      return;
    }

    if (actionId.startsWith("hooman_flag_wrong:")) {
      const recordId =
        actionId.slice("hooman_flag_wrong:".length).trim() ||
        action?.value?.trim() ||
        "";
      if (!recordId) {
        sendJson(res, 400, { ok: false, error: "Missing knowledge record ID" });
        return;
      }

      const store = new KnowledgeStore(resolveKnowledgeDbPath());
      try {
        // Ensure caller is permitted to see the record before flagging it.
        const visible = store.getRecord(recordId, caller.viewer);
        if (!visible) {
          sendJson(res, 404, {
            ok: false,
            error: `Knowledge record "${recordId}" not found`,
          });
          return;
        }
        const flagged = store.flagWrong(
          visible.id,
          caller.actor,
          `Flagged wrong via Slack by ${caller.actor}`,
        );
        if (!flagged) {
          sendJson(res, 404, {
            ok: false,
            error: `Knowledge record "${recordId}" not found`,
          });
          return;
        }

        const confirmationText = `Flagged "${flagged.title}" as potentially outdated for owner review.`;
        await postSlackResponseUrl({
          responseUrl: payload.response_url,
          fetchImpl,
          payload: {
            response_type: "ephemeral",
            replace_original: false,
            text: confirmationText,
          },
        });

        sendJson(res, 200, {
          ok: true,
          flagged: true,
          recordId: flagged.id,
          status: flagged.status,
          text: confirmationText,
        });
      } finally {
        store.close();
      }
      return;
    }

    sendJson(res, 200, { ok: true, ignored: true });
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";

    if (urlPath === "/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, service: "slack-river-bridge" });
      return;
    }

    if (urlPath !== "/slack/events" && urlPath !== "/slack/interactions") {
      sendJson(res, 404, { ok: false, error: "Not found" });
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    void (async () => {
      let rawBody: string;
      try {
        rawBody = await readRawBody(req);
      } catch (err) {
        if (err instanceof Error && err.message === "PAYLOAD_TOO_LARGE") {
          sendJson(res, 413, { ok: false, error: "Payload too large" });
          return;
        }
        sendJson(res, 400, { ok: false, error: "Failed to read request body" });
        return;
      }

      const timestamp = headerAsString(
        req.headers["x-slack-request-timestamp"],
      );
      const signature = headerAsString(req.headers["x-slack-signature"]);
      if (
        !verifySlackSignature({
          signingSecret: options.signingSecret,
          timestamp,
          rawBody,
          signature,
        })
      ) {
        sendJson(res, 401, { ok: false, error: "Invalid Slack signature" });
        return;
      }

      try {
        if (urlPath === "/slack/events") {
          await handleEvents(rawBody, res);
        } else {
          await handleInteractions(rawBody, res);
        }
      } catch {
        if (!res.headersSent) {
          sendJson(res, 500, {
            ok: false,
            error: "Internal Slack bridge error",
          });
        }
      }
    })();
  });

  return {
    server,
    start: () =>
      new Promise<{ host: string; port: number }>((resolve) => {
        const host = options.host ?? "127.0.0.1";
        server.listen(options.port ?? 0, host, () => {
          const addr = server.address();
          const port =
            addr && typeof addr === "object" ? addr.port : (options.port ?? 0);
          resolve({ host, port });
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          try {
            ownedJobStore?.close();
          } catch {
            // ignore
          }
          ownedJobStore = null;
          resolve();
        });
      }),
  };
}
