import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type {
  NewSessionResponse,
  PromptResponse,
  ResumeSessionResponse,
  SessionNotification,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  SetSessionModeRequest,
  SetSessionModeResponse,
} from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionLedger } from "../src/core/governance/index.js";
import { KnowledgeStore } from "../src/core/knowledge/store.js";
import type {
  ChannelMessage,
  Manager as McpManager,
} from "../src/core/mcp/index.js";
import type {
  AcpDaemonClient,
  AcpSessionUpdateHandler,
} from "../src/daemon/acp-client.js";
import {
  buildApprovalBlocks,
  buildGroundedReplyBlocks,
  clearSlackUserCache,
  createSlackRiverServer,
  resolveSlackUserEmail,
  verifySlackSignature,
  type SlackApprovalDecisionInput,
  type SlackRiverTurnInput,
} from "../src/daemon/channels/index.js";
import {
  main as runDaemon,
  resolveExternalKey,
  type DaemonRuntimeHandle,
} from "../src/daemon/index.js";
import type { DaemonMcpProxyServer } from "../src/daemon/mcproxy/index.js";
import {
  DaemonProfileSchema,
  ensureProfileWorktree,
  evaluateChannelPolicy,
  loadDaemonProfiles,
  profileWorktreePath,
  routeProfileForChannel,
  type DaemonProfile,
} from "../src/daemon/profiles/index.js";
import { DaemonSessionRegistry } from "../src/daemon/session-registry.js";
import {
  CronTriggerScheduler,
  createWebhookServer,
  matchesCronExpression,
  verifyHmacSignature,
} from "../src/daemon/triggers/index.js";

const SIGNING_SECRET = "river-test-signing-secret-2026";
const BOT_TOKEN = ["xoxb-", "river-test-bot-token"].join("");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@hooman.local"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Hooman Test"], {
    cwd: dir,
    stdio: "ignore",
  });
  writeFileSync(join(dir, "README.md"), "# Test Repo\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], {
    cwd: dir,
    stdio: "ignore",
  });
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
            name: "Eng Lead",
            role: "approver",
            channelIds: ["U_LEAD"],
            scopes: ["approver"],
            canApprove: true,
          },
          {
            id: "ops@acme.com",
            name: "Ops Engineer",
            role: "operator",
            channelIds: ["U_OPS"],
            scopes: ["operator"],
            canApprove: false,
          },
          {
            id: "bob@acme.com",
            name: "Bob Viewer",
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

type CapturedSlackMessage = {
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
  postedMessages: CapturedSlackMessage[];
  responseUrlPosts: CapturedResponseUrlPost[];
  userInfoCalls: string[];
} {
  const postedMessages: CapturedSlackMessage[] = [];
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
      const user = users[userId];
      if (!user) {
        return new Response(
          JSON.stringify({ ok: false, error: "user_not_found" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          user: {
            id: userId,
            name: user.displayName ?? userId,
            profile: {
              email: user.email,
              display_name: user.displayName,
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (url === "https://slack.com/api/chat.postMessage") {
      const body = JSON.parse(
        String(init?.body ?? "{}"),
      ) as CapturedSlackMessage;
      postedMessages.push(body);
      return new Response(JSON.stringify({ ok: true, ts: "1700000099.0001" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.startsWith("https://hooks.slack.com/")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      responseUrlPosts.push({ url, body });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response("unexpected url", { status: 404 });
  }) as typeof fetch;

  return { fetchImpl, postedMessages, responseUrlPosts, userInfoCalls };
}

type RecordedNewSession = {
  sessionId: string;
  cwd: string;
  meta?: Record<string, unknown>;
};

type RecordedPrompt = {
  sessionId: string;
  text: string;
  meta?: Record<string, unknown>;
};

function createFakeAcpClient(options?: {
  replyForPrompt?: (
    sessionId: string,
    text: string,
  ) => Promise<string> | string;
}) {
  let seq = 0;
  const newSessions: RecordedNewSession[] = [];
  const modeCalls: SetSessionModeRequest[] = [];
  const configCalls: SetSessionConfigOptionRequest[] = [];
  const prompts: RecordedPrompt[] = [];
  const closedSessions: string[] = [];
  const listeners = new Map<string, Set<AcpSessionUpdateHandler>>();

  const client = {
    subscribeSessionUpdates(
      sessionId: string,
      listener: AcpSessionUpdateHandler,
    ): () => void {
      let set = listeners.get(sessionId);
      if (!set) {
        set = new Set();
        listeners.set(sessionId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    async newSession(params: {
      cwd: string;
      mcpServers: unknown[];
      meta?: Record<string, unknown>;
    }): Promise<NewSessionResponse> {
      seq += 1;
      const sessionId = `acp-sess-${seq}`;
      newSessions.push({ sessionId, cwd: params.cwd, meta: params.meta });
      return { sessionId } as NewSessionResponse;
    },
    async resumeSession(_params: {
      sessionId: string;
      cwd: string;
      mcpServers: unknown[];
      meta?: Record<string, unknown>;
    }): Promise<ResumeSessionResponse> {
      return {} as ResumeSessionResponse;
    },
    async setSessionMode(
      params: SetSessionModeRequest,
    ): Promise<SetSessionModeResponse> {
      modeCalls.push(params);
      return {};
    },
    async setConfigOption(
      params: SetSessionConfigOptionRequest,
    ): Promise<SetSessionConfigOptionResponse> {
      configCalls.push(params);
      return { configOptions: [] };
    },
    async prompt(params: {
      sessionId: string;
      prompt: Array<{ type: string; text?: string }>;
      meta?: Record<string, unknown>;
    }): Promise<PromptResponse> {
      const text = params.prompt
        .map((b) => (b.type === "text" ? (b.text ?? "") : ""))
        .join("\n");
      prompts.push({ sessionId: params.sessionId, text, meta: params.meta });
      const reply = options?.replyForPrompt
        ? await options.replyForPrompt(params.sessionId, text)
        : `Ack from ${params.sessionId}: ${text}`;
      const sessionListeners = listeners.get(params.sessionId);
      if (sessionListeners && reply) {
        const notification: SessionNotification = {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: reply },
          },
        };
        for (const listener of sessionListeners) {
          listener(notification);
        }
      }
      return { stopReason: "end_turn" };
    },
    async closeSession(sessionId: string): Promise<void> {
      closedSessions.push(sessionId);
    },
    cancelSession(): void {},
    async close(): Promise<void> {},
  };

  return {
    acpClient: client as unknown as AcpDaemonClient,
    newSessions,
    modeCalls,
    configCalls,
    prompts,
    closedSessions,
  };
}

function createFakeChannelManager() {
  let subscriber: ((message: ChannelMessage) => void) | null = null;
  const manager = {
    async subscribeToChannels(
      _channels: readonly string[],
      onMessage: (message: ChannelMessage) => void,
    ) {
      subscriber = onMessage;
      return {
        subscriptions: [{ server: "slack-mcp", channel: "hooman/channel" }],
        unsubscribe: () => {
          subscriber = null;
        },
      };
    },
  };

  return {
    manager: manager as unknown as McpManager,
    emitChannelMessage(message: ChannelMessage): void {
      subscriber?.(message);
    },
  };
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

describe("Slice 4: Daemon Profiles, Worktree Isolation, Triggers & <100ms Slack @river", () => {
  it("loads and validates .hooman/profiles/*.json schemas, channel policies, and legacy pack aliases", () => {
    const dir = makeTempDir("hooman-profiles-schema-");
    const profilesDir = join(dir, ".hooman", "profiles");
    mkdirSync(profilesDir, { recursive: true });

    writeFileSync(
      join(profilesDir, "01-ops.json"),
      JSON.stringify({
        id: "ops-report",
        mode: "report-only",
        model: "claude-haiku-4-5",
        isolation: "shared",
        dailyBudgetUsd: 3.5,
        channelPolicy: {
          allowedChannels: ["C_OPS", "C_EXEC"],
          blockedChannels: ["C_EXEC_PRIVATE"],
          allowDms: false,
          redirectMessage: "Post in #ops-briefs instead.",
        },
        cronTriggers: [
          {
            id: "morning-brief",
            schedule: "30 7 * * 1-5",
            prompt: "Generate daily ops summary",
          },
        ],
        webhookTriggers: [
          {
            id: "billing-hook",
            path: "webhooks/billing",
            secretEnv: "BILLING_SECRET",
            promptTemplate: "Handle billing alert: ${payload}",
          },
        ],
      }),
      "utf8",
    );

    // Pack compatibility format (`isolation: "none"`, `allowDm`, `triggers.cron`)
    writeFileSync(
      join(profilesDir, "02-eng-pack.json"),
      JSON.stringify({
        id: "eng-river",
        name: "Engineering River",
        mode: "agent",
        isolation: "worktree",
        channelPolicy: {
          allowDm: true,
          allowedChannels: ["C_ENG"],
        },
        triggers: {
          cron: [
            {
              id: "weekly-retro",
              schedule: "0 16 * * 5",
              prompt: "Run weekly retro",
              enabled: true,
            },
          ],
        },
      }),
      "utf8",
    );

    // Path-traversal profile id must be rejected by Zod schema
    expect(
      DaemonProfileSchema.safeParse({
        id: "../evil",
        mode: "agent",
      }).success,
    ).toBe(false);

    const loaded = loadDaemonProfiles(profilesDir);
    expect(loaded).toHaveLength(2);
    const ops = loaded[0]!;
    const eng = loaded[1]!;

    expect(ops.id).toBe("ops-report");
    expect(ops.mode).toBe("report-only");
    expect(ops.model).toBe("claude-haiku-4-5");
    expect(ops.isolation).toBe("shared");
    expect(ops.dailyBudgetUsd).toBe(3.5);
    expect(ops.webhookTriggers?.[0]?.path).toBe("/webhooks/billing");

    expect(eng.id).toBe("eng-river");
    expect(eng.isolation).toBe("worktree");
    expect(eng.channelPolicy?.allowDms).toBe(true);
    expect(eng.cronTriggers).toHaveLength(1);

    // Channel policy evaluation: blockedChannels wins, DMs blocked on ops, DMs allowed on eng
    expect(
      evaluateChannelPolicy(ops.channelPolicy, {
        channelId: "C_EXEC_PRIVATE",
        isDm: false,
      }).allowed,
    ).toBe(false);

    const dmBlocked = evaluateChannelPolicy(ops.channelPolicy, {
      channelId: "D_CEO",
      isDm: true,
    });
    expect(dmBlocked.allowed).toBe(false);
    if (!dmBlocked.allowed) {
      expect(dmBlocked.redirectMessage).toBe("Post in #ops-briefs instead.");
    }

    expect(
      evaluateChannelPolicy(eng.channelPolicy, {
        channelId: "D_DEV",
        isDm: true,
      }).allowed,
    ).toBe(true);

    expect(routeProfileForChannel(loaded, "C_ENG")?.id).toBe("eng-river");
    expect(routeProfileForChannel(loaded, "C_OPS")?.id).toBe("ops-report");
    expect(routeProfileForChannel(loaded, "D_DEV", { isDm: true })?.id).toBe(
      "eng-river",
    );
  });

  it("creates, reuses, and fail-closes git worktrees under .hooman/worktrees/<profileId>", async () => {
    const repoDir = makeTempDir("hooman-worktree-ok-");
    initGitRepo(repoDir);

    const wtPath = await ensureProfileWorktree(repoDir, "eng-fixer");
    expect(wtPath).toBe(profileWorktreePath(repoDir, "eng-fixer"));
    expect(existsSync(join(wtPath, ".git"))).toBe(true);
    expect(existsSync(join(wtPath, "README.md"))).toBe(true);

    // Mutations inside the profile worktree never dirty the main working tree
    writeFileSync(join(wtPath, "experiment.txt"), "isolated write\n", "utf8");
    expect(existsSync(join(repoDir, "experiment.txt"))).toBe(false);

    // Second invocation reuses the existing worktree idempotently
    const reusedPath = await ensureProfileWorktree(repoDir, "eng-fixer");
    expect(reusedPath).toBe(wtPath);
    expect(existsSync(join(reusedPath, "experiment.txt"))).toBe(true);

    // Non-git directory MUST fail closed (refuse) rather than falling back to mutating main cwd
    const nonGitDir = makeTempDir("hooman-worktree-nongit-");
    const errors: string[] = [];
    await expect(
      ensureProfileWorktree(nonGitDir, "eng-fixer", {
        onError: (msg) => errors.push(msg),
      }),
    ).rejects.toThrow(/Refusing to run worktree-isolated profile/);
    expect(errors).toHaveLength(1);

    // Path traversal profileId rejected
    await expect(ensureProfileWorktree(repoDir, "../outside")).rejects.toThrow(
      /Invalid profileId/,
    );
  });

  it("matches 5-field cron schedules with per-minute deduplication and weekly caps", async () => {
    const monday0730 = new Date(2026, 11, 14, 7, 30, 10); // Mon Dec 14 2026 07:30:10
    const monday0730Later = new Date(2026, 11, 14, 7, 30, 52); // Same minute!
    const tuesday0730 = new Date(2026, 11, 15, 7, 30, 5);
    const wednesday0730 = new Date(2026, 11, 16, 7, 30, 0);

    expect(matchesCronExpression("30 7 * * 1-5", monday0730)).toBe(true);
    expect(matchesCronExpression("*/15 7 * * 1", monday0730)).toBe(true);
    expect(matchesCronExpression("0 8 * * 1", monday0730)).toBe(false);
    expect(matchesCronExpression("99 7 * * *", monday0730)).toBe(false);

    let fireCount = 0;
    const scheduler = new CronTriggerScheduler([
      {
        id: "weekday-digest",
        schedule: "30 7 * * 1-5",
        maxRunsPerWeek: 2,
        onFire: () => {
          fireCount += 1;
        },
      },
    ]);

    // First tick at 07:30:10 fires
    expect(await scheduler.tick(monday0730)).toEqual(["weekday-digest"]);
    expect(fireCount).toBe(1);

    // Second tick at 07:30:52 (same minute) is deduplicated!
    expect(await scheduler.tick(monday0730Later)).toEqual([]);
    expect(fireCount).toBe(1);

    // Tuesday 07:30 fires (run 2 of 2 for the week)
    expect(await scheduler.tick(tuesday0730)).toEqual(["weekday-digest"]);
    expect(fireCount).toBe(2);

    // Wednesday 07:30 capped by maxRunsPerWeek: 2
    expect(await scheduler.tick(wednesday0730)).toEqual([]);
    expect(fireCount).toBe(2);
  });

  it("enforces DaemonProfile mode, model, worktree cwd, session isolation, dailyBudgetUsd, crons, webhooks & hooks across all 4 daemon ingress paths", async () => {
    const homeDir = makeTempDir("hooman-daemon-home-");
    const prevHome = process.env.HOOMAN_HOME;
    process.env.HOOMAN_HOME = homeDir;

    const repoDir = makeTempDir("hooman-daemon-repo-");
    initGitRepo(repoDir);
    writePeopleDirectory(repoDir);

    const ledgerPath = join(homeDir, "test-ledger.sqlite");
    const webhookSecret = "wh-shared-hmac-secret";
    const profilesDir = join(repoDir, ".hooman", "profiles");
    mkdirSync(profilesDir, { recursive: true });

    writeFileSync(
      join(profilesDir, "ops.json"),
      JSON.stringify({
        id: "ops-readonly",
        mode: "report-only",
        model: "claude-haiku-4-5",
        isolation: "shared",
        dailyBudgetUsd: 2.0,
        channelPolicy: {
          allowedChannels: ["C_OPS"],
          blockedChannels: ["C_BLOCKED"],
          allowDms: false,
        },
        cronTriggers: [
          {
            id: "ops-morning",
            schedule: "30 7 * * 1-5",
            prompt: "Compile morning ops report",
            enabled: true,
          },
        ],
      }),
      "utf8",
    );

    writeFileSync(
      join(profilesDir, "eng.json"),
      JSON.stringify({
        id: "eng-agent",
        mode: "agent",
        model: "claude-sonnet-4-5",
        isolation: "worktree",
        dailyBudgetUsd: 10.0,
        channelPolicy: {
          allowedChannels: ["C_ENG"],
          allowDms: true,
        },
        webhookTriggers: [
          {
            id: "sentry-alert",
            path: "/webhooks/sentry",
            secret: webhookSecret,
            promptTemplate: "Investigate Sentry issue: ${payload}",
          },
        ],
      }),
      "utf8",
    );

    const fakeAcp = createFakeAcpClient({
      replyForPrompt: async (sessionId, text) =>
        `Handled by ${sessionId} (${text.slice(0, 40)})`,
    });
    const fakeChannels = createFakeChannelManager();
    const slackMock = createMockSlackFetch({
      U_OPS: { email: "ops@acme.com", displayName: "Ops" },
      U_LEAD: { email: "lead@acme.com", displayName: "Lead" },
    });

    const registry = new DaemonSessionRegistry({
      maxActiveSessions: 4,
      idleTimeoutMs: 0,
      onClose: async (_key, sessionId) => {
        await fakeAcp.acpClient.closeSession(sessionId);
      },
    });

    const mcpServer: DaemonMcpProxyServer = {
      type: "http",
      name: "hooman-mcproxy",
      url: "http://127.0.0.1:0/mcp",
      headers: [],
    };

    const extraCronFired: string[] = [];
    let periodicHookRuns = 0;
    const decidedApprovals: SlackApprovalDecisionInput[] = [];
    const abortController = new AbortController();
    let readyResolve!: (rt: DaemonRuntimeHandle) => void;
    const readyPromise = new Promise<DaemonRuntimeHandle>((resolveReady) => {
      readyResolve = resolveReady;
    });

    const daemonPromise = runDaemon({
      manager: fakeChannels.manager,
      acpClient: fakeAcp.acpClient,
      registry,
      mcpServer,
      cwd: repoDir,
      cliOverrides: {},
      profilesDir,
      ledgerDbPath: ledgerPath,
      webhook: { host: "127.0.0.1", port: 0 },
      slack: {
        host: "127.0.0.1",
        port: 0,
        signingSecret: SIGNING_SECRET,
        botToken: BOT_TOKEN,
        fetchImpl: slackMock.fetchImpl,
      },
      approvalDecider: async (decisionInput) => {
        decidedApprovals.push(decisionInput);
        return {
          ok: true,
          title: "Deploy hotfix #42",
          text: `Approved deploy hotfix #42 by ${decisionInput.actor}`,
        };
      },
      extraCronJobs: [
        {
          id: "workflow-weekly-margin",
          schedule: "30 7 * * 1-5",
          onFire: ({ id }) => {
            extraCronFired.push(id);
          },
        },
      ],
      periodicHooks: [
        {
          id: "mcp-harvest-sync",
          intervalMs: 60_000,
          runImmediately: true,
          run: () => {
            periodicHookRuns += 1;
          },
        },
      ],
      signal: abortController.signal,
      onReady: (handle) => readyResolve(handle),
    });

    try {
      const runtime = await readyPromise;
      await runtime.waitForIdle();
      expect(periodicHookRuns).toBe(1);
      expect(runtime.webhookAddress?.port).toBeGreaterThan(0);
      expect(runtime.slackAddress?.port).toBeGreaterThan(0);

      // 1) Ingress Path 1: MCP channel notifications
      // Blocked channel and disallowed DM on ops profile should be dropped before ACP
      fakeChannels.emitChannelMessage({
        prompt: "Should be blocked",
        attachments: [],
        meta: {
          subscription: { server: "slack-mcp", channel: "C_BLOCKED" },
          session: "shared-thread",
        },
      });
      await runtime.waitForIdle();
      expect(fakeAcp.prompts).toHaveLength(0);

      // Allowed ops channel -> report-only mode, claude-haiku-4-5, shared repoDir cwd
      fakeChannels.emitChannelMessage({
        prompt: "Show today's revenue snapshot",
        attachments: [],
        meta: {
          subscription: { server: "slack-mcp", channel: "C_OPS" },
          user: "ops@acme.com",
          session: "shared-thread",
        },
      });
      // Allowed eng channel with the SAME session id -> MUST get its own profile-scoped ACP session in worktree!
      fakeChannels.emitChannelMessage({
        prompt: "Fix failing checkout test",
        attachments: [],
        meta: {
          subscription: { server: "slack-mcp", channel: "C_ENG" },
          user: "lead@acme.com",
          session: "shared-thread",
        },
      });
      await runtime.waitForIdle();

      expect(fakeAcp.newSessions).toHaveLength(2);
      const opsSession = fakeAcp.newSessions.find(
        (s) => s.meta?.["hooman/profileId"] === "ops-readonly",
      )!;
      const engSession = fakeAcp.newSessions.find(
        (s) => s.meta?.["hooman/profileId"] === "eng-agent",
      )!;
      expect(opsSession).toBeDefined();
      expect(engSession).toBeDefined();
      expect(opsSession.sessionId).not.toBe(engSession.sessionId);
      expect(opsSession.cwd).toBe(repoDir);
      expect(engSession.cwd).toBe(profileWorktreePath(repoDir, "eng-agent"));
      expect(existsSync(join(engSession.cwd, ".git"))).toBe(true);

      expect(fakeAcp.modeCalls).toContainEqual({
        sessionId: opsSession.sessionId,
        modeId: "report-only",
      });
      expect(fakeAcp.modeCalls).toContainEqual({
        sessionId: engSession.sessionId,
        modeId: "agent",
      });
      expect(fakeAcp.configCalls).toContainEqual({
        sessionId: opsSession.sessionId,
        configId: "model",
        value: "claude-haiku-4-5",
      });
      expect(fakeAcp.configCalls).toContainEqual({
        sessionId: engSession.sessionId,
        configId: "model",
        value: "claude-sonnet-4-5",
      });

      // Verify externalKey scoping directly
      const dummyMsg: ChannelMessage = {
        prompt: "hi",
        attachments: [],
        meta: {
          subscription: { server: "slack", channel: "C1" },
          session: "t1",
        },
      };
      expect(
        resolveExternalKey(dummyMsg, undefined, runtime.profiles[0]),
      ).not.toBe(resolveExternalKey(dummyMsg, undefined, runtime.profiles[1]));

      // 2) Ingress Path 2: Profile cron + extraCronJobs
      const mondayMorning = new Date(2026, 11, 14, 7, 30, 0);
      const firedJobs = await runtime.tickCrons(mondayMorning);
      await runtime.waitForIdle();
      expect(firedJobs).toContain("profile:ops-readonly:ops-morning");
      expect(firedJobs).toContain("extra:workflow-weekly-margin");
      expect(extraCronFired).toEqual(["workflow-weekly-margin"]);
      expect(
        fakeAcp.prompts.some(
          (p) =>
            p.text.includes("Compile morning ops report") &&
            p.meta?.["hooman/profileId"] === "ops-readonly",
        ),
      ).toBe(true);

      // 3) Ingress Path 3: Inbound HMAC webhook trigger
      const whUrl = `http://${runtime.webhookAddress!.host}:${runtime.webhookAddress!.port}/webhooks/sentry`;
      const whPayload = JSON.stringify({ issueId: "QR-991", level: "fatal" });
      const badWhRes = await fetch(whUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hooman-signature": "sha256=deadbeef",
        },
        body: whPayload,
      });
      expect(badWhRes.status).toBe(401);

      const validWhSig = `sha256=${createHmac("sha256", webhookSecret)
        .update(whPayload)
        .digest("hex")}`;
      const okWhRes = await fetch(whUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hooman-signature": validWhSig,
        },
        body: whPayload,
      });
      expect(okWhRes.status).toBe(202);
      expect(await okWhRes.json()).toMatchObject({
        ok: true,
        accepted: true,
        profileId: "eng-agent",
      });
      await runtime.waitForIdle();
      expect(
        fakeAcp.prompts.some(
          (p) =>
            p.text.includes("QR-991") &&
            p.meta?.["hooman/profileId"] === "eng-agent",
        ),
      ).toBe(true);

      // 4) Ingress Path 4: Slack @river mention + interactive approval hook
      const slackBase = `http://${runtime.slackAddress!.host}:${runtime.slackAddress!.port}`;
      const mentionBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_RIVER_DAEMON_1",
        event: {
          type: "app_mention",
          user: "U_OPS",
          channel: "C_OPS",
          text: "<@U_RIVER> summarize margin delta",
          ts: "1700000100.0001",
        },
      });
      const mentionRes = await fetch(`${slackBase}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(mentionBody),
        },
        body: mentionBody,
      });
      expect(mentionRes.status).toBe(200);
      await runtime.waitForIdle();
      expect(
        slackMock.postedMessages.some(
          (m) =>
            m.channel === "C_OPS" && m.text.includes("summarize margin delta"),
        ),
      ).toBe(true);

      const interactionForm = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          trigger_id: "trig-daemon-1",
          user: { id: "U_LEAD" },
          channel: { id: "C_ENG" },
          response_url: "https://hooks.slack.com/actions/T1/B1/daemon-approve",
          actions: [{ action_id: "hooman_approve:apr-42", value: "apr-42" }],
        }),
      }).toString();
      const ixRes = await fetch(`${slackBase}/slack/interactions`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...signSlackRequest(interactionForm),
        },
        body: interactionForm,
      });
      expect(ixRes.status).toBe(200);
      await runtime.waitForIdle();
      expect(decidedApprovals).toHaveLength(1);
      expect(decidedApprovals[0]).toMatchObject({
        approvalId: "apr-42",
        decision: "approved",
        actor: "lead@acme.com",
      });
      expect(slackMock.responseUrlPosts).toHaveLength(1);

      // 5) Per-profile dailyBudgetUsd circuit-breaking via Slice 1 ExecutionLedger
      const promptsBeforeBudgetHalt = fakeAcp.prompts.length;
      const ledger = new ExecutionLedger(ledgerPath);
      try {
        ledger.record({
          profileId: "ops-readonly",
          actor: "ops@acme.com",
          eventType: "usage",
          inputTokens: 50_000,
          outputTokens: 10_000,
          costUsd: 2.25, // Exceeds ops-readonly's $2.00 dailyBudgetUsd
        });
      } finally {
        ledger.close();
      }

      // Turn for ops-readonly MUST be circuit-broken before calling acpClient.prompt!
      fakeChannels.emitChannelMessage({
        prompt: "Run another ops query after budget cap",
        attachments: [],
        meta: {
          subscription: { server: "slack-mcp", channel: "C_OPS" },
          user: "ops@acme.com",
          session: "post-budget",
        },
      });
      await runtime.waitForIdle();
      expect(fakeAcp.prompts.length).toBe(promptsBeforeBudgetHalt);

      const verifyLedger = new ExecutionLedger(ledgerPath);
      try {
        const halts = verifyLedger.query({
          profileId: "ops-readonly",
          eventType: "budget_halt",
        });
        expect(halts).toHaveLength(1);
      } finally {
        verifyLedger.close();
      }

      // Meanwhile eng-agent ($0 / $10.00) is unaffected and still executes!
      fakeChannels.emitChannelMessage({
        prompt: "Eng turn still within its own $10 budget",
        attachments: [],
        meta: {
          subscription: { server: "slack-mcp", channel: "C_ENG" },
          user: "lead@acme.com",
          session: "eng-still-ok",
        },
      });
      await runtime.waitForIdle();
      expect(fakeAcp.prompts.length).toBe(promptsBeforeBudgetHalt + 1);
    } finally {
      abortController.abort();
      await daemonPromise;
      if (prevHome === undefined) {
        delete process.env.HOOMAN_HOME;
      } else {
        process.env.HOOMAN_HOME = prevHome;
      }
    }
  });

  it("verifies Slack @river HMAC & replay window, acks in <100ms while a 550ms+ turn runs in background, and deduplicates X-Slack-Retry-Num retries", async () => {
    const dir = makeTempDir("hooman-river-fast-ack-");
    writePeopleDirectory(dir);

    // HMAC + 5-minute replay check + user TTL cache unit checks
    const sampleBody = JSON.stringify({
      type: "url_verification",
      challenge: "chk-123",
    });
    const nowSec = 1_750_000_000;
    const validSig = `v0=${createHmac("sha256", SIGNING_SECRET)
      .update(`v0:${nowSec}:${sampleBody}`)
      .digest("hex")}`;
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: nowSec,
        rawBody: sampleBody,
        signature: validSig,
        nowSec: nowSec + 299,
      }),
    ).toBe(true);
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: nowSec,
        rawBody: sampleBody,
        signature: validSig,
        nowSec: nowSec + 301,
      }),
    ).toBe(false);
    expect(
      verifySlackSignature({
        signingSecret: "wrong",
        timestamp: nowSec,
        rawBody: sampleBody,
        signature: validSig,
        nowSec,
      }),
    ).toBe(false);

    const mock = createMockSlackFetch({
      U_OPS: { email: "Ops@Acme.com", displayName: "Ops" },
      U_BOB: { email: "bob@acme.com", displayName: "Bob" },
      U_LEAD: { email: "lead@acme.com", displayName: "Lead" },
    });

    const u1 = await resolveSlackUserEmail("U_OPS", BOT_TOKEN, mock.fetchImpl, {
      ttlMs: 10_000,
      nowMs: 1_000,
    });
    const u2 = await resolveSlackUserEmail("U_OPS", BOT_TOKEN, mock.fetchImpl, {
      ttlMs: 10_000,
      nowMs: 5_000,
    });
    expect(u1.email).toBe("ops@acme.com");
    expect(u2.email).toBe("ops@acme.com");
    expect(mock.userInfoCalls).toHaveLength(1);

    // Block Kit card builders
    const pendingCard = buildApprovalBlocks({
      id: "apr-99",
      title: "Send overdue invoice chase",
      summary: "Send dunning email to Acme Corp ($4,200)",
      status: "pending",
      toolName: "gmail_send",
      actor: "ops@acme.com",
    });
    const actionsBlock = pendingCard.find((b) => b.type === "actions");
    expect(actionsBlock).toBeDefined();
    if (actionsBlock?.type === "actions") {
      expect(actionsBlock.elements.map((el) => el.action_id)).toEqual([
        "hooman_approve:apr-99",
        "hooman_reject:apr-99",
      ]);
      expect(actionsBlock.elements.map((el) => el.text.text)).toEqual([
        "Approve",
        "Reject",
      ]);
    }
    expect(
      buildGroundedReplyBlocks("Answer text", [
        {
          id: "rec-1",
          slug: "doc:sla",
          title: "Support SLA",
          type: "doc",
          scope: "org",
          authority: "owner",
          status: "confirmed",
          source: "sla.md",
          updatedAt: "2026-12-14T00:00:00.000Z",
        },
      ]).some((b) => b.type === "actions"),
    ).toBe(true);

    const profiles: DaemonProfile[] = [
      {
        id: "workshop",
        mode: "report-only",
        isolation: "shared",
        channelPolicy: {
          allowedChannels: ["C_WORKSHOP"],
          blockedChannels: ["C_SECRET"],
          allowDms: false,
          redirectMessage: "Please ask @river in #ai-workshop.",
        },
      },
    ];

    let turnInvocations = 0;
    let turnFinished = false;
    const capturedTurns: SlackRiverTurnInput[] = [];
    const capturedDecisions: SlackApprovalDecisionInput[] = [];

    const srv = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      profiles,
      fetchImpl: mock.fetchImpl,
      onMention: async (input) => {
        turnInvocations += 1;
        capturedTurns.push(input);
        await new Promise((r) => setTimeout(r, 550));
        turnFinished = true;
        return `Completed slow analysis for: ${input.prompt}`;
      },
      onApprovalDecision: async (input) => {
        capturedDecisions.push(input);
        await new Promise((r) => setTimeout(r, 500));
        return {
          ok: true,
          title: "Send overdue invoice chase",
          text: `${input.approved ? "Approved" : "Rejected"} invoice chase (${input.actor})`,
        };
      },
    });

    const bound = await srv.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      // Warm TCP connection via url_verification challenge
      const challengeBody = JSON.stringify({
        type: "url_verification",
        challenge: "river-challenge-ok",
      });
      const challengeRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(challengeBody),
        },
        body: challengeBody,
      });
      expect(challengeRes.status).toBe(200);
      expect(await challengeRes.json()).toEqual({
        challenge: "river-challenge-ok",
      });

      // 1) Slow 550ms+ turn MUST ack HTTP 200 in <100ms BEFORE turn finishes!
      const eventBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_SLOW_1",
        event: {
          type: "app_mention",
          user: "U_OPS",
          channel: "C_WORKSHOP",
          text: "<@U_RIVER> run deep Q4 churn breakdown",
          ts: "1700000500.0001",
          thread_ts: "1700000500.0001",
        },
      });
      const startMs = performance.now();
      const eventRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(eventBody),
        },
        body: eventBody,
      });
      const ackElapsedMs = performance.now() - startMs;

      expect(eventRes.status).toBe(200);
      expect(ackElapsedMs).toBeLessThan(100);
      expect(turnFinished).toBe(false);
      expect(await eventRes.json()).toMatchObject({
        ok: true,
        accepted: true,
        profileId: "workshop",
      });

      // 2) Slack retry (`X-Slack-Retry-Num: 1`) arriving while 550ms turn is STILL running
      const retryRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-slack-retry-num": "1",
          "x-slack-retry-reason": "http_timeout",
          ...signSlackRequest(eventBody),
        },
        body: eventBody,
      });
      expect(retryRes.status).toBe(200);
      expect(await retryRes.json()).toMatchObject({
        ok: true,
        duplicate: true,
        retryNum: 1,
      });

      // Now let the 550ms background turn finish and verify single execution + chat.postMessage
      await srv.waitForIdle();
      expect(turnFinished).toBe(true);
      expect(turnInvocations).toBe(1);
      expect(capturedTurns[0]?.actor).toBe("ops@acme.com");
      expect(mock.postedMessages).toHaveLength(1);
      expect(mock.postedMessages[0]).toMatchObject({
        channel: "C_WORKSHOP",
        thread_ts: "1700000500.0001",
        text: "Completed slow analysis for: run deep Q4 churn breakdown",
      });

      // 3) DM & blocked channel policy enforcement
      const dmBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_DM_BLOCK_1",
        event: {
          type: "message",
          channel_type: "im",
          user: "U_OPS",
          channel: "D_PRIVATE_1",
          text: "secret dm query",
          ts: "1700000600.0001",
        },
      });
      const dmRes = await fetch(`${base}/slack/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signSlackRequest(dmBody),
        },
        body: dmBody,
      });
      expect(dmRes.status).toBe(200);
      expect(await dmRes.json()).toMatchObject({
        ok: true,
        blocked: true,
      });
      await srv.waitForIdle();
      expect(turnInvocations).toBe(1);
      expect(
        mock.postedMessages.some(
          (m) =>
            m.channel === "D_PRIVATE_1" &&
            m.text === "Please ask @river in #ai-workshop.",
        ),
      ).toBe(true);

      // 4) Interactive Approve / Reject callbacks in <100ms + RBAC check
      // Viewer Bob cannot approve -> acked <100ms, ephemeral denial posted to response_url
      const bobForm = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          trigger_id: "trig-bob-1",
          user: { id: "U_BOB" },
          response_url: "https://hooks.slack.com/actions/T1/B1/bob-denied",
          actions: [{ action_id: "hooman_approve:apr-99", value: "apr-99" }],
        }),
      }).toString();
      const bobRes = await fetch(`${base}/slack/interactions`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...signSlackRequest(bobForm),
        },
        body: bobForm,
      });
      expect(bobRes.status).toBe(200);
      await srv.waitForIdle();
      expect(capturedDecisions).toHaveLength(0);
      expect(
        mock.responseUrlPosts.some(
          (p) =>
            p.url.endsWith("/bob-denied") &&
            String(p.body.text).includes("Permission denied"),
        ),
      ).toBe(true);

      // Approver Lead clicks Reject on 500ms async handler -> acked in <100ms, updated via response_url
      const leadForm = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          trigger_id: "trig-lead-1",
          user: { id: "U_LEAD" },
          response_url: "https://hooks.slack.com/actions/T1/B1/lead-reject",
          actions: [{ action_id: "hooman_reject:apr-99", value: "apr-99" }],
        }),
      }).toString();
      const ixStart = performance.now();
      const leadRes = await fetch(`${base}/slack/interactions`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...signSlackRequest(leadForm),
        },
        body: leadForm,
      });
      const ixElapsed = performance.now() - ixStart;
      expect(leadRes.status).toBe(200);
      expect(ixElapsed).toBeLessThan(100);

      await srv.waitForIdle();
      expect(capturedDecisions).toHaveLength(1);
      expect(capturedDecisions[0]).toMatchObject({
        approvalId: "apr-99",
        decision: "rejected",
        approved: false,
        actor: "lead@acme.com",
      });
      expect(
        mock.responseUrlPosts.some(
          (p) =>
            p.url.endsWith("/lead-reject") &&
            String(p.body.text).includes("Rejected invoice chase"),
        ),
      ).toBe(true);
    } finally {
      await srv.close();
    }

    // 5) Missing `onApprovalDecision` posts a clear Slack error via response_url instead of hanging
    const unconfiguredMock = createMockSlackFetch({
      U_LEAD: { email: "lead@acme.com", displayName: "Lead" },
    });
    const unconfiguredSrv = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: dir,
      profiles,
      fetchImpl: unconfiguredMock.fetchImpl,
    });
    const bound2 = await unconfiguredSrv.start();
    try {
      const formBody = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          trigger_id: "trig-unconf-1",
          user: { id: "U_LEAD" },
          response_url: "https://hooks.slack.com/actions/T1/B1/unconfigured",
          actions: [{ action_id: "hooman_approve:apr-100", value: "apr-100" }],
        }),
      }).toString();
      const res = await fetch(
        `http://${bound2.host}:${bound2.port}/slack/interactions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...signSlackRequest(formBody),
          },
          body: formBody,
        },
      );
      expect(res.status).toBe(200);
      await unconfiguredSrv.waitForIdle();
      expect(unconfiguredMock.responseUrlPosts).toHaveLength(1);
      expect(String(unconfiguredMock.responseUrlPosts[0]?.body.text)).toContain(
        "not configured",
      );
    } finally {
      await unconfiguredSrv.close();
    }
  });

  it("enforces CLI override precedence, refuses worktree turns in non-git cwds, fail-closes unset webhook secretEnv, and ACL-gates Slack Flag wrong", async () => {
    // 1) Daemon in a non-git directory with a `worktree`-isolated profile MUST refuse rather than mutating main cwd,
    //    while a `shared` profile honors `cliOverrides` precedence over `profile.mode` / `profile.model`.
    const nonGitCwd = makeTempDir("hooman-daemon-nongit-");
    const homeDir = makeTempDir("hooman-daemon-home2-");
    const prevHome = process.env.HOOMAN_HOME;
    process.env.HOOMAN_HOME = homeDir;

    const fakeAcp = createFakeAcpClient();
    const fakeChannels = createFakeChannelManager();
    const registry = new DaemonSessionRegistry({
      maxActiveSessions: 2,
      idleTimeoutMs: 0,
      onClose: async () => {},
    });
    const mcpServer: DaemonMcpProxyServer = {
      type: "http",
      name: "hooman-mcproxy",
      url: "http://127.0.0.1:0/mcp",
      headers: [],
    };

    const abortController = new AbortController();
    let runtime!: DaemonRuntimeHandle;
    const ready = new Promise<void>((r) => {
      void runDaemon({
        manager: fakeChannels.manager,
        acpClient: fakeAcp.acpClient,
        registry,
        mcpServer,
        cwd: nonGitCwd,
        cliOverrides: { mode: "plan", model: "override-model-x" },
        profiles: [
          {
            id: "wt-must-refuse",
            mode: "agent",
            model: "profile-model",
            isolation: "worktree",
            channelPolicy: { allowedChannels: ["C_WT"] },
          },
          {
            id: "shared-overridden",
            mode: "report-only",
            model: "profile-model",
            isolation: "shared",
            channelPolicy: { allowedChannels: ["C_SHARED"] },
          },
        ],
        ledgerDbPath: join(homeDir, "ledger2.sqlite"),
        signal: abortController.signal,
        onReady: (rt) => {
          runtime = rt;
          r();
        },
      });
    });

    try {
      await ready;

      // Worktree-isolated profile in non-git cwd refuses session setup (0 sessions, 0 leaked slots)
      fakeChannels.emitChannelMessage({
        prompt: "Attempt mutating turn without git repo",
        attachments: [],
        meta: {
          subscription: { server: "slack-mcp", channel: "C_WT" },
          session: "s1",
        },
      });
      await runtime.waitForIdle();
      expect(fakeAcp.newSessions).toHaveLength(0);
      expect(fakeAcp.prompts).toHaveLength(0);
      expect(registry.poolStats().active).toBe(0);

      // Shared profile succeeds and applies CLI overrides (`plan`, `override-model-x`) over profile settings
      fakeChannels.emitChannelMessage({
        prompt: "Plan architecture",
        attachments: [],
        meta: {
          subscription: { server: "slack-mcp", channel: "C_SHARED" },
          session: "s2",
        },
      });
      await runtime.waitForIdle();
      expect(fakeAcp.newSessions).toHaveLength(1);
      expect(fakeAcp.modeCalls[0]).toEqual({
        sessionId: fakeAcp.newSessions[0]!.sessionId,
        modeId: "plan",
      });
      expect(fakeAcp.configCalls[0]).toEqual({
        sessionId: fakeAcp.newSessions[0]!.sessionId,
        configId: "model",
        value: "override-model-x",
      });
    } finally {
      abortController.abort();
      if (prevHome === undefined) {
        delete process.env.HOOMAN_HOME;
      } else {
        process.env.HOOMAN_HOME = prevHome;
      }
    }

    // 2) Webhook server fail-closes when `secretEnv` is configured but missing from process.env,
    //    and allows open localhost triggers when neither `secret` nor `secretEnv` is configured.
    delete process.env.HOOMAN_TEST_UNSET_WEBHOOK_SECRET;
    expect(verifyHmacSignature("{}", "sec", undefined)).toBe(false);

    const whReceived: string[] = [];
    const whSrv = createWebhookServer({
      routes: [
        {
          id: "closed",
          path: "/webhooks/closed",
          secretEnv: "HOOMAN_TEST_UNSET_WEBHOOK_SECRET",
        },
        {
          id: "local-open",
          path: "/webhooks/local-open",
        },
      ],
      onEvent: ({ path }) => {
        whReceived.push(path);
      },
    });
    const whBound = await whSrv.start();
    try {
      const closedRes = await fetch(
        `http://${whBound.host}:${whBound.port}/webhooks/closed`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ping: true }),
        },
      );
      expect(closedRes.status).toBe(401);

      const openRes = await fetch(
        `http://${whBound.host}:${whBound.port}/webhooks/local-open`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ping: true }),
        },
      );
      expect(openRes.status).toBe(202);
      expect(whReceived).toEqual(["/webhooks/local-open"]);
    } finally {
      await whSrv.close();
    }

    // 3) Slack `hooman_flag_wrong:<id>` enforces KnowledgeStore viewer ACLs in background
    const kDir = makeTempDir("hooman-river-knowledge-");
    writePeopleDirectory(kDir);
    const kDbPath = join(kDir, "knowledge.sqlite");
    const store = new KnowledgeStore(kDbPath);
    let restrictedId = "";
    let publicId = "";
    try {
      publicId = store.upsertRecord({
        slug: "decision:public-sla",
        title: "Public Support SLA",
        type: "decision",
        scope: "org",
        authority: "owner",
        status: "confirmed",
        source: "handbook.md",
        compiledTruth: "Standard SLA is 4 hours.",
        visibility: "org",
      }).id;
      restrictedId = store.upsertRecord({
        slug: "decision:exec-comp",
        title: "Executive Compensation Plan",
        type: "decision",
        scope: "org",
        authority: "owner",
        status: "confirmed",
        source: "board.md",
        compiledTruth: "Confidential board schedule.",
        visibility: "restricted",
        allowedActors: ["admin@acme.com"],
      }).id;
    } finally {
      store.close();
    }

    const kMock = createMockSlackFetch({
      U_BOB: { email: "bob@acme.com", displayName: "Bob" },
    });
    const kSrv = createSlackRiverServer({
      signingSecret: SIGNING_SECRET,
      botToken: BOT_TOKEN,
      cwd: kDir,
      knowledgeDb: kDbPath,
      profiles: [],
      fetchImpl: kMock.fetchImpl,
    });
    const kBound = await kSrv.start();
    try {
      // Viewer Bob cannot flag restricted admin-only record
      const unauthBody = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          trigger_id: "trig-flag-denied",
          user: { id: "U_BOB" },
          response_url: "https://hooks.slack.com/actions/T1/B1/flag-denied",
          actions: [
            {
              action_id: `hooman_flag_wrong:${restrictedId}`,
              value: restrictedId,
            },
          ],
        }),
      }).toString();
      const unauthRes = await fetch(
        `http://${kBound.host}:${kBound.port}/slack/interactions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...signSlackRequest(unauthBody),
          },
          body: unauthBody,
        },
      );
      expect(unauthRes.status).toBe(200);

      // Viewer Bob CAN flag org-visible record
      const okFlagBody = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          trigger_id: "trig-flag-ok",
          user: { id: "U_BOB" },
          response_url: "https://hooks.slack.com/actions/T1/B1/flag-ok",
          actions: [
            { action_id: `hooman_flag_wrong:${publicId}`, value: publicId },
          ],
        }),
      }).toString();
      const okFlagRes = await fetch(
        `http://${kBound.host}:${kBound.port}/slack/interactions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...signSlackRequest(okFlagBody),
          },
          body: okFlagBody,
        },
      );
      expect(okFlagRes.status).toBe(200);
      await kSrv.waitForIdle();

      const verifyStore = new KnowledgeStore(kDbPath);
      try {
        expect(
          verifyStore.getRecord(restrictedId, {
            actor: "admin@acme.com",
            isAdmin: true,
          })?.status,
        ).toBe("confirmed");
        expect(verifyStore.getRecord(publicId)?.status).toBe("candidate");
      } finally {
        verifyStore.close();
      }
    } finally {
      await kSrv.close();
    }
  });
});
