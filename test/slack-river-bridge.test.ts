import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalInbox } from "../src/console/approval-queue.js";
import { KnowledgeStore } from "../src/core/knowledge/store.js";
import {
  buildApprovalBlocks,
  buildGroundedReplyBlocks,
  clearSlackUserCache,
  createSlackRiverServer,
  resolveSlackUserEmail,
  verifySlackSignature,
  type SlackRiverTurnInput,
} from "../src/daemon/channels/index.js";
import type { DaemonProfile } from "../src/daemon/profiles/schema.js";

const SIGNING_SECRET = "test-slack-signing-secret-xyz";
const BOT_TOKEN = "xoxb-test-token-123456";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function signSlackRequest(
  rawBody: string,
  secret: string = SIGNING_SECRET,
  timestampSec: number = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const ts = String(timestampSec);
  const sig = `v0=${createHmac("sha256", secret)
    .update(`v0:${ts}:${rawBody}`)
    .digest("hex")}`;
  return {
    "x-slack-request-timestamp": ts,
    "x-slack-signature": sig,
  };
}

function writePeopleDirectory(dir: string): void {
  mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
  writeFileSync(
    join(dir, ".hooman", "org", "people.json"),
    JSON.stringify(
      {
        members: [
          {
            id: "admin@acme.com",
            name: "Admin User",
            role: "admin",
            channelIds: ["U_ADMIN"],
            scopes: ["admin"],
            canApprove: true,
          },
          {
            id: "lead@acme.com",
            name: "Team Lead",
            role: "approver",
            channelIds: ["U_LEAD"],
            scopes: ["approver"],
            canApprove: true,
          },
          {
            id: "ops@acme.com",
            name: "Ops Specialist",
            role: "operator",
            channelIds: ["U_OPS"],
            scopes: ["operator"],
            canApprove: false,
          },
          {
            id: "alice@acme.com",
            name: "Alice Sales",
            role: "viewer",
            channelIds: ["U_ALICE"],
            scopes: [],
            canApprove: false,
          },
          {
            id: "bob@acme.com",
            name: "Bob Support",
            role: "viewer",
            channelIds: ["U_BOB"],
            scopes: [],
            canApprove: false,
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
}

type CapturedPostMessage = {
  channel: string;
  thread_ts?: string;
  text: string;
  blocks?: unknown[];
};

type CapturedResponseUrlPost = {
  url: string;
  body: Record<string, unknown>;
};

function createMockSlackFetch(
  users: Record<string, { email?: string; displayName?: string }>,
): {
  fetchImpl: typeof fetch;
  postedMessages: CapturedPostMessage[];
  responseUrlPosts: CapturedResponseUrlPost[];
  userInfoCalls: string[];
} {
  const postedMessages: CapturedPostMessage[] = [];
  const responseUrlPosts: CapturedResponseUrlPost[] = [];
  const userInfoCalls: string[] = [];

  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.startsWith("https://slack.com/api/users.info")) {
      const parsed = new URL(url);
      const userId = parsed.searchParams.get("user") ?? "";
      userInfoCalls.push(userId);
      const profile = users[userId];
      if (!profile) {
        return new Response(
          JSON.stringify({ ok: false, error: "user_not_found" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          user: {
            id: userId,
            name: profile.displayName ?? userId,
            profile: {
              email: profile.email,
              display_name: profile.displayName,
            },
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }

    if (url === "https://slack.com/api/chat.postMessage") {
      const parsedBody = JSON.parse(
        String(init?.body ?? "{}"),
      ) as CapturedPostMessage;
      postedMessages.push(parsedBody);
      return new Response(JSON.stringify({ ok: true, ts: "1700000000.0001" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.startsWith("https://hooks.slack.com/")) {
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      responseUrlPosts.push({ url, body: parsedBody });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(
      JSON.stringify({ ok: false, error: "unexpected_url" }),
      {
        status: 404,
        headers: { "content-type": "application/json" },
      },
    );
  }) as typeof fetch;

  return { fetchImpl, postedMessages, responseUrlPosts, userInfoCalls };
}

afterEach(() => {
  clearSlackUserCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Slack River Bridge", () => {
  it("verifies HMAC-SHA256 signatures and enforces the 5-minute replay window", () => {
    const rawBody = JSON.stringify({
      type: "url_verification",
      challenge: "abc",
    });
    const nowSec = 1_700_000_000;
    const validSig = `v0=${createHmac("sha256", SIGNING_SECRET)
      .update(`v0:${nowSec}:${rawBody}`)
      .digest("hex")}`;

    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(nowSec),
        rawBody,
        signature: validSig,
        nowSec,
      }),
    ).toBe(true);

    // Within 5-minute window (299s drift)
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(nowSec),
        rawBody,
        signature: validSig,
        nowSec: nowSec + 299,
      }),
    ).toBe(true);

    // Replay attack (> 5 minutes old)
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(nowSec),
        rawBody,
        signature: validSig,
        nowSec: nowSec + 301,
      }),
    ).toBe(false);

    // Future timestamp (> 5 minutes ahead)
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(nowSec + 301),
        rawBody,
        signature: `v0=${createHmac("sha256", SIGNING_SECRET)
          .update(`v0:${nowSec + 301}:${rawBody}`)
          .digest("hex")}`,
        nowSec,
      }),
    ).toBe(false);

    // Tampered body
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(nowSec),
        rawBody: `${rawBody} `,
        signature: validSig,
        nowSec,
      }),
    ).toBe(false);

    // Wrong secret
    expect(
      verifySlackSignature({
        signingSecret: "wrong-secret",
        timestamp: String(nowSec),
        rawBody,
        signature: validSig,
        nowSec,
      }),
    ).toBe(false);

    // Invalid prefix / malformed timestamp
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: "not-a-timestamp",
        rawBody,
        signature: validSig,
        nowSec,
      }),
    ).toBe(false);
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(nowSec),
        rawBody,
        signature: validSig.replace("v0=", "v1="),
        nowSec,
      }),
    ).toBe(false);
  });

  it("resolves Slack user email + display name with TTL caching", async () => {
    const mock = createMockSlackFetch({
      U_ALICE: { email: "Alice@Acme.COM", displayName: "Alice" },
    });

    const first = await resolveSlackUserEmail(
      "U_ALICE",
      BOT_TOKEN,
      mock.fetchImpl,
      { ttlMs: 10_000, nowMs: 1_000 },
    );
    expect(first).toEqual({
      userId: "U_ALICE",
      email: "alice@acme.com",
      displayName: "Alice",
    });
    expect(mock.userInfoCalls).toHaveLength(1);

    // Cached hit within TTL
    const second = await resolveSlackUserEmail(
      "U_ALICE",
      BOT_TOKEN,
      mock.fetchImpl,
      { ttlMs: 10_000, nowMs: 5_000 },
    );
    expect(second.email).toBe("alice@acme.com");
    expect(mock.userInfoCalls).toHaveLength(1);

    // Cache expired -> fetches again
    const third = await resolveSlackUserEmail(
      "U_ALICE",
      BOT_TOKEN,
      mock.fetchImpl,
      { ttlMs: 10_000, nowMs: 12_000 },
    );
    expect(third.email).toBe("alice@acme.com");
    expect(mock.userInfoCalls).toHaveLength(2);
  });

  it("builds Block Kit payloads for approvals and grounded replies with citations", () => {
    const approvalBlocks = buildApprovalBlocks({
      id: "apr-1",
      title: "Issue customer refund",
      summary: "Refund $49.00 for order #9821",
      toolName: "billing_refund",
      actor: "bob@acme.com",
      status: "pending",
      createdAt: "2026-12-09T10:00:00.000Z",
    });
    const actionsBlock = approvalBlocks.find((b) => b.type === "actions");
    expect(actionsBlock).toBeDefined();
    if (actionsBlock?.type === "actions") {
      expect(actionsBlock.elements.map((e) => e.action_id)).toEqual([
        "hooman_approve:apr-1",
        "hooman_deny:apr-1",
      ]);
    }

    const decidedBlocks = buildApprovalBlocks({
      id: "apr-1",
      title: "Issue customer refund",
      summary: "Refund $49.00 for order #9821",
      status: "allowed",
      note: "Approved via Slack by lead@acme.com",
      createdAt: "2026-12-09T10:00:00.000Z",
      decidedAt: "2026-12-09T10:05:00.000Z",
    });
    expect(decidedBlocks.find((b) => b.type === "actions")).toBeUndefined();

    const replyBlocks = buildGroundedReplyBlocks("Standard SLA is 4 hours.", [
      {
        id: "rec-123",
        slug: "decision:support-sla",
        title: "Enterprise Support SLA",
        type: "decision",
        scope: "org",
        authority: "owner",
        status: "confirmed",
        source: "handbook/sla.md",
        updatedAt: "2026-12-09T10:00:00.000Z",
      },
    ]);
    const replyActions = replyBlocks.find((b) => b.type === "actions");
    expect(replyActions).toBeDefined();
    if (replyActions?.type === "actions") {
      expect(replyActions.elements[0]?.action_id).toBe(
        "hooman_flag_wrong:rec-123",
      );
      expect(replyActions.elements[0]?.text.text).toBe("Flag wrong");
    }
  });

  it("handles url_verification, rejects invalid signatures, and ignores bot self-messages", async () => {
    const dir = makeTempDir("hooman-slack-verify-");
    const mock = createMockSlackFetch({});
    let turnCalls = 0;

    const srv = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      profiles: [
        {
          id: "support",
          name: "Support Assistant",
          isolation: "none",
          mode: "ask",
          channelPolicy: {
            allowDm: true,
            allowedChannels: ["C_SUPPORT"],
            failClosed: true,
          },
        },
      ],
      fetchImpl: mock.fetchImpl,
      runTurn: async () => {
        turnCalls += 1;
        return "Hello!";
      },
    });
    const bound = await srv.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      // Invalid signature rejected with 401
      const verifyBody = JSON.stringify({
        type: "url_verification",
        challenge: "challenge-token-99",
      });
      const badRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": String(Math.floor(Date.now() / 1000)),
          "x-slack-signature":
            "v0=0000000000000000000000000000000000000000000000000000000000000000",
        },
        body: verifyBody,
      });
      expect(badRes.status).toBe(401);

      // Valid url_verification returns { challenge }
      const okRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(verifyBody),
        },
        body: verifyBody,
      });
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ challenge: "challenge-token-99" });

      // Bot self-message ignored (bot_id)
      const botEventBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_BOT_1",
        event: {
          type: "message",
          channel_type: "im",
          bot_id: "B_SELF",
          channel: "D_BOT",
          text: "Echo from bot",
          ts: "1700000001.0001",
        },
      });
      const botRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(botEventBody),
        },
        body: botEventBody,
      });
      expect(botRes.status).toBe(200);
      expect((await botRes.json()) as { ignored?: boolean }).toMatchObject({
        ok: true,
        ignored: true,
      });

      // Bot message subtype ignored
      const botSubtypeBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_BOT_2",
        event: {
          type: "message",
          subtype: "bot_message",
          channel_type: "im",
          channel: "D_BOT",
          text: "Another bot message",
          ts: "1700000002.0001",
        },
      });
      const subtypeRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(botSubtypeBody),
        },
        body: botSubtypeBody,
      });
      expect(subtypeRes.status).toBe(200);
      expect(turnCalls).toBe(0);
      expect(mock.postedMessages).toHaveLength(0);
    } finally {
      await srv.close();
    }
  });

  it("enforces fail-closed public-only engineering policy vs DM-enabled sales/support profile", async () => {
    const dir = makeTempDir("hooman-slack-policy-");
    writePeopleDirectory(dir);
    const mock = createMockSlackFetch({
      U_ALICE: { email: "alice@acme.com", displayName: "Alice" },
      U_OPS: { email: "ops@acme.com", displayName: "Ops" },
    });

    const engProfile: DaemonProfile = {
      id: "eng-workshop",
      name: "Engineering Workshop",
      isolation: "worktree",
      mode: "agent",
      channelPolicy: {
        allowDm: false,
        allowedChannels: ["C_WORKSHOP"],
        failClosed: true,
        redirectMessage:
          "Please ask engineering questions in #ai-workshop so the team learns together.",
      },
    };
    const salesSupportProfile: DaemonProfile = {
      id: "sales-support",
      name: "Sales & Support Desk",
      isolation: "none",
      mode: "ask",
      channelPolicy: {
        allowDm: true,
        allowedChannels: ["C_SALES_DESK"],
        failClosed: true,
      },
    };

    const capturedTurns: SlackRiverTurnInput[] = [];

    // 1. Server with ONLY public-only engineering profile blocks DMs & unapproved channels
    const engServer = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      profiles: [engProfile],
      fetchImpl: mock.fetchImpl,
      runTurn: async (input) => {
        capturedTurns.push(input);
        return `Handled by ${input.profile.id}: ${input.prompt}`;
      },
    });
    const engBound = await engServer.start();
    const engBase = `http://${engBound.host}:${engBound.port}`;

    try {
      // DM to public-only engineering profile -> blocked with redirectMessage
      const dmBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_DM_ENG",
        event: {
          type: "message",
          channel_type: "im",
          user: "U_OPS",
          channel: "D_OPS_1",
          text: "How do I deploy staging?",
          ts: "1700000010.0001",
        },
      });
      const dmRes = await fetch(`${engBase}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(dmBody),
        },
        body: dmBody,
      });
      expect(dmRes.status).toBe(200);
      expect(await dmRes.json()).toMatchObject({ ok: true, blocked: true });
      expect(capturedTurns).toHaveLength(0);
      expect(mock.postedMessages).toHaveLength(1);
      expect(mock.postedMessages[0]?.text).toContain("#ai-workshop");
      expect(mock.postedMessages[0]?.thread_ts).toBe("1700000010.0001");

      // Mention in unapproved channel -> blocked (fail-closed)
      const unapprovedBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_RAND_ENG",
        event: {
          type: "app_mention",
          user: "U_OPS",
          channel: "C_RANDOM",
          text: "<@U_BOT> help me",
          ts: "1700000011.0001",
        },
      });
      const unapprovedRes = await fetch(`${engBase}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(unapprovedBody),
        },
        body: unapprovedBody,
      });
      expect(unapprovedRes.status).toBe(200);
      expect(await unapprovedRes.json()).toMatchObject({
        ok: true,
        blocked: true,
      });
      expect(capturedTurns).toHaveLength(0);

      // Mention in approved #ai-workshop channel -> allowed!
      const workshopBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_OK_ENG",
        event: {
          type: "app_mention",
          user: "U_OPS",
          channel: "C_WORKSHOP",
          text: "<@U_BOT> explain the release pipeline",
          ts: "1700000012.0001",
        },
      });
      const workshopRes = await fetch(`${engBase}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(workshopBody),
        },
        body: workshopBody,
      });
      expect(workshopRes.status).toBe(200);
      expect(capturedTurns).toHaveLength(1);
      expect(capturedTurns[0]?.profile.id).toBe("eng-workshop");
      expect(capturedTurns[0]?.prompt).toBe("explain the release pipeline");
      expect(capturedTurns[0]?.actor).toBe("ops@acme.com");
      expect(capturedTurns[0]?.role).toBe("operator");
    } finally {
      await engServer.close();
    }

    // 2. Multi-profile server routes DMs to DM-enabled Sales/Support profile seamlessly
    const multiServer = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      profiles: [engProfile, salesSupportProfile],
      fetchImpl: mock.fetchImpl,
      runTurn: async (input) => {
        capturedTurns.push(input);
        return `Handled by ${input.profile.id}: ${input.prompt}`;
      },
    });
    const multiBound = await multiServer.start();
    const multiBase = `http://${multiBound.host}:${multiBound.port}`;

    try {
      const dmSalesBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_DM_SALES",
        event: {
          type: "message",
          channel_type: "im",
          user: "U_ALICE",
          channel: "D_ALICE_99",
          text: "What is our enterprise discount policy?",
          ts: "1700000020.0001",
        },
      });
      const dmSalesRes = await fetch(`${multiBase}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(dmSalesBody),
        },
        body: dmSalesBody,
      });
      expect(dmSalesRes.status).toBe(200);
      expect(await dmSalesRes.json()).toMatchObject({
        ok: true,
        profileId: "sales-support",
        actor: "alice@acme.com",
        role: "viewer",
      });
      const lastTurn = capturedTurns[capturedTurns.length - 1];
      expect(lastTurn?.profile.id).toBe("sales-support");
      expect(lastTurn?.isDm).toBe(true);
      expect(lastTurn?.viewer).toEqual({
        actor: "alice@acme.com",
        role: "viewer",
        isAdmin: false,
      });
    } finally {
      await multiServer.close();
    }
  });

  it("enforces caller ACL filtering in grounded KnowledgeStore fallback (hides private DM records from non-participants)", async () => {
    const dir = makeTempDir("hooman-slack-acl-");
    writePeopleDirectory(dir);
    const kPath = join(dir, ".hooman", "knowledge.sqlite");

    const store = new KnowledgeStore(kPath);
    const orgRecord = store.upsertRecord({
      slug: "org-renewal-policy",
      title: "Annual Renewal Policy",
      compiledTruth:
        "Standard annual renewal window opens 60 days prior to contract end.",
      type: "decision",
      scope: "org",
      authority: "owner",
      source: "handbook/renewals.md",
      visibility: "org",
    });
    store.upsertRecord({
      slug: "alice-private-dm-renewal",
      title: "Alice Private DM Renewal Escalation",
      compiledTruth:
        "Confidential 35% renewal discount pre-approved solely for Alice's strategic account.",
      type: "note",
      scope: "user",
      authority: "member",
      source: "slack:dm:D_ALICE_PRIVATE",
      visibility: "restricted",
      allowedActors: ["alice@acme.com"],
    });
    store.close();

    const mock = createMockSlackFetch({
      U_ALICE: { email: "alice@acme.com", displayName: "Alice" },
      U_BOB: { email: "bob@acme.com", displayName: "Bob" },
      U_ADMIN: { email: "admin@acme.com", displayName: "Admin" },
    });

    const srv = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      knowledgeDb: kPath,
      profiles: [
        {
          id: "support",
          name: "Support Desk",
          isolation: "none",
          mode: "ask",
          channelPolicy: {
            allowDm: true,
            allowedChannels: ["C_SUPPORT"],
            failClosed: true,
          },
        },
      ],
      fetchImpl: mock.fetchImpl,
    });
    const bound = await srv.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      // Bob (non-participant viewer) asks about renewal discount -> MUST NOT see Alice's private DM record
      const bobBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_BOB_ACL",
        event: {
          type: "message",
          channel_type: "im",
          user: "U_BOB",
          channel: "D_BOB",
          text: "renewal discount policy",
          ts: "1700000100.0001",
        },
      });
      const bobRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(bobBody),
        },
        body: bobBody,
      });
      expect(bobRes.status).toBe(200);
      const bobPost = mock.postedMessages[0];
      expect(bobPost).toBeDefined();
      expect(bobPost?.text).toContain("Standard annual renewal window");
      expect(bobPost?.text).not.toContain("Confidential 35% renewal discount");
      // Includes Block Kit citation + Flag wrong button for the org record
      const serializedBobBlocks = JSON.stringify(bobPost?.blocks ?? []);
      expect(serializedBobBlocks).toContain("handbook/renewals.md");
      expect(serializedBobBlocks).toContain(
        `hooman_flag_wrong:${orgRecord.id}`,
      );

      // Alice (participant) asks the same question -> sees BOTH org and her restricted DM record
      const aliceBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_ALICE_ACL",
        event: {
          type: "message",
          channel_type: "im",
          user: "U_ALICE",
          channel: "D_ALICE",
          text: "renewal discount policy",
          ts: "1700000101.0001",
        },
      });
      const aliceRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(aliceBody),
        },
        body: aliceBody,
      });
      expect(aliceRes.status).toBe(200);
      const alicePost = mock.postedMessages[1];
      expect(alicePost?.text).toContain("Standard annual renewal window");
      expect(alicePost?.text).toContain("Confidential 35% renewal discount");
    } finally {
      await srv.close();
    }
  });

  it("enforces RBAC approve_tool on Approve/Deny buttons and supports 1-click Flag Wrong", async () => {
    const dir = makeTempDir("hooman-slack-interact-");
    writePeopleDirectory(dir);
    const kPath = join(dir, ".hooman", "knowledge.sqlite");
    const lPath = join(dir, ".hooman", "ledger.sqlite");

    const store = new KnowledgeStore(kPath);
    const orgRecord = store.upsertRecord({
      slug: "pricing-tier-starter",
      title: "Starter Plan Pricing",
      compiledTruth: "Starter plan costs $19/month.",
      type: "decision",
      scope: "org",
      authority: "lead",
      status: "confirmed",
      source: "docs/pricing.md",
      visibility: "org",
    });
    const privateRecord = store.upsertRecord({
      slug: "alice-private-deal",
      title: "Alice Private Deal",
      compiledTruth: "Private negotiation notes.",
      type: "note",
      scope: "user",
      visibility: "restricted",
      allowedActors: ["alice@acme.com"],
    });
    store.close();

    const inbox = new ApprovalInbox({ ledgerDb: lPath });
    const approvalA = inbox.enqueue({
      title: "Send renewal quote to Acme Corp",
      summary: "Outbound email with $12,000 annual quote",
      toolName: "gmail_send",
      actor: "alice@acme.com",
    });
    const approvalB = inbox.enqueue({
      title: "Issue high-value credit memo",
      summary: "Credit $2,500 on invoice #4401",
      toolName: "billing_credit",
      actor: "bob@acme.com",
    });

    const mock = createMockSlackFetch({
      U_BOB: { email: "bob@acme.com", displayName: "Bob" },
      U_OPS: { email: "ops@acme.com", displayName: "Ops" },
      U_LEAD: { email: "lead@acme.com", displayName: "Lead" },
      U_ADMIN: { email: "admin@acme.com", displayName: "Admin" },
    });

    const srv = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      knowledgeDb: kPath,
      approvalInbox: inbox,
      profiles: [],
      fetchImpl: mock.fetchImpl,
    });
    const bound = await srv.start();
    const base = `http://${bound.host}:${bound.port}`;

    async function sendInteraction(payloadObj: Record<string, unknown>) {
      const formBody = new URLSearchParams({
        payload: JSON.stringify(payloadObj),
      }).toString();
      return fetch(`${base}/slack/interactions`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...signSlackRequest(formBody),
        },
        body: formBody,
      });
    }

    try {
      // 1. Viewer (bob) cannot approve -> 403, remains pending
      const viewerRes = await sendInteraction({
        type: "block_actions",
        user: { id: "U_BOB" },
        response_url: "https://hooks.slack.com/actions/T1/1/denied-viewer",
        actions: [
          { action_id: `hooman_approve:${approvalA.id}`, value: approvalA.id },
        ],
      });
      expect(viewerRes.status).toBe(403);
      expect(inbox.list("pending").map((i) => i.id)).toContain(approvalA.id);
      expect(mock.responseUrlPosts).toHaveLength(1);
      expect(mock.responseUrlPosts[0]?.body.response_type).toBe("ephemeral");

      // 2. Operator (ops) cannot approve -> 403, remains pending
      const opsRes = await sendInteraction({
        type: "block_actions",
        user: { id: "U_OPS" },
        actions: [
          { action_id: `hooman_approve:${approvalA.id}`, value: approvalA.id },
        ],
      });
      expect(opsRes.status).toBe(403);
      expect(inbox.list("pending").map((i) => i.id)).toContain(approvalA.id);

      // 3. Approver (lead) CAN approve -> 200, becomes allowed
      const leadRes = await sendInteraction({
        type: "block_actions",
        user: { id: "U_LEAD" },
        response_url: "https://hooks.slack.com/actions/T1/2/approved",
        actions: [
          { action_id: `hooman_approve:${approvalA.id}`, value: approvalA.id },
        ],
      });
      expect(leadRes.status).toBe(200);
      const leadJson = (await leadRes.json()) as {
        ok: boolean;
        decision: string;
        approval: { status: string; note?: string };
      };
      expect(leadJson.ok).toBe(true);
      expect(leadJson.decision).toBe("allow");
      expect(leadJson.approval.status).toBe("allowed");
      expect(leadJson.approval.note).toContain("lead@acme.com");

      // 4. Admin CAN deny -> 200, becomes denied
      const adminRes = await sendInteraction({
        type: "block_actions",
        user: { id: "U_ADMIN" },
        actions: [
          { action_id: `hooman_deny:${approvalB.id}`, value: approvalB.id },
        ],
      });
      expect(adminRes.status).toBe(200);
      expect(inbox.list("denied").map((i) => i.id)).toContain(approvalB.id);

      // 5. Any Slack user (viewer bob) can 1-click Flag Wrong on a visible org record
      const flagRes = await sendInteraction({
        type: "block_actions",
        user: { id: "U_BOB" },
        response_url: "https://hooks.slack.com/actions/T1/3/flagged",
        actions: [
          {
            action_id: `hooman_flag_wrong:${orgRecord.id}`,
            value: orgRecord.id,
          },
        ],
      });
      expect(flagRes.status).toBe(200);
      expect(await flagRes.json()).toMatchObject({
        ok: true,
        flagged: true,
        recordId: orgRecord.id,
        status: "candidate",
      });

      const verifyStore = new KnowledgeStore(kPath);
      try {
        const timeline = verifyStore.getEntityWithTimeline(orgRecord.id);
        expect(timeline?.record.status).toBe("candidate");
        expect(
          timeline?.timeline.some(
            (ev) =>
              ev.eventType === "flagged_wrong" && ev.actor === "bob@acme.com",
          ),
        ).toBe(true);

        // 6. Unauthorized viewer (bob) cannot flag Alice's restricted record -> 404
        const unauthFlagRes = await sendInteraction({
          type: "block_actions",
          user: { id: "U_BOB" },
          actions: [
            {
              action_id: `hooman_flag_wrong:${privateRecord.id}`,
              value: privateRecord.id,
            },
          ],
        });
        expect(unauthFlagRes.status).toBe(404);
        expect(verifyStore.getRecord(privateRecord.id)?.status).toBe(
          "confirmed",
        );
      } finally {
        verifyStore.close();
      }
    } finally {
      await srv.close();
    }
  });
});
