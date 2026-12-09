import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createConsoleServer,
  getCockpitSetupStatus,
  saveCockpitSetup,
} from "../src/console/index.js";
import { renderConsoleHtml } from "../src/console/ui.js";
import { Config } from "../src/core/config.js";
import {
  checkConnectorStatuses,
  listCustomMcpServers,
  removeMcpServer,
  saveConnectorToMcpConfig,
  saveCustomMcpServer,
} from "../src/core/connectors/index.js";
import {
  autoIngestWorkspaceContext,
  KnowledgeStore,
  redactSensitiveText,
} from "../src/core/knowledge/index.js";
import { McpTransportSchema } from "../src/core/mcp/types.js";
import {
  draftWorkflowFromDescription,
  loadWorkflows,
  saveWorkflowDefinition,
} from "../src/core/workflows/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("OS Connectors (Composio/Pipedream Hubs + Custom MCP URLs)", () => {
  it("saves streamable-http Composio hub and validates against McpTransportSchema", () => {
    const dir = makeTempDir("hooman-composio-");
    const mcpPath = join(dir, "mcp.json");

    const before = checkConnectorStatuses(mcpPath);
    const composioBefore = before.find((c) => c.id === "composio");
    expect(composioBefore?.configured).toBe(false);
    expect(composioBefore?.supportsDynamicOAuth).toBe(true);

    saveConnectorToMcpConfig(
      "composio",
      { COMPOSIO_API_KEY: "ak_test_12345" },
      mcpPath,
    );

    const after = checkConnectorStatuses(mcpPath);
    const composioAfter = after.find((c) => c.id === "composio");
    expect(composioAfter?.configured).toBe(true);
    expect(composioAfter?.missingFields).toEqual([]);

    const parsedJson = JSON.parse(readFileSync(mcpPath, "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    const transport = McpTransportSchema.parse(parsedJson.mcpServers.composio);
    expect(transport.type).toBe("streamable-http");
    if (transport.type === "streamable-http") {
      expect(transport.url).toBe("https://connect.composio.dev/mcp");
      expect(transport.headers?.["x-api-key"]).toBe("ak_test_12345");
    }
  });

  it("manages custom remote MCP servers while masking secrets in summaries", () => {
    const dir = makeTempDir("hooman-custom-mcp-");
    const mcpPath = join(dir, "mcp.json");

    const saved = saveCustomMcpServer(
      {
        name: "Acme Internal API!",
        url: "https://mcp.acme.example/mcp",
        apiKey: "super-secret-custom-token",
      },
      mcpPath,
    );
    expect(saved.name).toBe("acme-internal-api");
    expect(saved.hasAuthHeaders).toBe(true);

    const listed = listCustomMcpServers(mcpPath);
    expect(listed).toEqual([
      {
        name: "acme-internal-api",
        type: "streamable-http",
        url: "https://mcp.acme.example/mcp",
        hasAuthHeaders: true,
      },
    ]);
    expect(JSON.stringify(listed)).not.toContain("super-secret-custom-token");

    expect(removeMcpServer("acme-internal-api", mcpPath)).toBe(true);
    expect(listCustomMcpServers(mcpPath)).toEqual([]);
  });
});

describe("Managed AI Gateway (LiteLLM) setup & routing tiers", () => {
  it("configures LiteLLM gateway with fast, balanced, and deep routing tiers cleanly", () => {
    const dir = makeTempDir("hooman-litellm-");
    const configPath = join(dir, "config.json");

    const saved = saveCockpitSetup({
      cwd: dir,
      configPath,
      companyName: "SideKick OS",
      provider: "litellm",
      apiKey: "sk-litellm-virtual-client-key",
      baseUrl: "https://proxy.example.com/v1",
      modelId: "claude-sonnet-4-6",
      fastModelId: "gemini-3.5-flash",
      deepModelId: "claude-opus-4-6",
    });

    expect(saved.status.configured).toBe(true);
    expect(saved.status.provider).toBe("litellm");
    expect(saved.status.isManagedGateway).toBe(true);
    expect(saved.status.baseUrl).toBe("https://proxy.example.com/v1");
    expect(saved.status.routing?.fast).toContain("gemini-3.5-flash");
    expect(saved.status.routing?.balanced).toContain("claude-sonnet-4-6");
    expect(saved.status.routing?.deep).toContain("claude-opus-4-6");

    // Config must parse cleanly with core Hooman Config loader and map tiers
    const cfg = new Config(configPath);
    expect(cfg.resolveModelTier("fast")).toContain("gemini-3.5-flash");
    expect(cfg.resolveModelTier("balanced")).toContain("claude-sonnet-4-6");
    expect(cfg.resolveModelTier("deep")).toContain("claude-opus-4-6");

    const status = getCockpitSetupStatus({ cwd: dir, configPath });
    expect(JSON.stringify(status)).not.toContain("sk-litellm-virtual-client-key");
  });
});

describe("Plain-English Workflow Architect", () => {
  it("compiles finance/Xero/Gmail workflows with Composio satisfaction, approval gates, and valid YAML", () => {
    const dir = makeTempDir("hooman-arch-fin-");
    const workflowsDir = join(dir, ".hooman", "workflows");

    // Without Composio or Xero configured, both appear missing
    const draftMissing = draftWorkflowFromDescription({
      description:
        "Every Monday at 8am, pull overdue invoices from Xero, look up contacts in Apollo, and draft follow-up emails in Gmail for my approval.",
      availableConnectors: [
        { id: "composio", configured: false },
        { id: "accounting-xero", configured: false },
        { id: "google-workspace", configured: false },
      ],
    });

    expect(draftMissing.scheduleCron).toBe("0 8 * * 1");
    expect(draftMissing.requiresApproval).toBe(true);
    expect(draftMissing.missingConnectors.map((m) => m.keyword)).toEqual(
      expect.arrayContaining(["xero", "apollo", "gmail"]),
    );
    expect(
      draftMissing.definition.steps.some((s) => s.type === "approval"),
    ).toBe(true);

    // When Composio IS configured, Xero, Apollo, and Gmail resolve via Composio
    const draftConnected = draftWorkflowFromDescription({
      description:
        "Every Monday at 8am, pull overdue invoices from Xero, look up contacts in Apollo, and send chase emails in Gmail.",
      configuredConnectors: ["composio"],
    });
    expect(draftConnected.missingConnectors).toEqual([]);
    expect(draftConnected.connectors.every((c) => c.configured)).toBe(true);

    const saved = saveWorkflowDefinition({
      id: draftConnected.id,
      definition: draftConnected.definition,
      workflowsDir,
    });
    const loaded = loadWorkflows(workflowsDir);
    expect(loaded.length).toBe(1);
    expect(loaded[0]?.id).toBe(saved.id);
    expect(loaded[0]?.definition.steps.some((s) => s.type === "approval")).toBe(
      true,
    );
  });

  it("compiles read-only engineering/ops digest without unnecessary approval gates and blocks traversal IDs", () => {
    const dir = makeTempDir("hooman-arch-ops-");
    const draft = draftWorkflowFromDescription({
      name: "Daily Linear & Slack Triage",
      description:
        "Daily at 9am summarize open bugs in Linear and read Slack engineering channels.",
      configuredConnectors: ["linear", "slack"],
    });
    expect(draft.scheduleCron).toBe("0 9 * * *");
    expect(draft.requiresApproval).toBe(false);
    expect(draft.definition.steps.some((s) => s.type === "approval")).toBe(
      false,
    );

    expect(() =>
      saveWorkflowDefinition({
        id: "../../etc/passwd",
        definition: draft.definition,
        workflowsDir: join(dir, ".hooman", "workflows"),
      }),
    ).toThrow(/Workflow id/);
  });
});

describe("Zero-Setup Workspace Company Brain Auto-Ingestion", () => {
  it("ingests docs and org metadata safely, redacts tokens, skips .env, and stays idempotent", () => {
    const dir = makeTempDir("hooman-ingest-");
    writeFileSync(
      join(dir, "README.md"),
      "# Northstar Operating Handbook\nWe run weekly sprints.\nAPI key: sk-live-secret-token-value-123456\n",
    );
    writeFileSync(join(dir, ".env"), "LOCAL_ENV_SECRET_SENTINEL=do_not_index_this_value\n");
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, "docs", "onboarding.md"),
      "# Client Onboarding\nStep 1: connect Slack.\n",
    );
    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify({
        members: [{ id: "owner", name: "Alex CEO", role: "owner", scopes: ["all"] }],
      }),
    );
    writeFileSync(
      join(dir, ".hooman", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          composio: {
            type: "streamable-http",
            url: "https://connect.composio.dev/mcp",
            headers: { "x-api-key": "ak_super_secret_should_never_appear" },
          },
        },
      }),
    );

    const kDb = join(dir, "knowledge.sqlite");
    const store = new KnowledgeStore(kDb);
    try {
      const first = autoIngestWorkspaceContext({ cwd: dir, store });
      expect(first.ok).toBe(true);
      expect(first.filesScanned).toBe(4);
      expect(first.skippedFiles).toBeGreaterThanOrEqual(1); // .env

      const allRecords = store.listRecords({ limit: 50 });
      expect(allRecords.length).toBe(4);
      const serialized = JSON.stringify(allRecords);
      expect(serialized).toContain("Northstar Operating Handbook");
      expect(serialized).toContain("Alex CEO");
      expect(serialized).toContain("composio (streamable-http)");
      expect(serialized).not.toContain("do_not_index_this_value");
      expect(serialized).not.toContain("sk-live-secret-token-value-123456");
      expect(serialized).not.toContain("ak_super_secret_should_never_appear");

      // Idempotent second run does not duplicate records
      const second = autoIngestWorkspaceContext({ cwd: dir, store });
      expect(second.recordIds).toEqual(first.recordIds);
      expect(store.listRecords({ limit: 50 }).length).toBe(4);
    } finally {
      store.close();
    }

    expect(redactSensitiveText("Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc")).toContain(
      "[REDACTED_TOKEN]",
    );
  });
});

describe("Cockpit Server HTTP endpoints & RBAC + UI wiring", () => {
  it("exposes custom MCP, workflow architect, auto-ingest endpoints with RBAC and valid UI script", async () => {
    const dir = makeTempDir("hooman-cockpit-os-");
    writeFileSync(join(dir, "README.md"), "# Acme OS\nRunbook ready.\n");
    mkdirSync(join(dir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(dir, ".hooman", "org", "people.json"),
      JSON.stringify({
        members: [
          {
            id: "viewer1",
            name: "Viewer",
            email: "viewer@acme.test",
            role: "viewer",
            scopes: [],
          },
          {
            id: "op1",
            name: "Operator",
            email: "op@acme.test",
            role: "operator",
            scopes: ["ops"],
          },
          {
            id: "adm1",
            name: "Admin",
            email: "admin@acme.test",
            role: "admin",
            scopes: ["admin"],
          },
        ],
      }),
    );

    const kDb = join(dir, "knowledge.sqlite");
    const lDb = join(dir, "ledger.sqlite");
    const jDb = join(dir, "jobs.sqlite");
    const kpiDb = join(dir, "kpi.sqlite");
    const mcpPath = join(dir, "mcp.json");
    const cfgPath = join(dir, "config.json");

    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: kDb,
      ledgerDb: lDb,
      jobsDb: jDb,
      kpiDb,
      mcpConfigPath: mcpPath,
      configPath: cfgPath,
      trustProxyHeaders: true,
    });
    const { host, port } = await srv.start();
    try {
      const base = `http://${host}:${port}`;

      // Viewer cannot call operator or admin POST routes
      const viewerDraft = await fetch(`${base}/api/workflows/draft`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "viewer@acme.test",
        },
        body: JSON.stringify({ description: "Summarize Slack daily" }),
      });
      expect(viewerDraft.status).toBe(403);

      // Operator cannot mutate custom connectors (requires admin)
      const opCustomMcp = await fetch(`${base}/api/connectors/custom`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "op@acme.test",
        },
        body: JSON.stringify({
          name: "ops-mcp",
          url: "https://mcp.ops.example/mcp",
        }),
      });
      expect(opCustomMcp.status).toBe(403);

      // Admin adds custom MCP server and configures LiteLLM gateway
      const admCustomMcp = await fetch(`${base}/api/connectors/custom`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "admin@acme.test",
        },
        body: JSON.stringify({
          name: "ops-mcp",
          url: "https://mcp.ops.example/mcp",
          apiKey: "tok_abc123",
        }),
      });
      expect(admCustomMcp.status).toBe(200);

      // Operator runs auto-ingest and drafts + saves a playbook
      const opIngest = await fetch(`${base}/api/knowledge/auto-ingest`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "op@acme.test",
        },
        body: JSON.stringify({}),
      });
      expect(opIngest.status).toBe(200);
      const ingestPayload = (await opIngest.json()) as {
        ok: boolean;
        workspace: { recordsUpserted: number };
      };
      expect(ingestPayload.ok).toBe(true);
      expect(ingestPayload.workspace.recordsUpserted).toBeGreaterThanOrEqual(2);

      const opDraftRes = await fetch(`${base}/api/workflows/draft`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "op@acme.test",
        },
        body: JSON.stringify({
          name: "Weekly Xero Followup",
          description: "Every Monday pull Xero invoices and email reminders via Gmail",
        }),
      });
      expect(opDraftRes.status).toBe(200);
      const draftJson = (await opDraftRes.json()) as {
        ok: boolean;
        draft: { id: string; definition: unknown };
      };
      expect(draftJson.ok).toBe(true);

      const opSaveRes = await fetch(`${base}/api/workflows/save`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "op@acme.test",
        },
        body: JSON.stringify(draftJson.draft),
      });
      expect(opSaveRes.status).toBe(200);

      // Admin removes custom MCP server
      const admRemove = await fetch(`${base}/api/connectors/remove`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-email": "admin@acme.test",
        },
        body: JSON.stringify({ name: "ops-mcp" }),
      });
      expect(admRemove.status).toBe(200);
    } finally {
      await srv.close();
    }

    const html = renderConsoleHtml();
    expect(html).toContain("Managed AI Gateway (LiteLLM)");
    expect(html).toContain("Universal connector hubs");
    expect(html).toContain("Custom remote MCP server");
    expect(html).toContain("Build a playbook from plain English");
    expect(html).toContain("Index company context");
    expect(html).toContain("/api/workflows/draft");
    expect(html).toContain("/api/knowledge/auto-ingest");
  });
});
