import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createConsoleServer,
  getCockpitSetupStatus,
  hasRequiredRole,
  saveCockpitSetup,
  SESSION_COOKIE_NAME,
} from "../src/console/index.js";
import { Config } from "../src/core/config.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.HOOMAN_CONSOLE_AUTH_TOKEN;
  delete process.env.HOOMAN_CONSOLE_TRUST_PROXY;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("cockpit setup (getCockpitSetupStatus & saveCockpitSetup)", () => {
  it("reports unconfigured on a fresh workspace without mutating disk", () => {
    const dir = makeTempDir("hooman-setup-fresh-");
    const configPath = join(dir, "home", "config.json");

    const status = getCockpitSetupStatus({ cwd: dir, configPath });
    expect(status).toEqual({
      configured: false,
      hasWorkspace: false,
      hasModel: false,
    });
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(join(dir, ".hooman"))).toBe(false);
  });

  it("initializes .hooman/ and writes valid ConfigSchema config.json without leaking API keys", () => {
    const dir = makeTempDir("hooman-setup-save-");
    const configPath = join(dir, "home", "config.json");

    const secretKey = "sk-ant-super-secret-test-key-999";
    const saved = saveCockpitSetup({
      cwd: dir,
      configPath,
      companyName: "Northstar Labs",
      provider: "anthropic",
      apiKey: secretKey,
      modelId: "claude-sonnet-4-6",
      dailyBudgetUsd: 25,
    });

    expect(saved.ok).toBe(true);
    expect(saved.createdFiles.length).toBeGreaterThan(0);
    expect(saved.status.configured).toBe(true);
    expect(saved.status.hasWorkspace).toBe(true);
    expect(saved.status.hasModel).toBe(true);
    expect(saved.status.provider).toBe("anthropic");
    expect(saved.status.modelId).toBe("claude-sonnet-4-6");
    expect(saved.status.orgName).toBe("Northstar Labs");
    expect(saved.status.dailyBudgetUsd).toBe(25);

    // Status must NEVER leak the API key
    expect(JSON.stringify(saved.status)).not.toContain(secretKey);

    // Config must load cleanly through Hooman's strict Config validator
    const loadedConfig = new Config(configPath);
    expect(loadedConfig.llm.provider).toBe("anthropic");
    expect(loadedConfig.llm.llmOptions.model).toBe("claude-sonnet-4-6");

    // ops-lead profile reflects company name and budget
    const opsLead = JSON.parse(
      readFileSync(join(dir, ".hooman", "profiles", "ops-lead.json"), "utf8"),
    ) as { name: string; dailyBudgetUsd: number };
    expect(opsLead.name).toBe("Northstar Labs Ops Assistant");
    expect(opsLead.dailyBudgetUsd).toBe(25);
  });

  it("preserves existing config.json fields and providers when adding a new LLM", () => {
    const dir = makeTempDir("hooman-setup-preserve-");
    const configPath = join(dir, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          name: "Custom Assistant",
          providers: [
            {
              name: "Anthropic",
              provider: "anthropic",
              options: { apiKey: "sk-ant-existing" },
            },
          ],
          llms: [
            {
              name: "Claude Existing",
              provider: "Anthropic",
              options: { model: "claude-sonnet-4-6" },
              default: true,
            },
          ],
          search: {
            enabled: true,
            provider: "brave",
            brave: { apiKey: "BSA-keep-me" },
          },
          routing: {
            fast: "Claude Existing",
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const saved = saveCockpitSetup({
      cwd: dir,
      configPath,
      companyName: "Preserved Inc",
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      modelId: "gemma4:e4b",
    });

    expect(saved.status.configured).toBe(true);
    expect(saved.status.provider).toBe("ollama");
    expect(saved.status.modelId).toBe("gemma4:e4b");

    const loadedConfig = new Config(configPath);
    expect(loadedConfig.name).toBe("Custom Assistant");
    expect(loadedConfig.search.provider).toBe("brave");
    expect(loadedConfig.search.brave.apiKey).toBe("BSA-keep-me");
    expect(loadedConfig.routing.fast).toBe("Claude Existing");
    expect(loadedConfig.providers.length).toBe(2);
    expect(loadedConfig.llms.length).toBe(2);
    expect(loadedConfig.llm.provider).toBe("ollama");
    expect(loadedConfig.llm.llmOptions.model).toBe("gemma4:e4b");
  });

  it("rejects cloud provider setup without an API key", () => {
    const dir = makeTempDir("hooman-setup-nokey-");
    const configPath = join(dir, "config.json");
    expect(() =>
      saveCockpitSetup({
        cwd: dir,
        configPath,
        companyName: "NoKey Co",
        provider: "openai",
      }),
    ).toThrow(/API key is required/i);
  });
});

describe("cockpit auth, SSO, RBAC, setup & digest HTTP endpoints", () => {
  it("disables auth by default on localhost and serves setup + digest delivery", async () => {
    const dir = makeTempDir("hooman-cockpit-local-");
    const kDb = join(dir, "knowledge.sqlite");
    const lDb = join(dir, "ledger.sqlite");
    const aDir = join(dir, "artifacts");
    const mcpPath = join(dir, "mcp.json");
    const configPath = join(dir, "config.json");

    const deliverSpy = vi.fn(async () => ({ ok: true, status: 200 }));

    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: kDb,
      ledgerDb: lDb,
      artifactsDir: aDir,
      mcpConfigPath: mcpPath,
      configPath,
      deliverDigest: deliverSpy,
    });

    const { host, port } = await srv.start();
    const base = `http://${host}:${port}`;

    try {
      const html = await (await fetch(`${base}/`)).text();
      expect(html).toContain("<title>Hooman CEO Cockpit</title>");
      expect(html).toContain("First-run setup wizard");
      expect(html).toContain("Send digest");

      // Verify inline cockpit UI script parses cleanly as valid JavaScript
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch?.[1]).toBeTruthy();
      expect(() => new Function(scriptMatch![1]!)).not.toThrow();

      const me = (await (await fetch(`${base}/api/auth/me`)).json()) as {
        authEnabled: boolean;
        authenticated: boolean;
        user: { role: string; method: string };
      };
      expect(me.authEnabled).toBe(false);
      expect(me.authenticated).toBe(true);
      expect(me.user.role).toBe("admin");
      expect(me.user.method).toBe("local-bypass");

      // Setup status starts unconfigured
      const statusBefore = (await (
        await fetch(`${base}/api/setup/status`)
      ).json()) as { configured: boolean };
      expect(statusBefore.configured).toBe(false);

      // Save setup via HTTP
      const saveRes = await fetch(`${base}/api/setup/save`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          companyName: "Apex Ventures",
          provider: "openai",
          apiKey: "sk-live-secret-do-not-leak",
          modelId: "gpt-5.5",
          dailyBudgetUsd: 15,
        }),
      });
      expect(saveRes.status).toBe(200);
      const saveBodyText = await saveRes.text();
      expect(saveBodyText).not.toContain("sk-live-secret-do-not-leak");
      const saveBody = JSON.parse(saveBodyText) as {
        ok: boolean;
        status: { configured: boolean; orgName: string; provider: string };
      };
      expect(saveBody.ok).toBe(true);
      expect(saveBody.status.configured).toBe(true);
      expect(saveBody.status.orgName).toBe("Apex Ventures");
      expect(saveBody.status.provider).toBe("openai");

      // Digest delivery endpoint forwards payload to callback
      const deliverRes = await fetch(`${base}/api/chief-of-staff/deliver`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: "slack",
          webhookUrl: "https://hooks.slack.com/services/T0/B0/XYZ",
          title: "Daily Brief",
          markdown: "## Summary\nAll systems green.",
        }),
      });
      expect(deliverRes.status).toBe(200);
      expect(deliverSpy).toHaveBeenCalledWith({
        channel: "slack",
        webhookUrl: "https://hooks.slack.com/services/T0/B0/XYZ",
        title: "Daily Brief",
        markdown: "## Summary\nAll systems green.",
      });

      // Invalid channel returns 400
      const badDeliver = await fetch(`${base}/api/chief-of-staff/deliver`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: "sms",
          webhookUrl: "https://example.com/hook",
          markdown: "hi",
        }),
      });
      expect(badDeliver.status).toBe(400);
    } finally {
      await srv.close();
    }
  });

  it("returns 501 on /api/chief-of-staff/deliver when deliverDigest callback is not configured", async () => {
    const dir = makeTempDir("hooman-cockpit-nodigest-");
    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: join(dir, "k.sqlite"),
      ledgerDb: join(dir, "l.sqlite"),
      artifactsDir: join(dir, "artifacts"),
      mcpConfigPath: join(dir, "mcp.json"),
      configPath: join(dir, "config.json"),
    });
    const { host, port } = await srv.start();
    try {
      const res = await fetch(
        `http://${host}:${port}/api/chief-of-staff/deliver`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channel: "teams",
            webhookUrl: "https://outlook.office.com/webhook/abc",
            title: "Brief",
            markdown: "Hello team",
          }),
        },
      );
      expect(res.status).toBe(501);
    } finally {
      await srv.close();
    }
  });

  it("enforces Bearer token and signed HttpOnly session cookie auth when authToken is configured", async () => {
    const dir = makeTempDir("hooman-cockpit-token-");
    const token = "cockpit-enterprise-token-123";
    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: join(dir, "k.sqlite"),
      ledgerDb: join(dir, "l.sqlite"),
      artifactsDir: join(dir, "artifacts"),
      mcpConfigPath: join(dir, "mcp.json"),
      configPath: join(dir, "config.json"),
      authToken: token,
    });
    const { host, port } = await srv.start();
    const base = `http://${host}:${port}`;

    try {
      // Unauthenticated API calls are blocked with 401
      const unauthOverview = await fetch(`${base}/api/overview`);
      expect(unauthOverview.status).toBe(401);

      // Spoofed proxy headers are ignored when trustProxyHeaders is false
      const spoofed = await fetch(`${base}/api/overview`, {
        headers: { "x-forwarded-email": "ceo@acme.com" },
      });
      expect(spoofed.status).toBe(401);

      // /api/auth/me reports unauthenticated state
      const meBefore = (await (await fetch(`${base}/api/auth/me`)).json()) as {
        authEnabled: boolean;
        authenticated: boolean;
        user: unknown;
      };
      expect(meBefore.authEnabled).toBe(true);
      expect(meBefore.authenticated).toBe(false);
      expect(meBefore.user).toBeNull();

      // Bearer token authenticates
      const bearerRes = await fetch(`${base}/api/overview`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(bearerRes.status).toBe(200);

      // Wrong login token fails
      const badLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "wrong-token" }),
      });
      expect(badLogin.status).toBe(401);

      // Valid login sets HttpOnly signed cookie
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      expect(loginRes.status).toBe(200);
      const setCookie = loginRes.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      const cookiePair = setCookie.split(";")[0]!;

      // Signed cookie works on protected routes and /api/auth/me
      const cookieOverview = await fetch(`${base}/api/overview`, {
        headers: { cookie: cookiePair },
      });
      expect(cookieOverview.status).toBe(200);

      const meAfter = (await (
        await fetch(`${base}/api/auth/me`, { headers: { cookie: cookiePair } })
      ).json()) as {
        authenticated: boolean;
        user: { method: string; role: string };
      };
      expect(meAfter.authenticated).toBe(true);
      expect(meAfter.user.method).toBe("cookie");
      expect(meAfter.user.role).toBe("admin");

      // Tampered cookie is rejected
      const tampered = await fetch(`${base}/api/overview`, {
        headers: { cookie: `${cookiePair}tampered` },
      });
      expect(tampered.status).toBe(401);

      // Logout clears cookie
      const logoutRes = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { cookie: cookiePair },
      });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
    } finally {
      await srv.close();
    }
  });

  it("enforces reverse-proxy SSO headers and RBAC roles from .hooman/org/people.json", async () => {
    const dir = makeTempDir("hooman-cockpit-rbac-");
    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify(
        {
          members: [
            {
              id: "viewer@acme.com",
              name: "Val Viewer",
              role: "viewer",
              channelIds: [],
              scopes: [],
              canApprove: false,
            },
            {
              id: "ops-user",
              name: "Otto Operator",
              role: "operator",
              channelIds: ["operator@acme.com"],
              scopes: ["ops"],
              canApprove: false,
            },
            {
              id: "approver-user",
              name: "Maya Approver",
              role: "approver",
              channelIds: ["approver@acme.com"],
              scopes: ["finance"],
              canApprove: true,
            },
            {
              id: "owner",
              name: "Acme Owner",
              role: "owner",
              channelIds: ["ceo@acme.com"],
              scopes: ["admin"],
              canApprove: true,
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: join(dir, "k.sqlite"),
      ledgerDb: join(dir, "l.sqlite"),
      artifactsDir: join(dir, "artifacts"),
      mcpConfigPath: join(dir, "mcp.json"),
      configPath: join(dir, "config.json"),
      trustProxyHeaders: true,
    });
    const approval = srv.inbox.enqueue({
      title: "Send Q1 Board Deck",
      summary: "Email deck to board members",
      toolName: "mcp:gmail",
    });

    const { host, port } = await srv.start();
    const base = `http://${host}:${port}`;

    try {
      expect(hasRequiredRole("admin", "approver")).toBe(true);
      expect(hasRequiredRole("approver", "operator")).toBe(true);
      expect(hasRequiredRole("operator", "viewer")).toBe(true);
      expect(hasRequiredRole("viewer", "operator")).toBe(false);

      // No proxy header -> 401
      expect((await fetch(`${base}/api/overview`)).status).toBe(401);

      // Unknown SSO user via Cf-Access header defaults to viewer
      const unknownMe = (await (
        await fetch(`${base}/api/auth/me`, {
          headers: {
            "cf-access-authenticated-user-email": "guest@acme.com",
          },
        })
      ).json()) as { user: { role: string; method: string } };
      expect(unknownMe.user.role).toBe("viewer");
      expect(unknownMe.user.method).toBe("proxy-sso");

      // Viewer can read overview, but is blocked (403) on operator/approver/admin mutations
      expect(
        (
          await fetch(`${base}/api/overview`, {
            headers: { "x-forwarded-email": "viewer@acme.com" },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${base}/api/workflows/run`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-email": "viewer@acme.com",
            },
            body: JSON.stringify({ name: "weekly-ops-brief" }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/api/approvals/decide`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-email": "viewer@acme.com",
            },
            body: JSON.stringify({ id: approval.id, decision: "allow" }),
          })
        ).status,
      ).toBe(403);

      // Operator (via X-Forwarded-User) can pass operator RBAC on /api/workflows/run (404 missing workflow, not 403)
      // but is blocked (403) on /api/approvals/decide and /api/connectors/configure
      expect(
        (
          await fetch(`${base}/api/workflows/run`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-user": "operator@acme.com",
            },
            body: JSON.stringify({ name: "non-existent" }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${base}/api/approvals/decide`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-user": "operator@acme.com",
            },
            body: JSON.stringify({ id: approval.id, decision: "allow" }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/api/connectors/configure`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-user": "operator@acme.com",
            },
            body: JSON.stringify({ id: "slack", env: {} }),
          })
        ).status,
      ).toBe(403);

      // Approver can decide approvals (200), but cannot configure connectors or save setup (403)
      expect(
        (
          await fetch(`${base}/api/approvals/decide`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-email": "approver@acme.com",
            },
            body: JSON.stringify({ id: approval.id, decision: "allow" }),
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${base}/api/connectors/configure`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-email": "approver@acme.com",
            },
            body: JSON.stringify({
              id: "slack",
              env: { SLACK_BOT_TOKEN: "xoxb-1", SLACK_TEAM_ID: "T1" },
            }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/api/setup/save`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-email": "approver@acme.com",
            },
            body: JSON.stringify({
              companyName: "Acme",
              provider: "ollama",
            }),
          })
        ).status,
      ).toBe(403);

      // Admin/owner can configure connectors and save setup (200)
      expect(
        (
          await fetch(`${base}/api/connectors/configure`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "cf-access-authenticated-user-email": "ceo@acme.com",
            },
            body: JSON.stringify({
              id: "slack",
              env: { SLACK_BOT_TOKEN: "xoxb-1", SLACK_TEAM_ID: "T1" },
            }),
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${base}/api/setup/save`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "cf-access-authenticated-user-email": "ceo@acme.com",
            },
            body: JSON.stringify({
              companyName: "Acme Corp",
              provider: "ollama",
            }),
          })
        ).status,
      ).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it("activates auth automatically from HOOMAN_CONSOLE_AUTH_TOKEN env var", async () => {
    const dir = makeTempDir("hooman-cockpit-env-");
    process.env.HOOMAN_CONSOLE_AUTH_TOKEN = "env-secret-token";
    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: join(dir, "k.sqlite"),
      ledgerDb: join(dir, "l.sqlite"),
      artifactsDir: join(dir, "artifacts"),
      mcpConfigPath: join(dir, "mcp.json"),
      configPath: join(dir, "config.json"),
    });
    const { host, port } = await srv.start();
    try {
      expect((await fetch(`http://${host}:${port}/api/overview`)).status).toBe(
        401,
      );
      expect(
        (
          await fetch(`http://${host}:${port}/api/overview`, {
            headers: { authorization: "Bearer env-secret-token" },
          })
        ).status,
      ).toBe(200);
    } finally {
      await srv.close();
    }
  });
});
