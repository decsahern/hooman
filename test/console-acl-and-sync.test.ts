import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createConsoleServer } from "../src/console/index.js";
import { KnowledgeStore } from "../src/core/knowledge/index.js";
import { clearPendingOAuthFlows } from "../src/core/sync/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearPendingOAuthFlows();
  delete process.env.HOOMAN_OAUTH_GOOGLE_CLIENT_ID;
  delete process.env.HOOMAN_OAUTH_GOOGLE_CLIENT_SECRET;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("console live ACL enforcement & /api/sync endpoints", () => {
  it("enforces per-document ACLs across /api/knowledge, /api/knowledge/entity, /api/chat, and /api/overview", async () => {
    const dir = makeTempDir("hooman-console-acl-");
    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify(
        {
          members: [
            {
              id: "ceo",
              name: "CEO",
              email: "ceo@acme.com",
              role: "admin",
              channelIds: [],
              scopes: ["admin"],
              canApprove: true,
            },
            {
              id: "ops",
              name: "Ops Lead",
              email: "ops@acme.com",
              role: "operator",
              channelIds: [],
              scopes: ["operator"],
              canApprove: false,
            },
            {
              id: "alice",
              name: "Alice",
              email: "alice@acme.com",
              role: "viewer",
              channelIds: [],
              scopes: [],
              canApprove: false,
            },
            {
              id: "bob",
              name: "Bob",
              email: "bob@acme.com",
              role: "viewer",
              channelIds: [],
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

    const kPath = join(dir, ".hooman", "knowledge.sqlite");
    const lPath = join(dir, ".hooman", "ledger.sqlite");
    const store = new KnowledgeStore(kPath);
    store.upsertRecord({
      slug: "public-handbook",
      title: "Acme Public Handbook",
      compiledTruth: "Q4 roadmap focuses on reliability.",
      type: "note",
      visibility: "org",
    });
    store.upsertRecord({
      slug: "ops-runbook",
      title: "Ops Incident Runbook",
      compiledTruth: "Q4 roadmap ops escalation ladder.",
      type: "note",
      visibility: "role",
      allowedRoles: ["operator"],
    });
    store.upsertRecord({
      slug: "alice-exec-thread",
      title: "Alice Private Exec Note",
      compiledTruth: "Q4 roadmap compensation plan for Alice.",
      type: "note",
      visibility: "restricted",
      allowedActors: ["alice@acme.com"],
    });
    store.close();

    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: kPath,
      ledgerDb: lPath,
      trustProxyHeaders: true,
      oauthVaultPath: join(dir, "oauth-tokens.json"),
      syncStatePath: join(dir, ".hooman", "sync-state.json"),
    });
    const bound = await srv.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      // Bob (viewer) sees only org record
      const bobList = (await (
        await fetch(`${base}/api/knowledge`, {
          headers: { "x-forwarded-email": "bob@acme.com" },
        })
      ).json()) as { records: Array<{ slug: string }> };
      expect(bobList.records.map((r) => r.slug)).toEqual(["public-handbook"]);

      const bobEntity = await fetch(
        `${base}/api/knowledge/entity?slug=alice-exec-thread`,
        { headers: { "x-forwarded-email": "bob@acme.com" } },
      );
      expect(bobEntity.status).toBe(404);

      const bobChat = (await (
        await fetch(`${base}/api/chat`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-email": "bob@acme.com",
          },
          body: JSON.stringify({ message: "Q4 roadmap" }),
        })
      ).json()) as { reply: string };
      expect(bobChat.reply).toContain("Acme Public Handbook");
      expect(bobChat.reply).not.toContain("Alice Private Exec Note");
      expect(bobChat.reply).not.toContain("Ops Incident Runbook");

      // Alice (viewer) sees org + her restricted record, not ops-only
      const aliceList = (await (
        await fetch(`${base}/api/knowledge`, {
          headers: { "x-forwarded-email": "alice@acme.com" },
        })
      ).json()) as { records: Array<{ slug: string }> };
      expect(aliceList.records.map((r) => r.slug).sort()).toEqual([
        "alice-exec-thread",
        "public-handbook",
      ]);

      const aliceEntity = await fetch(
        `${base}/api/knowledge/entity?slug=alice-exec-thread`,
        { headers: { "x-forwarded-email": "alice@acme.com" } },
      );
      expect(aliceEntity.status).toBe(200);

      const aliceOverview = (await (
        await fetch(`${base}/api/overview`, {
          headers: { "x-forwarded-email": "alice@acme.com" },
        })
      ).json()) as { knowledgeCount: number };
      expect(aliceOverview.knowledgeCount).toBe(2);

      // Ops (operator) sees org + role(operator) record, not Alice's restricted record
      const opsList = (await (
        await fetch(`${base}/api/knowledge`, {
          headers: { "x-forwarded-email": "ops@acme.com" },
        })
      ).json()) as { records: Array<{ slug: string }> };
      expect(opsList.records.map((r) => r.slug).sort()).toEqual([
        "ops-runbook",
        "public-handbook",
      ]);

      // CEO (admin) sees all 3 records
      const ceoList = (await (
        await fetch(`${base}/api/knowledge`, {
          headers: { "x-forwarded-email": "ceo@acme.com" },
        })
      ).json()) as { records: Array<{ slug: string }> };
      expect(ceoList.records.map((r) => r.slug).sort()).toEqual([
        "alice-exec-thread",
        "ops-runbook",
        "public-handbook",
      ]);
    } finally {
      await srv.close();
    }
  });

  it("gates /api/sync/* with RBAC and completes OAuth -> Sync -> ACL-mirrored Knowledge end-to-end", async () => {
    const dir = makeTempDir("hooman-console-sync-");
    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify(
        {
          members: [
            {
              id: "ceo",
              name: "CEO",
              email: "ceo@acme.com",
              role: "admin",
              channelIds: [],
              scopes: ["admin"],
              canApprove: true,
            },
            {
              id: "ops",
              name: "Ops Lead",
              email: "ops@acme.com",
              role: "operator",
              channelIds: [],
              scopes: ["operator"],
              canApprove: false,
            },
            {
              id: "alice",
              name: "Alice",
              email: "alice@acme.com",
              role: "viewer",
              channelIds: [],
              scopes: [],
              canApprove: false,
            },
            {
              id: "bob",
              name: "Bob",
              email: "bob@acme.com",
              role: "viewer",
              channelIds: [],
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

    process.env.HOOMAN_OAUTH_GOOGLE_CLIENT_ID = "google-client-test";
    process.env.HOOMAN_OAUTH_GOOGLE_CLIENT_SECRET = "google-secret-test";

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({
            access_token: "ya29.test-access-token",
            refresh_token: "1//test-refresh-token",
            token_type: "Bearer",
            expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/gmail/v1/users/me/messages?")) {
        return new Response(
          JSON.stringify({
            messages: [{ id: "msg-42", threadId: "thr-42" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/gmail/v1/users/me/messages/msg-42")) {
        return new Response(
          JSON.stringify({
            id: "msg-42",
            threadId: "thr-42",
            snippet: "Confidential acquisition terms for Q4.",
            labelIds: ["INBOX"],
            payload: {
              headers: [
                { name: "Subject", value: "Project Phoenix Deal" },
                { name: "From", value: "CEO <ceo@acme.com>" },
                { name: "To", value: "Alice <alice@acme.com>" },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/calendar/v3/calendars/primary/events")) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const kPath = join(dir, ".hooman", "knowledge.sqlite");
    const lPath = join(dir, ".hooman", "ledger.sqlite");
    const vaultPath = join(dir, "oauth-tokens.json");
    const syncStatePath = join(dir, ".hooman", "sync-state.json");

    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: kPath,
      ledgerDb: lPath,
      trustProxyHeaders: true,
      oauthVaultPath: vaultPath,
      syncStatePath,
      syncFetchImpl: mockFetch,
    });
    const bound = await srv.start();
    const base = `http://${bound.host}:${bound.port}`;

    try {
      // UI includes 1-click OAuth & background sync section
      const html = await (await fetch(`${base}/`)).text();
      expect(html).toContain("1-click OAuth &amp; background sync");
      expect(html).toContain("/api/sync/status");
      expect(html).toContain("Sync now");

      // Viewer can read sync status, cannot start OAuth or run sync
      const statusRes = await fetch(`${base}/api/sync/status`, {
        headers: { "x-forwarded-email": "alice@acme.com" },
      });
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        providers: Array<{ providerId: string; connected: boolean }>;
      };
      expect(statusJson.providers.map((p) => p.providerId)).toEqual(
        expect.arrayContaining([
          "google",
          "microsoft",
          "slack",
          "hubspot",
          "nango",
        ]),
      );

      const viewerStart = await fetch(`${base}/api/sync/oauth/start`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "alice@acme.com",
        },
        body: JSON.stringify({ providerId: "google" }),
      });
      expect(viewerStart.status).toBe(403);

      const viewerRun = await fetch(`${base}/api/sync/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "alice@acme.com",
        },
        body: JSON.stringify({}),
      });
      expect(viewerRun.status).toBe(403);

      // Operator cannot start OAuth (admin-only), but CAN trigger sync
      const opsStart = await fetch(`${base}/api/sync/oauth/start`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "ops@acme.com",
        },
        body: JSON.stringify({ providerId: "google" }),
      });
      expect(opsStart.status).toBe(403);

      // Admin starts OAuth PKCE flow
      const adminStart = await fetch(`${base}/api/sync/oauth/start`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "ceo@acme.com",
        },
        body: JSON.stringify({ providerId: "google" }),
      });
      expect(adminStart.status).toBe(200);
      const flow = (await adminStart.json()) as {
        ok: boolean;
        state: string;
        authorizationUrl: string;
      };
      expect(flow.ok).toBe(true);
      expect(flow.authorizationUrl).toContain("code_challenge_method=S256");

      // Complete OAuth callback (token never leaked in response)
      const cbRes = await fetch(
        `${base}/api/sync/oauth/callback?state=${encodeURIComponent(flow.state)}&code=auth-code-123`,
      );
      expect(cbRes.status).toBe(200);
      const cbText = await cbRes.text();
      expect(cbText).not.toContain("ya29.test-access-token");
      const cbJson = JSON.parse(cbText) as { ok: boolean; providerId: string };
      expect(cbJson.ok).toBe(true);
      expect(cbJson.providerId).toBe("google");

      // Operator runs background sync
      const runRes = await fetch(`${base}/api/sync/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "ops@acme.com",
        },
        body: JSON.stringify({ providerId: "google" }),
      });
      expect(runRes.status).toBe(200);
      const runJson = (await runRes.json()) as {
        ok: boolean;
        results: Array<{ adapterId: string; itemsSynced: number }>;
      };
      expect(runJson.ok).toBe(true);
      expect(
        runJson.results.find((r) => r.adapterId === "google-gmail")
          ?.itemsSynced,
      ).toBe(1);

      // Mirrored Gmail ACL allows Alice (recipient) and CEO (admin), hides from Bob
      const aliceSearch = (await (
        await fetch(`${base}/api/knowledge?q=Phoenix`, {
          headers: { "x-forwarded-email": "alice@acme.com" },
        })
      ).json()) as {
        records: Array<{ title: string; visibility?: string }>;
      };
      expect(aliceSearch.records.length).toBe(1);
      expect(aliceSearch.records[0]?.title).toBe("Project Phoenix Deal");
      expect(aliceSearch.records[0]?.visibility).toBe("restricted");

      const bobSearch = (await (
        await fetch(`${base}/api/knowledge?q=Phoenix`, {
          headers: { "x-forwarded-email": "bob@acme.com" },
        })
      ).json()) as { records: Array<{ title: string }> };
      expect(bobSearch.records.length).toBe(0);
    } finally {
      await srv.close();
    }
  });
});
