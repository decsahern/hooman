import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  hasPermission,
  resolveActorRole,
  type OrgRole,
} from "../../core/governance/rbac.js";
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
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const MAX_DEDUPE_ENTRIES = 2000;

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

export type SlackApprovalCardInput = {
  id: string;
  title: string;
  summary?: string;
  prompt?: string;
  status?: "pending" | "approved" | "rejected" | "allowed" | "denied";
  toolName?: string;
  actor?: string;
  decidedBy?: string;
  note?: string;
  decisionNote?: string;
  runId?: string;
  stepId?: string;
  createdAt?: string;
  decidedAt?: string;
};

function truncateText(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Builds Slack Block Kit blocks for an approval request with interactive
 * `[Approve]` / `[Reject]` action buttons (`hooman_approve:<id>` / `hooman_reject:<id>`).
 */
export function buildApprovalBlocks(
  approval: SlackApprovalCardInput,
): SlackBlock[] {
  const status = approval.status ?? "pending";
  const statusLabel =
    status === "pending"
      ? "Pending approval"
      : status === "approved" || status === "allowed"
        ? "Approved"
        : "Rejected";

  const bodyText =
    approval.summary?.trim() ||
    approval.prompt?.trim() ||
    approval.title.trim();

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
        text: truncateText(bodyText, 2900),
      },
    },
  ];

  const metaParts: string[] = [`*Status:* ${statusLabel}`];
  if (approval.toolName) {
    metaParts.push(`*Tool:* \`${approval.toolName}\``);
  }
  if (approval.runId) {
    metaParts.push(`*Run:* \`${approval.runId}\``);
  }
  if (approval.actor) {
    metaParts.push(`*Requested by:* ${approval.actor}`);
  }
  if (approval.decidedBy) {
    metaParts.push(`*Decided by:* ${approval.decidedBy}`);
  }
  const note = approval.note ?? approval.decisionNote;
  if (note) {
    metaParts.push(`*Note:* ${note}`);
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

  if (status === "pending") {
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
          text: { type: "plain_text", text: "Reject" },
          action_id: `hooman_reject:${approval.id}`,
          value: approval.id,
        },
      ],
    });
  }

  return blocks;
}

/**
 * Builds Slack Block Kit blocks for a grounded knowledge/agent reply,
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
  eventTs?: string;
  eventId?: string;
  isDm: boolean;
  actor: string;
  role: OrgRole;
  viewer: KnowledgeViewerContext;
};

export type SlackRiverTurnOutput =
  | string
  | {
      text: string;
      citations?: readonly KnowledgeCitation[];
      blocks?: readonly SlackBlock[];
      /** When true, indicates the handler already posted directly to Slack. */
      posted?: boolean;
    }
  | void;

export type SlackRiverTurnHandler = (
  input: SlackRiverTurnInput,
) => Promise<SlackRiverTurnOutput> | SlackRiverTurnOutput;

export type SlackApprovalDecisionInput = {
  approvalId: string;
  decision: "approved" | "rejected";
  approved: boolean;
  decidedBy: string;
  actor: string;
  role: OrgRole;
  note: string;
  channelId?: string;
  responseUrl?: string;
};

export type SlackApprovalDecisionOutput =
  | boolean
  | string
  | null
  | undefined
  | {
      ok?: boolean;
      found?: boolean;
      title?: string;
      summary?: string;
      text?: string;
      error?: string;
      status?: "approved" | "rejected";
      blocks?: readonly SlackBlock[];
    };

export type SlackApprovalDecisionHandler = (
  input: SlackApprovalDecisionInput,
) => Promise<SlackApprovalDecisionOutput> | SlackApprovalDecisionOutput;

export type CreateSlackRiverServerOptions = {
  host?: string;
  port?: number;
  signingSecret: string;
  botToken: string;
  cwd?: string;
  peoplePath?: string;
  profiles: readonly DaemonProfile[] | (() => readonly DaemonProfile[]);
  defaultProfileId?: string;
  knowledgeDb?: string;
  fetchImpl?: typeof fetch;
  /** Primary async mention/DM turn dispatcher. */
  onMention?: SlackRiverTurnHandler;
  /** Alias for `onMention` (enqueues turn onto daemon `KeyedTurnQueue`). */
  enqueueTurn?: SlackRiverTurnHandler;
  /** Backward-compatible alias for `onMention`. */
  runTurn?: SlackRiverTurnHandler;
  /** Interactive `[Approve]` / `[Reject]` callback dispatcher. */
  onApprovalDecision?: SlackApprovalDecisionHandler;
  /** Optional diagnostic hook for background dispatch errors. */
  onError?: (error: unknown) => void;
};

export type SlackRiverServer = {
  server: Server;
  start: () => Promise<{ host: string; port: number }>;
  /** Resolves once all currently queued background turn/interaction tasks settle. */
  waitForIdle: () => Promise<void>;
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
  trigger_id?: string;
  user?: {
    id?: string;
    username?: string;
    name?: string;
  };
  channel?: {
    id?: string;
  };
  message?: {
    ts?: string;
  };
  response_url?: string;
  actions?: Array<{
    action_id?: string;
    action_ts?: string;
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
  return routeProfileForChannel(profiles, context.channelId, {
    isDm: context.isDm,
    defaultProfileId: context.defaultProfileId,
  });
}

function checkSlackChannelPolicy(
  profile: DaemonProfile,
  context: { channelId: string; isDm: boolean },
): ChannelGateResult {
  return evaluateChannelPolicy(profile.channelPolicy, context);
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

function parseSlackRetryNum(header: string | string[] | undefined): number {
  const raw = headerAsString(header)?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return 0;
  }
  const num = Number.parseInt(raw, 10);
  return Number.isSafeInteger(num) && num > 0 ? num : 0;
}

function sha256Short(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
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
}): Promise<boolean> {
  const url = params.responseUrl?.trim();
  if (!url) {
    return false;
  }
  try {
    await params.fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(params.payload),
    });
    return true;
  } catch {
    return false;
  }
}

function formatKnowledgeFallback(
  prompt: string,
  viewer: KnowledgeViewerContext,
  dbPath: string,
): { answer: string; citations: KnowledgeCitation[] } {
  if (dbPath !== ":memory:" && !existsSync(dbPath)) {
    return {
      answer:
        "I don't have verified information on that in the knowledge store.",
      citations: [],
    };
  }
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

function parseApprovalAction(
  actionId: string,
  actionValue: string | undefined,
): { decision: "approved" | "rejected"; approvalId: string } | null {
  if (actionId.startsWith("hooman_approve:")) {
    return {
      decision: "approved",
      approvalId:
        actionId.slice("hooman_approve:".length).trim() ||
        actionValue?.trim() ||
        "",
    };
  }
  if (actionId.startsWith("hooman_reject:")) {
    return {
      decision: "rejected",
      approvalId:
        actionId.slice("hooman_reject:".length).trim() ||
        actionValue?.trim() ||
        "",
    };
  }
  if (actionId.startsWith("hooman_deny:")) {
    return {
      decision: "rejected",
      approvalId:
        actionId.slice("hooman_deny:".length).trim() ||
        actionValue?.trim() ||
        "",
    };
  }
  if (actionId === "hooman_approve") {
    return { decision: "approved", approvalId: actionValue?.trim() ?? "" };
  }
  if (actionId === "hooman_reject" || actionId === "hooman_deny") {
    return { decision: "rejected", approvalId: actionValue?.trim() ?? "" };
  }
  return null;
}

/**
 * Creates a local HTTP server implementing Hooman's `@river` Slack Events API &
 * Interactivity bridge:
 * - Timing-safe `v0=` HMAC-SHA256 verification + 5-minute replay protection
 * - `<100ms` immediate `HTTP 200 OK` acknowledgment right after signature & payload validation
 * - Retry deduplication (`event_id`, `channel:ts`, body hash, and `X-Slack-Retry-Num`)
 * - Background async turn & approval execution posting replies via `chat.postMessage` / `response_url`
 */
export function createSlackRiverServer(
  options: CreateSlackRiverServerOptions,
): SlackRiverServer {
  const fetchImpl = options.fetchImpl ?? fetch;
  const seenKeys = new Map<string, number>();
  const inFlight = new Set<Promise<void>>();

  function currentProfiles(): readonly DaemonProfile[] {
    return typeof options.profiles === "function"
      ? options.profiles()
      : options.profiles;
  }

  function resolveKnowledgeDbPath(): string {
    return options.knowledgeDb ?? knowledgeDbPath("project", options.cwd);
  }

  function scheduleBackground(fn: () => Promise<void>): void {
    const task = Promise.resolve()
      .then(fn)
      .catch((error) => {
        options.onError?.(error);
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  }

  async function waitForIdle(): Promise<void> {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
  }

  function checkAndRecordDedupeKeys(keys: readonly string[]): boolean {
    const validKeys = keys.map((k) => k.trim()).filter(Boolean);
    if (validKeys.length === 0) {
      return false;
    }
    const now = Date.now();
    for (const key of validKeys) {
      const expiresAt = seenKeys.get(key);
      if (expiresAt !== undefined && expiresAt > now) {
        return true;
      }
    }

    if (seenKeys.size >= MAX_DEDUPE_ENTRIES) {
      for (const [key, expiresAt] of seenKeys) {
        if (expiresAt <= now) {
          seenKeys.delete(key);
        }
      }
    }

    const expiry = now + DEDUPE_TTL_MS;
    for (const key of validKeys) {
      seenKeys.set(key, expiry);
    }
    return false;
  }

  async function postFeedbackOrFallback(params: {
    responseUrl: string | undefined;
    channelId: string | undefined;
    payload: Record<string, unknown>;
    fallbackText: string;
  }): Promise<void> {
    const sentViaUrl = await postSlackResponseUrl({
      responseUrl: params.responseUrl,
      fetchImpl,
      payload: params.payload,
    });
    if (!sentViaUrl && params.channelId?.trim()) {
      await postSlackMessage({
        botToken: options.botToken,
        fetchImpl,
        channelId: params.channelId.trim(),
        text: params.fallbackText,
      }).catch(() => undefined);
    }
  }

  function handleEvents(
    rawBody: string,
    retryNum: number,
    res: ServerResponse,
  ): void {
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

    const channelId = event.channel?.trim() ?? "";
    const isAppMention = event.type === "app_mention";
    const isDmMessage =
      event.type === "message" &&
      (event.channel_type === "im" || channelId.startsWith("D"));
    if (!isAppMention && !isDmMessage) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    if (!channelId) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    const dedupeCandidates: string[] = [`ev-body:${sha256Short(rawBody)}`];
    if (payload.event_id?.trim()) {
      dedupeCandidates.unshift(`ev-id:${payload.event_id.trim()}`);
    }
    if (event.ts?.trim()) {
      dedupeCandidates.push(
        `ev-msg:${channelId}:${event.ts.trim()}:${event.type ?? ""}`,
      );
    }

    if (checkAndRecordDedupeKeys(dedupeCandidates)) {
      sendJson(res, 200, {
        ok: true,
        duplicate: true,
        ...(retryNum > 0 ? { retryNum } : {}),
      });
      return;
    }

    const isDm =
      isDmMessage || event.channel_type === "im" || channelId.startsWith("D");
    const threadTs = event.thread_ts || event.ts;
    const prompt = stripSlackMentions(event.text ?? "");
    const userId = event.user?.trim() ?? "";

    const profiles = currentProfiles();
    const profile = selectProfileForSlackEvent(profiles, {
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
      sendJson(res, 200, {
        ok: true,
        blocked: true,
        profileId: profile.id,
        reason: gate.reason,
      });
      scheduleBackground(async () => {
        await postSlackMessage({
          botToken: options.botToken,
          fetchImpl,
          channelId,
          ...(threadTs ? { threadTs } : {}),
          text: notice,
        });
      });
      return;
    }

    // CRITICAL: Acknowledge immediately in <100ms before user lookup or LLM turn execution.
    sendJson(res, 200, {
      ok: true,
      accepted: true,
      profileId: profile.id,
    });

    const turnHandler =
      options.onMention ?? options.enqueueTurn ?? options.runTurn;

    scheduleBackground(async () => {
      const caller = await resolveSlackViewerContext({
        userId,
        botToken: options.botToken,
        cwd: options.cwd,
        peoplePath: options.peoplePath,
        fetchImpl,
      });

      if (turnHandler) {
        try {
          const outcome = await turnHandler({
            profile,
            prompt,
            channelId,
            ...(threadTs ? { threadTs } : {}),
            ...(event.ts ? { eventTs: event.ts } : {}),
            ...(payload.event_id ? { eventId: payload.event_id } : {}),
            isDm,
            actor: caller.actor,
            role: caller.role,
            viewer: caller.viewer,
          });

          if (typeof outcome === "string") {
            const text = outcome.trim();
            if (text) {
              await postSlackMessage({
                botToken: options.botToken,
                fetchImpl,
                channelId,
                ...(threadTs ? { threadTs } : {}),
                text,
                blocks: buildGroundedReplyBlocks(text),
              });
            }
            return;
          }

          if (outcome && typeof outcome === "object" && !outcome.posted) {
            const text = outcome.text.trim();
            if (text) {
              const blocks =
                outcome.blocks ??
                buildGroundedReplyBlocks(text, outcome.citations ?? []);
              await postSlackMessage({
                botToken: options.botToken,
                fetchImpl,
                channelId,
                ...(threadTs ? { threadTs } : {}),
                text,
                blocks,
              });
            }
          }
        } catch (error) {
          options.onError?.(error);
          const message =
            error instanceof Error ? error.message : String(error);
          await postSlackMessage({
            botToken: options.botToken,
            fetchImpl,
            channelId,
            ...(threadTs ? { threadTs } : {}),
            text: `Request failed: ${message}`,
          }).catch(() => undefined);
        }
        return;
      }

      const fallback = formatKnowledgeFallback(
        prompt,
        caller.viewer,
        resolveKnowledgeDbPath(),
      );
      await postSlackMessage({
        botToken: options.botToken,
        fetchImpl,
        channelId,
        ...(threadTs ? { threadTs } : {}),
        text: fallback.answer,
        blocks: buildGroundedReplyBlocks(fallback.answer, fallback.citations),
      });
    });
  }

  function handleInteractions(
    rawBody: string,
    contentType: string | undefined,
    retryNum: number,
    res: ServerResponse,
  ): void {
    let rawPayload: string | null = null;
    if (contentType?.toLowerCase().includes("application/json")) {
      rawPayload = rawBody;
    } else {
      const params = new URLSearchParams(rawBody);
      rawPayload = params.get("payload");
    }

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

    const dedupeCandidates: string[] = [];
    if (payload.trigger_id?.trim()) {
      dedupeCandidates.push(`ix-trig:${payload.trigger_id.trim()}`);
    }
    if (action?.action_ts?.trim()) {
      dedupeCandidates.push(
        `ix-act:${actionId}:${action.action_ts.trim()}:${payload.user?.id ?? ""}`,
      );
    }
    if (retryNum > 0 || dedupeCandidates.length === 0) {
      dedupeCandidates.push(`ix-body:${sha256Short(rawBody)}`);
    }

    if (checkAndRecordDedupeKeys(dedupeCandidates)) {
      sendJson(res, 200, {
        ok: true,
        duplicate: true,
        ...(retryNum > 0 ? { retryNum } : {}),
      });
      return;
    }

    // CRITICAL: Acknowledge interaction in <100ms and dispatch decision via response_url asynchronously.
    sendJson(res, 200, { ok: true, accepted: true });

    const userId = payload.user?.id?.trim() ?? "";
    const channelId = payload.channel?.id?.trim();
    const responseUrl = payload.response_url?.trim();

    scheduleBackground(async () => {
      const caller = await resolveSlackViewerContext({
        userId,
        botToken: options.botToken,
        cwd: options.cwd,
        peoplePath: options.peoplePath,
        fetchImpl,
      });

      const approvalAction = parseApprovalAction(actionId, action?.value);
      if (approvalAction) {
        const { decision, approvalId } = approvalAction;
        const isApprove = decision === "approved";

        if (!approvalId) {
          const errText = "Missing approval ID in Slack interaction.";
          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: errText,
            payload: {
              response_type: "ephemeral",
              replace_original: false,
              text: errText,
            },
          });
          return;
        }

        if (!hasPermission(caller.role, "approve_tool")) {
          const deniedText = `Permission denied: "${caller.actor}" (role "${caller.role}") cannot approve or reject actions.`;
          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: deniedText,
            payload: {
              response_type: "ephemeral",
              replace_original: false,
              text: deniedText,
            },
          });
          return;
        }

        if (!options.onApprovalDecision) {
          const unconfiguredText =
            "Approval handler is not configured on this daemon (`onApprovalDecision` missing). Please decide this approval via `hooman approvals` or the control plane.";
          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: unconfiguredText,
            payload: {
              response_type: "ephemeral",
              replace_original: false,
              text: unconfiguredText,
            },
          });
          return;
        }

        const note = `${isApprove ? "Approved" : "Rejected"} via Slack by ${caller.actor}`;
        try {
          const outcome = await options.onApprovalDecision({
            approvalId,
            decision,
            approved: isApprove,
            decidedBy: caller.actor,
            actor: caller.actor,
            role: caller.role,
            note,
            ...(channelId ? { channelId } : {}),
            ...(responseUrl ? { responseUrl } : {}),
          });

          if (
            outcome === false ||
            outcome === null ||
            (typeof outcome === "object" &&
              (outcome.ok === false || outcome.found === false))
          ) {
            const errorText =
              (typeof outcome === "object" && outcome?.error) ||
              `Approval item "${approvalId}" was not found or was already decided.`;
            await postFeedbackOrFallback({
              responseUrl,
              channelId,
              fallbackText: errorText,
              payload: {
                response_type: "ephemeral",
                replace_original: false,
                text: errorText,
              },
            });
            return;
          }

          const title =
            (typeof outcome === "object" && outcome?.title) ||
            `Approval ${approvalId}`;
          const summary =
            (typeof outcome === "object" && outcome?.summary) ||
            `${isApprove ? "Approved" : "Rejected"} by ${caller.actor}.`;
          const confirmationText =
            typeof outcome === "string"
              ? outcome
              : (typeof outcome === "object" && outcome?.text) ||
                `${isApprove ? "Approved" : "Rejected"} "${title}" (${caller.actor}).`;
          const blocks =
            (typeof outcome === "object" && outcome?.blocks) ||
            buildApprovalBlocks({
              id: approvalId,
              title,
              summary,
              status: decision,
              decidedBy: caller.actor,
              decisionNote: note,
            });

          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: confirmationText,
            payload: {
              replace_original: true,
              text: confirmationText,
              blocks,
            },
          });
        } catch (error) {
          options.onError?.(error);
          const errMsg = `Approval decision failed: ${error instanceof Error ? error.message : String(error)}`;
          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: errMsg,
            payload: {
              response_type: "ephemeral",
              replace_original: false,
              text: errMsg,
            },
          });
        }
        return;
      }

      if (actionId.startsWith("hooman_flag_wrong:")) {
        const recordId =
          actionId.slice("hooman_flag_wrong:".length).trim() ||
          action?.value?.trim() ||
          "";
        if (!recordId) {
          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: "Missing knowledge record ID.",
            payload: {
              response_type: "ephemeral",
              replace_original: false,
              text: "Missing knowledge record ID.",
            },
          });
          return;
        }

        const dbPath = resolveKnowledgeDbPath();
        if (dbPath !== ":memory:" && !existsSync(dbPath)) {
          const missingText = `Knowledge record "${recordId}" not found.`;
          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: missingText,
            payload: {
              response_type: "ephemeral",
              replace_original: false,
              text: missingText,
            },
          });
          return;
        }

        const store = new KnowledgeStore(dbPath);
        try {
          const flagged = store.flagWrong(
            recordId,
            caller.actor,
            `Flagged wrong via Slack by ${caller.actor}`,
            { viewer: caller.viewer },
          );
          const feedbackText = flagged
            ? `Flagged "${flagged.title}" as potentially outdated for owner review.`
            : `Knowledge record "${recordId}" not found.`;
          await postFeedbackOrFallback({
            responseUrl,
            channelId,
            fallbackText: feedbackText,
            payload: {
              response_type: "ephemeral",
              replace_original: false,
              text: feedbackText,
            },
          });
        } finally {
          store.close();
        }
      }
    });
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

      const retryNum = parseSlackRetryNum(req.headers["x-slack-retry-num"]);
      try {
        if (urlPath === "/slack/events") {
          handleEvents(rawBody, retryNum, res);
        } else {
          handleInteractions(
            rawBody,
            headerAsString(req.headers["content-type"]),
            retryNum,
            res,
          );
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
      new Promise<{ host: string; port: number }>((resolve, reject) => {
        const host = options.host ?? "127.0.0.1";
        const onListenError = (err: Error) => {
          server.off("error", onListenError);
          reject(err);
        };
        server.once("error", onListenError);
        server.listen(options.port ?? 0, host, () => {
          server.off("error", onListenError);
          const addr = server.address();
          const port =
            addr && typeof addr === "object" ? addr.port : (options.port ?? 0);
          resolve({ host, port });
        });
      }),
    waitForIdle,
    close: async () => {
      if (server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
      await waitForIdle();
    },
  };
}
