import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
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
  buildSyncRecordId,
  clearPendingOAuthFlows,
  completeOAuthCallback,
  generatePkcePair,
  getNangoConnectionToken,
  listNangoConnections,
  listOAuthProviderStatuses,
  loadOAuthTokens,
  OAUTH_PROVIDERS,
  refreshOAuthToken,
  revokeOAuthToken,
  saveOAuthToken,
  startOAuthFlow,
  SyncEngine,
  type SyncAdapter,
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

describe("OAuth 2.0 PKCE + vault + Nango bridge", () => {
  it("generates RFC 7636 S256 PKCE pairs", () => {
    const pkce = generatePkcePair();
    expect(pkce.codeChallengeMethod).toBe("S256");
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pkce.codeVerifier).toMatch(/^[A-Za-z0-9_-]+$/);

    const expectedChallenge = createHash("sha256")
      .update(pkce.codeVerifier)
      .digest("base64url");
    expect(pkce.codeChallenge).toBe(expectedChallenge);
  });

  it("exposes SME OAuth providers plus Zendesk and Nango bridge in registry", () => {
    expect(Object.keys(OAUTH_PROVIDERS).sort()).toEqual([
      "google",
      "hubspot",
      "microsoft",
      "nango",
      "slack",
      "zendesk",
    ]);
    expect(OAUTH_PROVIDERS.google.clientIdEnv).toBe(
      "HOOMAN_OAUTH_GOOGLE_CLIENT_ID",
    );
    expect(OAUTH_PROVIDERS.microsoft.clientIdEnv).toBe(
      "HOOMAN_OAUTH_MICROSOFT_CLIENT_ID",
    );
    expect(OAUTH_PROVIDERS.slack.clientIdEnv).toBe(
      "HOOMAN_OAUTH_SLACK_CLIENT_ID",
    );
    expect(OAUTH_PROVIDERS.hubspot.clientIdEnv).toBe(
      "HOOMAN_OAUTH_HUBSPOT_CLIENT_ID",
    );
    expect(OAUTH_PROVIDERS.nango.kind).toBe("nango");
  });

  it("runs PKCE start -> callback exchange -> refresh -> vault 0600 -> redacted status -> revoke", async () => {
    const capturedTokenRequests: URLSearchParams[] = [];
    const { baseUrl } = await startMockServer(async (req, res) => {
      if (req.url === "/oauth/token" && req.method === "POST") {
        const body = new URLSearchParams(await readRequestBody(req));
        capturedTokenRequests.push(body);
        res.setHeader("content-type", "application/json");
        if (body.get("grant_type") === "authorization_code") {
          res.end(
            JSON.stringify({
              access_token: "ya29.super-secret-access-token",
              refresh_token: "1//super-secret-refresh-token",
              token_type: "Bearer",
              expires_in: 3600,
              scope:
                "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly",
            }),
          );
          return;
        }
        if (body.get("grant_type") === "refresh_token") {
          // Simulate provider not rotating refresh_token
          res.end(
            JSON.stringify({
              access_token: "ya29.refreshed-access-token",
              token_type: "Bearer",
              expires_in: 7200,
            }),
          );
          return;
        }
      }
      res.statusCode = 404;
      res.end("not found");
    });

    const dir = makeTempDir("hooman-oauth-");
    const vaultPath = join(dir, "oauth-tokens.json");
    const env: NodeJS.ProcessEnv = {
      HOOMAN_OAUTH_GOOGLE_CLIENT_ID: "google-client-123",
      HOOMAN_OAUTH_GOOGLE_CLIENT_SECRET: "google-secret-xyz",
    };

    const started = startOAuthFlow({
      providerId: "google",
      redirectUri: "http://127.0.0.1:4311/api/sync/oauth/callback",
      tokenUrl: `${baseUrl}/oauth/token`,
      env,
    });

    const authUrl = new URL(started.authorizationUrl);
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("client_id")).toBe("google-client-123");
    expect(authUrl.searchParams.get("state")).toBe(started.state);
    expect(authUrl.searchParams.get("code_challenge")).toBe(
      started.codeChallenge,
    );
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("access_type")).toBe("offline");

    // Unknown CSRF state must fail closed
    await expect(
      completeOAuthCallback({
        state: "forged-state",
        code: "auth-code-1",
        vaultPath,
        env,
      }),
    ).rejects.toThrow(/Invalid or expired OAuth state/i);

    // Valid callback exchanges code + PKCE verifier and persists token
    const exchanged = await completeOAuthCallback({
      state: started.state,
      code: "auth-code-1",
      vaultPath,
      env,
    });

    expect(exchanged.providerId).toBe("google");
    expect(exchanged.accessToken).toBe("ya29.super-secret-access-token");
    expect(exchanged.refreshToken).toBe("1//super-secret-refresh-token");
    expect(exchanged.scopes).toContain(
      "https://www.googleapis.com/auth/gmail.readonly",
    );

    // Verify PKCE verifier matched the challenge sent in authorizationUrl
    const exchangeParams = capturedTokenRequests[0]!;
    expect(exchangeParams.get("grant_type")).toBe("authorization_code");
    expect(exchangeParams.get("code")).toBe("auth-code-1");
    expect(exchangeParams.get("client_secret")).toBe("google-secret-xyz");
    const verifier = exchangeParams.get("code_verifier") ?? "";
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
      started.codeChallenge,
    );

    // Replaying the same CSRF state must be rejected (single-use)
    await expect(
      completeOAuthCallback({
        state: started.state,
        code: "auth-code-1",
        vaultPath,
        env,
      }),
    ).rejects.toThrow(/Invalid or expired OAuth state/i);

    // Vault persisted with 0600 on POSIX
    const loaded = loadOAuthTokens(vaultPath);
    expect(loaded.google?.accessToken).toBe("ya29.super-secret-access-token");
    if (process.platform !== "win32") {
      const mode = statSync(vaultPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Refresh updates accessToken while preserving existing refreshToken
    const refreshed = await refreshOAuthToken({
      providerId: "google",
      tokenUrl: `${baseUrl}/oauth/token`,
      vaultPath,
      env,
    });
    expect(refreshed.accessToken).toBe("ya29.refreshed-access-token");
    expect(refreshed.refreshToken).toBe("1//super-secret-refresh-token");
    expect(capturedTokenRequests[1]?.get("grant_type")).toBe("refresh_token");

    // Redacted status listing must never expose accessToken, refreshToken, or clientSecret
    const statuses = listOAuthProviderStatuses({ vaultPath, env });
    const serialized = JSON.stringify(statuses);
    expect(serialized).not.toContain("ya29.refreshed-access-token");
    expect(serialized).not.toContain("super-secret-refresh-token");
    expect(serialized).not.toContain("google-secret-xyz");

    const googleStatus = statuses.find((s) => s.providerId === "google");
    expect(googleStatus?.configured).toBe(true);
    expect(googleStatus?.connected).toBe(true);
    expect(googleStatus?.hasRefreshToken).toBe(true);
    expect(googleStatus?.expired).toBe(false);

    // Revoke removes token cleanly
    expect(revokeOAuthToken("google", vaultPath)).toBe(true);
    expect(revokeOAuthToken("google", vaultPath)).toBe(false);
    expect(loadOAuthTokens(vaultPath).google).toBeUndefined();
  });

  it("lists Nango connections and fetches connection tokens via local mock HTTP server", async () => {
    const authHeaders: string[] = [];
    const seenUrls: string[] = [];
    const { baseUrl } = await startMockServer((req, res) => {
      authHeaders.push(req.headers.authorization ?? "");
      seenUrls.push(req.url ?? "");
      res.setHeader("content-type", "application/json");
      if (req.url === "/connection") {
        res.end(
          JSON.stringify({
            connections: [
              {
                connection_id: "conn-acme-1",
                provider_config_key: "salesforce",
                provider: "salesforce",
                created_at: "2026-12-01T00:00:00Z",
                metadata: { region: "us" },
              },
              {
                connection_id: "conn-acme-2",
                provider_config_key: "linear",
                provider: "linear",
                created_at: "2026-12-02T00:00:00Z",
              },
            ],
          }),
        );
        return;
      }
      if (req.url?.startsWith("/connection/conn-acme-1?")) {
        res.end(
          JSON.stringify({
            credentials: {
              type: "OAUTH2",
              access_token: "nango-sf-live-token-999",
              expires_at: "2026-12-09T18:00:00Z",
              raw: { token_type: "Bearer" },
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const env: NodeJS.ProcessEnv = {
      NANGO_SECRET_KEY: "nango-secret-key-test",
      NANGO_HOST: baseUrl,
    };

    const connections = await listNangoConnections({ env });
    expect(connections).toHaveLength(2);
    expect(connections[0]).toMatchObject({
      connectionId: "conn-acme-1",
      providerConfigKey: "salesforce",
      provider: "salesforce",
    });

    const token = await getNangoConnectionToken("salesforce", "conn-acme-1", {
      env,
      forceRefresh: true,
    });
    expect(token).toEqual({
      providerConfigKey: "salesforce",
      connectionId: "conn-acme-1",
      accessToken: "nango-sf-live-token-999",
      tokenType: "Bearer",
      expiresAt: "2026-12-09T18:00:00Z",
      credentialType: "OAUTH2",
    });

    expect(authHeaders).toEqual([
      "Bearer nango-secret-key-test",
      "Bearer nango-secret-key-test",
    ]);
    expect(seenUrls[1]).toContain("provider_config_key=salesforce");
    expect(seenUrls[1]).toContain("force_refresh=true");

    // Status listing reflects Nango configured without leaking NANGO_SECRET_KEY
    const statuses = listOAuthProviderStatuses({
      vaultPath: join(makeTempDir("hooman-nango-status-"), "vault.json"),
      env,
    });
    const nangoStatus = statuses.find((s) => s.providerId === "nango");
    expect(nangoStatus?.configured).toBe(true);
    expect(nangoStatus?.connected).toBe(true);
    expect(JSON.stringify(statuses)).not.toContain("nango-secret-key-test");
  });
});

describe("SyncEngine + built-in adapters", () => {
  it("advances cursors incrementally, deduplicates idempotently, and preserves ACL metadata", async () => {
    let gmailHits = 0;
    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("content-type", "application/json");

      if (url.pathname === "/gmail/v1/users/me/messages") {
        gmailHits++;
        const pageToken = url.searchParams.get("pageToken");
        if (!pageToken) {
          res.end(
            JSON.stringify({
              messages: [{ id: "msg-1", threadId: "thr-1" }],
              nextPageToken: "page-2-cursor",
            }),
          );
          return;
        }
        if (pageToken === "page-2-cursor") {
          res.end(
            JSON.stringify({
              // Include msg-1 again (updated snippet) + new msg-2 to verify idempotent dedup
              messages: [
                { id: "msg-1", threadId: "thr-1" },
                { id: "msg-2", threadId: "thr-2" },
              ],
              nextPageToken: "page-3-cursor",
            }),
          );
          return;
        }
      }

      if (url.pathname === "/gmail/v1/users/me/messages/msg-1") {
        res.end(
          JSON.stringify({
            id: "msg-1",
            threadId: "thr-1",
            snippet:
              gmailHits >= 2
                ? "Updated Q4 budget approved at $120k."
                : "Draft Q4 budget proposal at $100k.",
            internalDate: String(Date.parse("2026-12-09T09:00:00Z")),
            labelIds: ["INBOX", "IMPORTANT"],
            payload: {
              headers: [
                { name: "Subject", value: "Q4 Budget Review" },
                { name: "From", value: "CFO <cfo@example.com>" },
                { name: "To", value: "CEO <ceo@example.com>" },
              ],
            },
          }),
        );
        return;
      }

      if (url.pathname === "/gmail/v1/users/me/messages/msg-2") {
        res.end(
          JSON.stringify({
            id: "msg-2",
            threadId: "thr-2",
            snippet: "Vendor contract renewal signed.",
            internalDate: String(Date.parse("2026-12-09T10:00:00Z")),
            labelIds: ["INBOX"],
            payload: {
              headers: [
                { name: "Subject", value: "Vendor Renewal" },
                { name: "From", value: "Legal <legal@example.com>" },
                { name: "To", value: "Ops <ops@example.com>" },
              ],
            },
          }),
        );
        return;
      }

      if (url.pathname === "/crm/v3/objects/deals") {
        res.end(
          JSON.stringify({
            results: [
              {
                id: "deal-42",
                updatedAt: "2026-12-09T10:00:00Z",
                properties: {
                  dealname: "Enterprise Expansion",
                  dealstage: "contractsent",
                  amount: "48000",
                  closedate: "2026-12-31",
                  hubspot_owner_id: "owner-7",
                },
              },
            ],
            paging: { next: { after: "hs-cursor-2" } },
          }),
        );
        return;
      }

      if (url.pathname === "/crm/v3/objects/contacts") {
        res.end(
          JSON.stringify({
            results: [
              {
                id: "ct-9",
                updatedAt: "2026-12-09T10:00:00Z",
                properties: {
                  firstname: "Jordan",
                  lastname: "Lee",
                  email: "jordan@customer.example",
                  company: "Northwind",
                  jobtitle: "VP Operations",
                },
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname === "/records") {
        expect(req.headers["provider-config-key"]).toBe("notion");
        expect(req.headers["connection-id"]).toBe("conn-workspace-1");
        res.end(
          JSON.stringify({
            records: [
              {
                id: "doc-99",
                title: "Engineering Runbook",
                body: "On-call rotation escalates after 15 minutes.",
                url: "https://notion.so/doc-99",
                visibility: "role",
                allowedRoles: ["admin", "operator"],
                tags: ["runbook"],
              },
            ],
            next_cursor: "nango-cur-2",
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const dir = makeTempDir("hooman-sync-");
    const statePath = join(dir, ".hooman", "sync-state.json");
    const vaultPath = join(dir, "oauth-tokens.json");
    const capturedUpserts: SyncKnowledgeRecordInput[] = [];
    const store = new KnowledgeStore(":memory:");

    try {
      const capturingSink = {
        upsertRecord(input: SyncKnowledgeRecordInput) {
          capturedUpserts.push(input);
          return store.upsertRecord(input);
        },
      };

      saveOAuthToken(
        {
          providerId: "google",
          accessToken: "mock-google-token",
          tokenType: "Bearer",
          scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
          obtainedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        vaultPath,
      );

      const engine = new SyncEngine({
        store: capturingSink,
        statePath,
        vaultPath,
      });

      // Run 1: initial Gmail sync fetches page 1 and persists nextPageToken
      const run1 = await engine.syncConnector("google-gmail", {
        apiBaseUrl: baseUrl,
      });
      expect(run1.ok).toBe(true);
      expect(run1.itemsSynced).toBe(1);
      expect(run1.cursor).toBe("page-2-cursor");

      const firstRecord = store.getRecord(
        buildSyncRecordId("google-gmail", "msg-1"),
      );
      expect(firstRecord?.compiledTruth).toContain("$100k");

      // Verify persisted watermark JSON on disk
      const persistedAfterRun1 = JSON.parse(
        readFileSync(statePath, "utf8"),
      ) as {
        connectors: Record<string, { cursor?: string; itemsSynced: number }>;
      };
      expect(persistedAfterRun1.connectors["google-gmail"]?.cursor).toBe(
        "page-2-cursor",
      );
      expect(persistedAfterRun1.connectors["google-gmail"]?.itemsSynced).toBe(
        1,
      );

      // Run 2: incremental sync resumes from page-2-cursor, updates msg-1 idempotently + adds msg-2
      const run2 = await engine.syncConnector("google-gmail", {
        apiBaseUrl: baseUrl,
      });
      expect(run2.ok).toBe(true);
      expect(run2.itemsSynced).toBe(2);
      expect(run2.cursor).toBe("page-3-cursor");

      // Total records in KnowledgeStore for Gmail must be 2 (NOT 3!) — idempotent dedup
      const allRecords = store.listRecords({ limit: 50 });
      expect(allRecords).toHaveLength(2);
      const updatedMsg1 = store.getRecord("sync:google-gmail:msg-1");
      expect(updatedMsg1?.compiledTruth).toContain("$120k");

      // ACL metadata preserved on Gmail upsert
      const gmailUpsert = capturedUpserts.find(
        (u) => u.id === "sync:google-gmail:msg-1",
      );
      expect(gmailUpsert?.visibility).toBe("restricted");
      expect(gmailUpsert?.allowedActors).toEqual([
        "cfo@example.com",
        "ceo@example.com",
      ]);
      expect(gmailUpsert?.sourceAcl).toMatchObject({
        provider: "google-gmail",
        threadId: "thr-1",
        adapterId: "google-gmail",
        externalId: "msg-1",
      });

      // HubSpot CRM sync preserves role ACL for deals and contacts
      const hsRun = await engine.syncConnector("hubspot-crm", {
        token: "mock-hs-token",
        apiBaseUrl: baseUrl,
      });
      expect(hsRun.ok).toBe(true);
      expect(hsRun.itemsSynced).toBe(2);
      expect(hsRun.cursor).toBe("hs-cursor-2");
      const hsDealUpsert = capturedUpserts.find(
        (u) => u.id === "sync:hubspot-crm:deal:deal-42",
      );
      expect(hsDealUpsert?.visibility).toBe("role");
      expect(hsDealUpsert?.allowedRoles).toEqual([
        "admin",
        "operator",
        "approver",
      ]);

      // Nango unified records sync preserves record-level ACL & advances cursor
      const nangoRun = await engine.syncConnector("nango-records", {
        nango: {
          host: baseUrl,
          secretKey: "nango-secret-123",
          providerConfigKey: "notion",
          connectionId: "conn-workspace-1",
          model: "Document",
        },
      });
      expect(nangoRun.ok).toBe(true);
      expect(nangoRun.itemsSynced).toBe(1);
      expect(nangoRun.cursor).toBe("nango-cur-2");
      const nangoUpsert = capturedUpserts.find(
        (u) => u.id === "sync:nango-records:notion:Document:doc-99",
      );
      expect(nangoUpsert?.visibility).toBe("role");
      expect(nangoUpsert?.allowedRoles).toEqual(["admin", "operator"]);
      expect(nangoUpsert?.sourceAcl).toMatchObject({
        provider: "nango",
        providerConfigKey: "notion",
        connectionId: "conn-workspace-1",
      });
    } finally {
      store.close();
    }
  });

  it("isolates adapter failures during syncAllConnected without crashing healthy adapters and supports scheduled sync", async () => {
    const dir = makeTempDir("hooman-sync-resilience-");
    const statePath = join(dir, ".hooman", "sync-state.json");
    const vaultPath = join(dir, "oauth-tokens.json");
    const store = new KnowledgeStore(":memory:");

    try {
      const secretBearer = "tok-super-secret-should-not-leak";
      saveOAuthToken(
        {
          providerId: "slack",
          accessToken: secretBearer,
          tokenType: "Bearer",
          scopes: ["channels:read"],
          obtainedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        vaultPath,
      );
      saveOAuthToken(
        {
          providerId: "microsoft",
          accessToken: "ms-healthy-token",
          tokenType: "Bearer",
          scopes: ["Mail.Read"],
          obtainedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        vaultPath,
      );

      const brokenAdapter: SyncAdapter = {
        id: "slack-broken",
        providerId: "slack",
        label: "Broken Slack",
        async fetchSince({ token }) {
          throw new Error(`Upstream 503 while using ${token}`);
        },
      };

      const healthyAdapter: SyncAdapter = {
        id: "ms-healthy",
        providerId: "microsoft",
        label: "Healthy Microsoft",
        async fetchSince({ cursor }) {
          return {
            items: [
              {
                externalId: cursor ? "item-2" : "item-1",
                source: "microsoft-mail",
                title: cursor ? "Follow-up note" : "Weekly status",
                body: "All systems operational.",
                entityType: "note",
                visibility: "org",
              },
            ],
            nextCursor: cursor ? "cur-2" : "cur-1",
          };
        },
      };

      const engine = new SyncEngine({
        store,
        adapters: [brokenAdapter, healthyAdapter],
        statePath,
        vaultPath,
      });

      const results = await engine.syncAllConnected();
      expect(results).toHaveLength(2);

      const failRes = results.find((r) => r.adapterId === "slack-broken");
      const okRes = results.find((r) => r.adapterId === "ms-healthy");

      expect(failRes?.ok).toBe(false);
      expect(failRes?.error).toContain("Upstream 503");
      // Secret token must be redacted from returned error AND persisted watermark
      expect(failRes?.error).not.toContain(secretBearer);
      expect(engine.getWatermark("slack-broken")?.lastError).not.toContain(
        secretBearer,
      );

      expect(okRes?.ok).toBe(true);
      expect(okRes?.itemsSynced).toBe(1);
      expect(okRes?.cursor).toBe("cur-1");
      expect(store.getRecord("sync:ms-healthy:item-1")).not.toBeNull();

      // Scheduled sync triggerNow + clean stop
      const callbackBatches: number[] = [];
      const handle = engine.startScheduledSync({
        intervalMs: 60_000,
        onResult(batch) {
          callbackBatches.push(batch.length);
        },
      });
      expect(handle.isRunning()).toBe(true);
      const triggered = await handle.triggerNow();
      expect(triggered).toHaveLength(2);
      expect(callbackBatches).toEqual([2]);
      expect(store.getRecord("sync:ms-healthy:item-2")).not.toBeNull();

      handle.stop();
      expect(handle.isRunning()).toBe(false);
    } finally {
      store.close();
    }
  });

  it("syncs google-calendar, microsoft-mail, and slack-channels with proper visibility and cursors", async () => {
    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("content-type", "application/json");

      if (url.pathname === "/calendar/v3/calendars/primary/events") {
        res.end(
          JSON.stringify({
            items: [
              {
                id: "evt-1",
                summary: "Quarterly Board Sync",
                description: "Review roadmap milestones.",
                visibility: "private",
                htmlLink: "https://calendar.google.com/event?eid=evt-1",
                start: { dateTime: "2026-12-10T10:00:00Z" },
                end: { dateTime: "2026-12-10T11:00:00Z" },
                organizer: { email: "lead@example.com" },
                attendees: [{ email: "ops@example.com" }],
              },
              {
                id: "evt-2",
                summary: "Company All-Hands",
                visibility: "public",
                start: { dateTime: "2026-12-11T15:00:00Z" },
              },
            ],
            nextSyncToken: "cal-sync-tok-1",
          }),
        );
        return;
      }

      if (url.pathname === "/v1.0/me/messages") {
        res.end(
          JSON.stringify({
            value: [
              {
                id: "ms-msg-1",
                subject: "Partner Onboarding",
                bodyPreview: "Onboarding checklist attached.",
                receivedDateTime: "2026-12-09T08:00:00Z",
                webLink: "https://outlook.office.com/mail/id/ms-msg-1",
                from: { emailAddress: { address: "partner@vendor.example" } },
                toRecipients: [
                  { emailAddress: { address: "owner@example.com" } },
                ],
              },
            ],
            "@odata.nextLink": `${baseUrl}/v1.0/me/messages?$skiptoken=next-ms`,
          }),
        );
        return;
      }

      if (url.pathname === "/conversations.list") {
        res.end(
          JSON.stringify({
            ok: true,
            channels: [
              {
                id: "C100",
                name: "announcements",
                is_private: false,
                topic: { value: "Company updates" },
              },
              {
                id: "C200",
                name: "exec-finance",
                is_private: true,
              },
            ],
            response_metadata: { next_cursor: "slack-cur-2" },
          }),
        );
        return;
      }

      if (url.pathname === "/conversations.history") {
        const ch = url.searchParams.get("channel");
        res.end(
          JSON.stringify({
            ok: true,
            messages: [
              {
                ts: "1765270000.000100",
                user: ch === "C200" ? "U_FINANCE" : "U_GENERAL",
                text:
                  ch === "C200"
                    ? "Q4 cash reserve target confirmed."
                    : "Welcome new team members!",
              },
            ],
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    });

    const dir = makeTempDir("hooman-sync-adapters-");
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

      const cal = await engine.syncConnector("google-calendar", {
        token: "tok-cal",
        apiBaseUrl: baseUrl,
      });
      expect(cal.ok).toBe(true);
      expect(cal.itemsSynced).toBe(2);
      expect(cal.cursor).toBe("syncToken:cal-sync-tok-1");
      expect(
        upserts.find((u) => u.id === "sync:google-calendar:evt-1")?.visibility,
      ).toBe("restricted");
      expect(
        upserts.find((u) => u.id === "sync:google-calendar:evt-1")
          ?.allowedActors,
      ).toEqual(["lead@example.com", "ops@example.com"]);
      expect(
        upserts.find((u) => u.id === "sync:google-calendar:evt-2")?.visibility,
      ).toBe("org");

      const ms = await engine.syncConnector("microsoft-mail", {
        token: "tok-ms",
        apiBaseUrl: baseUrl,
      });
      expect(ms.ok).toBe(true);
      expect(ms.itemsSynced).toBe(1);
      expect(ms.cursor).toContain("$skiptoken=next-ms");
      expect(
        upserts.find((u) => u.id === "sync:microsoft-mail:ms-msg-1")
          ?.allowedActors,
      ).toEqual(["partner@vendor.example", "owner@example.com"]);

      const slack = await engine.syncConnector("slack-channels", {
        token: "tok-slack",
        apiBaseUrl: baseUrl,
      });
      expect(slack.ok).toBe(true);
      expect(slack.itemsSynced).toBe(2);
      expect(slack.cursor).toBe("slack-cur-2");
      expect(
        upserts.find(
          (u) => u.id === "sync:slack-channels:C100:1765270000.000100",
        )?.visibility,
      ).toBe("org");
      expect(
        upserts.find(
          (u) => u.id === "sync:slack-channels:C200:1765270000.000100",
        )?.visibility,
      ).toBe("restricted");
    } finally {
      store.close();
    }
  });
});
