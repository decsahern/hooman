import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KnowledgeStore } from "../src/core/knowledge/index.js";
import {
  BUILT_IN_SYNC_ADAPTERS,
  buildMcpSyncRecordId,
  clearPendingOAuthFlows,
  completeOAuthCallback,
  harvestMcpSources,
  listOAuthProviderStatuses,
  loadMcpSyncSources,
  McpKnowledgeHarvester,
  OAUTH_PROVIDERS,
  refreshOAuthToken,
  resolveZendeskBaseUrl,
  startOAuthFlow,
  SyncEngine,
  type SyncKnowledgeRecordInput,
} from "../src/core/sync/index.js";

const tempDirs: string[] = [];
const activeServers: Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      res.statusCode = 500;
      res.end(String(err));
    });
  });
  activeServers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

afterEach(async () => {
  clearPendingOAuthFlows();
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("OAuth upgrades for Slack & Zendesk", () => {
  it("expands Slack default scopes to cover public/private channels, group & 1:1 DMs, and user emails", () => {
    expect(OAUTH_PROVIDERS.slack.defaultScopes).toEqual([
      "channels:read",
      "channels:history",
      "groups:read",
      "groups:history",
      "im:read",
      "im:history",
      "mpim:read",
      "mpim:history",
      "users:read",
      "users:read.email",
    ]);
  });

  it("registers Zendesk OAuth provider, resolves subdomain/API overrides, and runs PKCE flow safely", async () => {
    expect(OAUTH_PROVIDERS.zendesk.clientIdEnv).toBe(
      "HOOMAN_OAUTH_ZENDESK_CLIENT_ID",
    );
    expect(OAUTH_PROVIDERS.zendesk.clientSecretEnv).toBe(
      "HOOMAN_OAUTH_ZENDESK_CLIENT_SECRET",
    );
    expect(OAUTH_PROVIDERS.zendesk.subdomainEnv).toBe(
      "HOOMAN_ZENDESK_SUBDOMAIN",
    );
    expect(BUILT_IN_SYNC_ADAPTERS.some((a) => a.id === "zendesk-tickets")).toBe(
      true,
    );

    expect(
      resolveZendeskBaseUrl({ env: { HOOMAN_ZENDESK_SUBDOMAIN: "AcmeHelp" } }),
    ).toBe("https://acmehelp.zendesk.com");
    expect(
      resolveZendeskBaseUrl({
        env: { HOOMAN_ZENDESK_SUBDOMAIN: "https://acmehelp.zendesk.com/" },
      }),
    ).toBe("https://acmehelp.zendesk.com");
    expect(() =>
      resolveZendeskBaseUrl({
        env: { HOOMAN_ZENDESK_SUBDOMAIN: "bad/host@x" },
      }),
    ).toThrow(/Invalid Zendesk subdomain/i);

    const seenGrants: string[] = [];
    const { baseUrl } = await startMockServer(async (req, res) => {
      if (req.url === "/oauth/tokens" && req.method === "POST") {
        const params = new URLSearchParams(await readRequestBody(req));
        seenGrants.push(params.get("grant_type") ?? "");
        res.setHeader("content-type", "application/json");
        if (params.get("grant_type") === "authorization_code") {
          res.end(
            JSON.stringify({
              access_token: "zd-access-secret-1",
              refresh_token: "zd-refresh-secret-1",
              token_type: "bearer",
              expires_in: 3600,
              scope: "read tickets:read",
            }),
          );
          return;
        }
        if (params.get("grant_type") === "refresh_token") {
          res.end(
            JSON.stringify({
              access_token: "zd-access-secret-2",
              token_type: "bearer",
              expires_in: 7200,
            }),
          );
          return;
        }
      }
      res.statusCode = 404;
      res.end("not found");
    });

    const dir = makeTempDir("hooman-zd-oauth-");
    const vaultPath = join(dir, "oauth-tokens.json");
    const env: NodeJS.ProcessEnv = {
      HOOMAN_OAUTH_ZENDESK_CLIENT_ID: "zd-client-1",
      HOOMAN_OAUTH_ZENDESK_CLIENT_SECRET: "zd-client-secret-top",
      HOOMAN_ZENDESK_API_BASE_URL: baseUrl,
    };

    const started = startOAuthFlow({
      providerId: "zendesk",
      redirectUri: "http://127.0.0.1:4311/api/sync/oauth/callback",
      env,
    });
    expect(started.authorizationUrl).toContain(
      `${baseUrl}/oauth/authorizations/new`,
    );

    const token = await completeOAuthCallback({
      state: started.state,
      code: "zd-code-1",
      vaultPath,
      env,
    });
    expect(token.accessToken).toBe("zd-access-secret-1");
    expect(token.refreshToken).toBe("zd-refresh-secret-1");

    const refreshed = await refreshOAuthToken({
      providerId: "zendesk",
      vaultPath,
      env,
    });
    expect(refreshed.accessToken).toBe("zd-access-secret-2");
    expect(seenGrants).toEqual(["authorization_code", "refresh_token"]);

    const statuses = listOAuthProviderStatuses({ vaultPath, env });
    const zdStatus = statuses.find((s) => s.providerId === "zendesk");
    expect(zdStatus?.configured).toBe(true);
    expect(zdStatus?.connected).toBe(true);
    expect(JSON.stringify(statuses)).not.toContain("zd-access-secret-2");
    expect(JSON.stringify(statuses)).not.toContain("zd-client-secret-top");
  });
});

describe("Full Slack Ingestion (public, private, mpim, im + member ACLs + threads)", () => {
  it("syncs all 4 Slack conversation types, enforces exact participant ACLs, and ingests thread replies", async () => {
    const requestedTypes: string[] = [];
    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("content-type", "application/json");

      if (url.pathname === "/conversations.list") {
        requestedTypes.push(url.searchParams.get("types") ?? "");
        res.end(
          JSON.stringify({
            ok: true,
            channels: [
              {
                id: "C_PUB",
                name: "general",
                is_private: false,
                is_im: false,
                is_mpim: false,
              },
              {
                id: "G_PRIV",
                name: "security-incidents",
                is_private: true,
                is_im: false,
                is_mpim: false,
              },
              {
                id: "G_MPIM",
                name: "mpdm-alice--bob--carol-1",
                is_private: true,
                is_im: false,
                is_mpim: true,
              },
              {
                id: "D_IM",
                is_im: true,
                is_private: true,
                user: "U_BOB",
              },
            ],
            response_metadata: { next_cursor: "slack-next-page" },
          }),
        );
        return;
      }

      if (url.pathname === "/users.list") {
        res.end(
          JSON.stringify({
            ok: true,
            members: [
              {
                id: "U_ALICE",
                name: "alice",
                profile: {
                  display_name: "Alice Smith",
                  email: "Alice@Example.com",
                },
              },
              {
                id: "U_BOB",
                name: "bob",
                profile: {
                  display_name: "Bob Jones",
                  email: "bob@example.com",
                },
              },
              {
                id: "U_CAROL",
                name: "carol",
                profile: {
                  display_name: "Carol Wu",
                  email: "carol@example.com",
                },
              },
              {
                id: "U_DAVE",
                name: "dave",
                profile: {
                  display_name: "Dave Outsider",
                  email: "dave@example.com",
                },
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/conversations.members") {
        const ch = url.searchParams.get("channel");
        if (ch === "G_PRIV") {
          res.end(
            JSON.stringify({ ok: true, members: ["U_ALICE", "U_CAROL"] }),
          );
          return;
        }
        if (ch === "G_MPIM") {
          res.end(
            JSON.stringify({
              ok: true,
              members: ["U_ALICE", "U_BOB", "U_CAROL"],
            }),
          );
          return;
        }
        if (ch === "D_IM") {
          res.end(JSON.stringify({ ok: true, members: ["U_ALICE", "U_BOB"] }));
          return;
        }
        res.end(JSON.stringify({ ok: false, error: "channel_not_found" }));
        return;
      }

      if (url.pathname === "/conversations.history") {
        const ch = url.searchParams.get("channel");
        if (ch === "C_PUB") {
          res.end(
            JSON.stringify({
              ok: true,
              messages: [
                {
                  ts: "1765270100.000100",
                  user: "U_ALICE",
                  text: "Quarterly town hall is Friday at 2pm.",
                  reply_count: 2,
                },
              ],
            }),
          );
          return;
        }
        if (ch === "G_PRIV") {
          res.end(
            JSON.stringify({
              ok: true,
              messages: [
                {
                  ts: "1765270200.000200",
                  user: "U_CAROL",
                  text: "Rotate staging webhook keys after audit.",
                  reply_count: 1,
                },
              ],
            }),
          );
          return;
        }
        if (ch === "G_MPIM") {
          res.end(
            JSON.stringify({
              ok: true,
              messages: [
                {
                  ts: "1765270300.000300",
                  user: "U_BOB",
                  text: "Launch checklist aligned for Tuesday.",
                },
              ],
            }),
          );
          return;
        }
        if (ch === "D_IM") {
          res.end(
            JSON.stringify({
              ok: true,
              messages: [
                {
                  ts: "1765270400.000400",
                  user: "U_BOB",
                  text: "Private 1:1 compensation review notes.",
                },
              ],
            }),
          );
          return;
        }
      }

      if (url.pathname === "/conversations.replies") {
        const ch = url.searchParams.get("channel");
        const ts = url.searchParams.get("ts");
        if (ch === "C_PUB" && ts === "1765270100.000100") {
          res.end(
            JSON.stringify({
              ok: true,
              messages: [
                {
                  ts: "1765270100.000100",
                  user: "U_ALICE",
                  text: "Quarterly town hall is Friday at 2pm.",
                },
                {
                  ts: "1765270105.000101",
                  user: "U_BOB",
                  text: "Will slides be recorded?",
                },
                {
                  ts: "1765270110.000102",
                  user: "U_ALICE",
                  text: "Yes, recording will be posted in #general.",
                },
              ],
            }),
          );
          return;
        }
        if (ch === "G_PRIV" && ts === "1765270200.000200") {
          // Simulate replies unavailable on this channel to verify graceful skip
          res.statusCode = 403;
          res.end(JSON.stringify({ ok: false, error: "missing_scope" }));
          return;
        }
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    });

    const dir = makeTempDir("hooman-slack-full-");
    const statePath = join(dir, ".hooman", "sync-state.json");
    const vaultPath = join(dir, "oauth-tokens.json");
    const upserts: SyncKnowledgeRecordInput[] = [];
    const store = new KnowledgeStore(":memory:");

    try {
      const engine = new SyncEngine({
        store: {
          upsertRecord(input) {
            upserts.push(input);
            return store.upsertRecord(input);
          },
        },
        statePath,
        vaultPath,
      });

      const run = await engine.syncConnector("slack-channels", {
        token: "xoxb-mock-token",
        apiBaseUrl: baseUrl,
      });
      expect(run.ok).toBe(true);
      expect(run.itemsSynced).toBe(4);
      expect(run.cursor).toBe("slack-next-page");
      expect(requestedTypes).toEqual([
        "public_channel,private_channel,mpim,im",
      ]);

      // 1. Public channel: visibility=org, includes thread replies and tags
      const pubRecord = upserts.find(
        (u) => u.id === "sync:slack-channels:C_PUB:1765270100.000100",
      );
      expect(pubRecord?.visibility).toBe("org");
      expect(pubRecord?.allowedActors).toBeUndefined();
      expect(pubRecord?.tags).toEqual(
        expect.arrayContaining(["slack", "slack:public", "slack:thread"]),
      );
      expect(pubRecord?.compiledTruth).toContain("Thread replies:");
      expect(pubRecord?.compiledTruth).toContain("Will slides be recorded?");
      expect(pubRecord?.compiledTruth).toContain(
        "Yes, recording will be posted in #general.",
      );

      // 2. Private channel: visibility=restricted, exact members [alice, carol] (both ID + email)
      const privRecord = upserts.find(
        (u) => u.id === "sync:slack-channels:G_PRIV:1765270200.000200",
      );
      expect(privRecord?.visibility).toBe("restricted");
      expect(privRecord?.tags).toEqual(
        expect.arrayContaining(["slack", "slack:private"]),
      );
      expect(privRecord?.allowedActors).toEqual([
        "u_alice",
        "alice@example.com",
        "u_carol",
        "carol@example.com",
      ]);

      // 3. Group DM (mpim): visibility=restricted, exact members [alice, bob, carol]
      const mpimRecord = upserts.find(
        (u) => u.id === "sync:slack-channels:G_MPIM:1765270300.000300",
      );
      expect(mpimRecord?.visibility).toBe("restricted");
      expect(mpimRecord?.tags).toEqual(
        expect.arrayContaining(["slack", "slack:mpim"]),
      );
      expect(mpimRecord?.allowedActors).toEqual([
        "u_alice",
        "alice@example.com",
        "u_bob",
        "bob@example.com",
        "u_carol",
        "carol@example.com",
      ]);

      // 4. 1:1 DM (im): visibility=restricted, exact participants [alice, bob]
      const dmRecord = upserts.find(
        (u) => u.id === "sync:slack-channels:D_IM:1765270400.000400",
      );
      expect(dmRecord?.visibility).toBe("restricted");
      expect(dmRecord?.tags).toEqual(
        expect.arrayContaining(["slack", "slack:dm"]),
      );
      expect(dmRecord?.allowedActors).toEqual([
        "u_alice",
        "alice@example.com",
        "u_bob",
        "bob@example.com",
      ]);

      // End-to-end ACL enforcement in KnowledgeStore:
      // Dave (non-participant) can ONLY see the public channel, never private/mpim/DM!
      const daveVisible = store.listRecords({
        limit: 50,
        viewer: { actor: "dave@example.com", role: "member" },
      });
      expect(daveVisible.map((r) => r.id)).toEqual([
        "sync:slack-channels:C_PUB:1765270100.000100",
      ]);

      // Carol can see public + private + mpim, but NEVER Alice/Bob's 1:1 DM!
      const carolVisible = store.listRecords({
        limit: 50,
        viewer: { actor: "carol@example.com", role: "member" },
      });
      expect(carolVisible.map((r) => r.id).sort()).toEqual([
        "sync:slack-channels:C_PUB:1765270100.000100",
        "sync:slack-channels:G_MPIM:1765270300.000300",
        "sync:slack-channels:G_PRIV:1765270200.000200",
      ]);

      // Bob can see public + mpim + 1:1 DM (even when matched by Slack user ID), never G_PRIV!
      const bobVisible = store.listRecords({
        limit: 50,
        viewer: { actor: "U_BOB", role: "member" },
      });
      expect(bobVisible.map((r) => r.id).sort()).toEqual([
        "sync:slack-channels:C_PUB:1765270100.000100",
        "sync:slack-channels:D_IM:1765270400.000400",
        "sync:slack-channels:G_MPIM:1765270300.000300",
      ]);

      // Configurable slack.types override works cleanly
      await engine.syncConnector("slack-channels", {
        token: "xoxb-mock-token",
        apiBaseUrl: baseUrl,
        resetCursor: true,
        slack: { types: ["public_channel", "im"] },
      });
      expect(requestedTypes[1]).toBe("public_channel,im");
    } finally {
      store.close();
    }
  });
});

describe("Zendesk Tickets Adapter", () => {
  it("syncs incremental tickets with comments, sideloaded requester/org metadata, cursors, and ACL rules", async () => {
    const seenPaths: string[] = [];
    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      seenPaths.push(`${url.pathname}${url.search}`);
      res.setHeader("content-type", "application/json");

      if (url.pathname === "/api/v2/incremental/tickets/cursor.json") {
        const cursor = url.searchParams.get("cursor");
        if (!cursor) {
          res.end(
            JSON.stringify({
              tickets: [
                {
                  id: 101,
                  subject: "Production checkout 500 spike",
                  description: "Customers report 500 errors on checkout.",
                  status: "open",
                  priority: "urgent",
                  type: "incident",
                  is_public: false,
                  tags: ["payments", "p1"],
                  requester_id: 501,
                  assignee_id: 601,
                  organization_id: 901,
                  updated_at: "2026-12-09T09:15:00Z",
                },
                {
                  id: 102,
                  subject: "How to export CSV invoices",
                  description: "Where can I download monthly CSV invoices?",
                  status: "solved",
                  priority: "normal",
                  type: "question",
                  is_public: true,
                  tags: ["billing"],
                  requester_id: 502,
                  organization_id: 901,
                  updated_at: "2026-12-09T09:30:00Z",
                },
              ],
              users: [
                {
                  id: 501,
                  name: "Dana Customer",
                  email: "dana@northwind.example",
                },
                { id: 502, name: "Eli Buyer", email: "eli@northwind.example" },
                { id: 601, name: "Support Lead", email: "support@example.com" },
              ],
              organizations: [{ id: 901, name: "Northwind Retail" }],
              after_cursor: "zd-inc-cursor-2",
              end_of_stream: false,
            }),
          );
          return;
        }
        if (cursor === "zd-inc-cursor-2") {
          res.end(
            JSON.stringify({
              tickets: [
                {
                  id: 103,
                  subject: "Account SSO configuration help",
                  description: "Customer requested SAML metadata.",
                  status: "pending",
                  priority: "high",
                  type: "task",
                  is_public: true,
                  tags: ["sso"],
                  requester_id: 501,
                  updated_at: "2026-12-09T10:00:00Z",
                },
              ],
              users: [
                {
                  id: 501,
                  name: "Dana Customer",
                  email: "dana@northwind.example",
                },
                { id: 601, name: "Support Lead", email: "support@example.com" },
              ],
              after_cursor: "zd-inc-cursor-3",
              end_of_stream: true,
            }),
          );
          return;
        }
      }

      if (url.pathname === "/api/v2/tickets/101/comments.json") {
        res.end(
          JSON.stringify({
            comments: [
              {
                id: 1,
                author_id: 601,
                public: false,
                plain_body: "Rolled back payment worker v2.4.1.",
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/api/v2/tickets/102/comments.json") {
        res.end(
          JSON.stringify({
            comments: [
              {
                id: 2,
                author_id: 601,
                public: true,
                plain_body: "Use Billing -> Statements -> Export CSV.",
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/api/v2/tickets/103/comments.json") {
        // Ticket 103 has is_public=true BUT an internal agent note -> must stay role-restricted!
        res.end(
          JSON.stringify({
            comments: [
              {
                id: 3,
                author_id: 601,
                public: false,
                plain_body:
                  "Internal escalation: verify enterprise entitlement.",
              },
            ],
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const dir = makeTempDir("hooman-zd-sync-");
    const statePath = join(dir, ".hooman", "sync-state.json");
    const vaultPath = join(dir, "oauth-tokens.json");
    const upserts: SyncKnowledgeRecordInput[] = [];
    const store = new KnowledgeStore(":memory:");

    try {
      const engine = new SyncEngine({
        store: {
          upsertRecord(input) {
            upserts.push(input);
            return store.upsertRecord(input);
          },
        },
        statePath,
        vaultPath,
      });

      const run1 = await engine.syncConnector("zendesk-tickets", {
        token: "zd-bearer-token",
        apiBaseUrl: baseUrl,
      });
      expect(run1.ok).toBe(true);
      expect(run1.itemsSynced).toBe(2);
      expect(run1.cursor).toBe("zd-inc-cursor-2");

      // Ticket 101: incident -> entityType=project, role-restricted, includes internal comment + org/requester metadata
      const t101 = upserts.find(
        (u) => u.id === "sync:zendesk-tickets:ticket:101",
      );
      expect(t101?.type).toBe("project");
      expect(t101?.visibility).toBe("role");
      expect(t101?.allowedRoles).toEqual(["operator", "approver", "admin"]);
      expect(t101?.tags).toEqual(
        expect.arrayContaining([
          "zendesk",
          "support",
          "open",
          "urgent",
          "payments",
          "p1",
        ]),
      );
      expect(t101?.compiledTruth).toContain("Northwind Retail");
      expect(t101?.compiledTruth).toContain(
        "Dana Customer <dana@northwind.example>",
      );
      expect(t101?.compiledTruth).toContain(
        "Rolled back payment worker v2.4.1.",
      );
      expect(t101?.compiledTruth).toContain(`${baseUrl}/agent/tickets/101`);
      expect(t101?.sourceAcl).toMatchObject({
        provider: "zendesk",
        ticketId: "101",
        organizationName: "Northwind Retail",
        hasInternalComments: true,
      });

      // Ticket 102: public question with only public comments -> entityType=note, visibility=org
      const t102 = upserts.find(
        (u) => u.id === "sync:zendesk-tickets:ticket:102",
      );
      expect(t102?.type).toBe("note");
      expect(t102?.visibility).toBe("org");
      expect(t102?.allowedRoles).toBeUndefined();
      expect(t102?.tags).toEqual(
        expect.arrayContaining([
          "zendesk",
          "support",
          "solved",
          "normal",
          "billing",
        ]),
      );

      // Run 2 advances using persisted zd-inc-cursor-2
      const run2 = await engine.syncConnector("zendesk-tickets", {
        token: "zd-bearer-token",
        apiBaseUrl: baseUrl,
      });
      expect(run2.ok).toBe(true);
      expect(run2.itemsSynced).toBe(1);
      expect(run2.cursor).toBe("zd-inc-cursor-3");
      expect(seenPaths.some((p) => p.includes("cursor=zd-inc-cursor-2"))).toBe(
        true,
      );

      // Ticket 103 has internal note despite is_public=true -> must be role-restricted
      const t103 = upserts.find(
        (u) => u.id === "sync:zendesk-tickets:ticket:103",
      );
      expect(t103?.type).toBe("project");
      expect(t103?.visibility).toBe("role");
      expect(t103?.allowedRoles).toEqual(["operator", "approver", "admin"]);
    } finally {
      store.close();
    }
  });

  it("falls back to /api/v2/tickets.json when incremental export returns 404", async () => {
    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("content-type", "application/json");
      if (url.pathname === "/api/v2/tickets.json") {
        res.end(
          JSON.stringify({
            tickets: [
              {
                id: 205,
                subject: "Feature request: webhook retries",
                description: "Add exponential backoff for webhook delivery.",
                status: "new",
                priority: "low",
                is_public: true,
              },
            ],
            meta: { after_cursor: "pg-cursor-2", has_more: true },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const dir = makeTempDir("hooman-zd-fallback-");
    const store = new KnowledgeStore(":memory:");
    try {
      const engine = new SyncEngine({
        store,
        statePath: join(dir, ".hooman", "sync-state.json"),
        vaultPath: join(dir, "oauth-tokens.json"),
      });
      const res = await engine.syncConnector("zendesk-tickets", {
        token: "zd-tok",
        apiBaseUrl: baseUrl,
      });
      expect(res.ok).toBe(true);
      expect(res.itemsSynced).toBe(1);
      expect(res.cursor).toBe("page:pg-cursor-2");
      expect(store.getRecord("sync:zendesk-tickets:ticket:205")).not.toBeNull();
    } finally {
      store.close();
    }
  });
});

describe("Universal MCP Knowledge Harvester", () => {
  it("loads .hooman/sync-sources.json, harvests JSON & Markdown MCP tools idempotently, enforces ACLs, and isolates errors", async () => {
    const dir = makeTempDir("hooman-mcp-harvest-");
    const hoomanDir = join(dir, ".hooman");
    mkdirSync(hoomanDir, { recursive: true });
    const configPath = join(hoomanDir, "sync-sources.json");
    const statePath = join(hoomanDir, "sync-state.json");

    writeFileSync(
      configPath,
      JSON.stringify(
        {
          version: 1,
          sources: [
            {
              id: "jira-sprint",
              serverName: "jira",
              toolName: "search_issues",
              args: { jql: "project = ENG ORDER BY updated DESC" },
              entityType: "project",
              visibility: "role",
              allowedRoles: ["operator", "admin"],
              tags: ["engineering", "jira"],
              itemPath: "issues",
              idField: "key",
              titleField: "fields.summary",
              bodyField: "fields.description",
              urlField: "self",
            },
            {
              id: "sentry-alerts",
              serverName: "sentry",
              toolName: "list_issues",
              entityType: "project",
              visibility: "org",
              tags: ["observability"],
            },
            {
              id: "pipedrive-deals",
              serverName: "pipedrive",
              toolName: "list_deals",
              entityType: "company",
              visibility: "restricted",
              allowedActors: ["VP.Sales@Example.com", "ceo@example.com"],
              tags: ["crm", "revenue"],
            },
            {
              id: "notion-handbook",
              serverName: "notion",
              toolName: "get_page_markdown",
              args: { pageId: "handbook-oncall" },
              entityType: "note",
              visibility: "org",
              tags: ["runbook"],
            },
            {
              id: "broken-mysql",
              serverName: "mysql",
              toolName: "query",
              args: { sql: "SELECT 1" },
            },
            {
              id: "disabled-source",
              serverName: "linear",
              toolName: "list_issues",
              enabled: false,
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const loaded = loadMcpSyncSources(dir);
    expect(loaded.sources).toHaveLength(6);

    let runCount = 0;
    const calledTools: string[] = [];
    const callTool = async (
      serverName: string,
      toolName: string,
      _args: Record<string, unknown>,
    ): Promise<unknown> => {
      calledTools.push(`${serverName}.${toolName}`);
      if (serverName === "jira") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                issues: [
                  {
                    key: "ENG-42",
                    self: "https://jira.example/browse/ENG-42",
                    fields: {
                      summary: "Harden webhook retry queue",
                      description:
                        runCount === 0
                          ? "Initial retry backoff design."
                          : "Updated retry backoff with dead-letter queue.",
                      updated: "2026-12-09T10:10:00Z",
                      labels: ["reliability", "backend"],
                    },
                  },
                ],
              }),
            },
          ],
        };
      }
      if (serverName === "sentry") {
        return {
          structuredContent: {
            items: [
              {
                id: "998877",
                title: "TypeError: Cannot read properties of undefined",
                culprit: "src/payments/checkout.ts",
                level: "error",
                count: 47,
                permalink: "https://sentry.example/issues/998877",
                lastSeen: "2026-12-09T10:15:00Z",
              },
            ],
          },
        };
      }
      if (serverName === "pipedrive") {
        return {
          data: [
            {
              id: "deal-700",
              title: "Global Logistics Annual Plan",
              stage: "Negotiation",
              value: 85000,
              currency: "USD",
              api_token: "SHOULD_NOT_BE_INCLUDED_IN_BODY",
            },
          ],
        };
      }
      if (serverName === "notion") {
        return {
          content: [
            {
              type: "text",
              text:
                runCount === 0
                  ? "# Incident On-Call Handbook\n\nAcknowledge P1 pages within 10 minutes."
                  : "# Incident On-Call Handbook\n\nAcknowledge P1 pages within 5 minutes.",
            },
          ],
        };
      }
      if (serverName === "mysql") {
        return {
          isError: true,
          content: [{ type: "text", text: "Connection refused to replica" }],
        };
      }
      throw new Error(`Unexpected MCP server: ${serverName}`);
    };

    const store = new KnowledgeStore(":memory:");
    const captured: SyncKnowledgeRecordInput[] = [];
    const sink = {
      upsertRecord(input: SyncKnowledgeRecordInput) {
        captured.push(input);
        return store.upsertRecord(input);
      },
    };

    try {
      // Run 1 via harvestMcpSources
      const summary1 = await harvestMcpSources({
        cwd: dir,
        callTool,
        sink,
        statePath,
      });

      // Disabled source must NOT be called
      expect(calledTools).not.toContain("linear.list_issues");
      expect(summary1.totalSources).toBe(5);
      expect(summary1.succeededSources).toBe(4);
      expect(summary1.failedSources).toBe(1);
      expect(summary1.totalItemsSynced).toBe(4);

      const broken = summary1.results.find(
        (r) => r.sourceId === "broken-mysql",
      );
      expect(broken?.ok).toBe(false);
      expect(broken?.error).toContain("Connection refused to replica");

      // Deterministic IDs
      const jiraId = buildMcpSyncRecordId("jira-sprint", "ENG-42");
      expect(jiraId).toBe("sync:mcp:jira-sprint:ENG-42");
      const jiraRecord = store.getRecord(jiraId);
      expect(jiraRecord?.title).toBe("Harden webhook retry queue");
      expect(jiraRecord?.type).toBe("project");
      expect(jiraRecord?.visibility).toBe("role");
      expect(jiraRecord?.allowedRoles).toEqual(["operator", "admin"]);
      expect(jiraRecord?.tags).toEqual(
        expect.arrayContaining([
          "sync",
          "mcp",
          "jira",
          "engineering",
          "reliability",
        ]),
      );
      expect(jiraRecord?.compiledTruth).toContain(
        "Initial retry backoff design.",
      );

      // Sentry structuredContent item
      const sentryRecord = store.getRecord("sync:mcp:sentry-alerts:998877");
      expect(sentryRecord?.title).toContain("TypeError");
      expect(sentryRecord?.compiledTruth).toContain("src/payments/checkout.ts");
      expect(sentryRecord?.compiledTruth).toContain(
        "https://sentry.example/issues/998877",
      );

      // Pipedrive deal: restricted ACL + sensitive fields stripped from fallback formatting
      const dealRecord = store.getRecord("sync:mcp:pipedrive-deals:deal-700");
      expect(dealRecord?.visibility).toBe("restricted");
      expect(dealRecord?.allowedActors).toEqual([
        "vp.sales@example.com",
        "ceo@example.com",
      ]);
      expect(dealRecord?.compiledTruth).not.toContain(
        "SHOULD_NOT_BE_INCLUDED_IN_BODY",
      );

      // Notion markdown heading extracted & stored
      const notionRes = summary1.results.find(
        (r) => r.sourceId === "notion-handbook",
      );
      expect(notionRes?.recordIds).toHaveLength(1);
      const notionId = notionRes!.recordIds[0]!;
      expect(notionId.startsWith("sync:mcp:notion-handbook:")).toBe(true);
      expect(store.getRecord(notionId)?.title).toBe(
        "Incident On-Call Handbook",
      );
      expect(store.getRecord(notionId)?.compiledTruth).toContain("10 minutes");

      // ACL enforcement: ordinary member sees sentry + notion, NOT jira (role) or pipedrive (restricted)
      const memberVisible = store.listRecords({
        limit: 50,
        viewer: { actor: "intern@example.com", role: "member" },
      });
      expect(memberVisible.map((r) => r.id).sort()).toEqual(
        ["sync:mcp:sentry-alerts:998877", notionId].sort(),
      );

      // VP Sales sees pipedrive deal + org items
      const salesVisible = store.listRecords({
        limit: 50,
        viewer: { actor: "vp.sales@example.com", role: "member" },
      });
      expect(salesVisible.map((r) => r.id)).toContain(
        "sync:mcp:pipedrive-deals:deal-700",
      );

      // Watermarks persisted to .hooman/sync-state.json
      const persistedState = JSON.parse(readFileSync(statePath, "utf8")) as {
        connectors: Record<
          string,
          { providerId: string; itemsSynced: number; lastError?: string }
        >;
      };
      expect(persistedState.connectors["mcp:jira-sprint"]?.providerId).toBe(
        "mcp",
      );
      expect(persistedState.connectors["mcp:jira-sprint"]?.itemsSynced).toBe(1);
      expect(
        persistedState.connectors["mcp:broken-mysql"]?.lastError,
      ).toContain("Connection refused to replica");

      // Run 2 via McpKnowledgeHarvester class: verifies idempotent updates (NO duplicates!)
      runCount = 1;
      const harvester = new McpKnowledgeHarvester({
        cwd: dir,
        callTool,
        sink,
        statePath,
      });
      const summary2 = await harvester.harvestAll();
      expect(summary2.succeededSources).toBe(4);
      expect(store.listRecords({ limit: 50 })).toHaveLength(4);
      expect(store.getRecord(jiraId)?.compiledTruth).toContain(
        "dead-letter queue",
      );
      expect(store.getRecord(notionId)?.compiledTruth).toContain("5 minutes");
    } finally {
      store.close();
    }
  });
});
