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
import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import type { CliCommandHost } from "../src/cli/harness-commands.js";
import { registerSyncCommands } from "../src/cli/sync-commands.js";
import {
  canAccessKnowledgeRecord,
  KnowledgeStore,
} from "../src/core/knowledge/index.js";
import { createMcpConfig, createMcpManager } from "../src/core/mcp/index.js";
import {
  buildMcpSyncRecordId,
  createKnowledgeStoreSink,
  harvestMcpSources,
  loadMcpSyncSources,
  loadSyncState,
  McpKnowledgeHarvester,
  resolveSafeSyncPath,
  saveSyncState,
  SyncSourceConfigSchema,
  syncSourcesJsonPath,
  syncStateJsonPath,
  type McpHarvestSummary,
} from "../src/core/sync/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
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

/**
 * Writes a minimal real stdio MCP server script using `@modelcontextprotocol/sdk`
 * so tests exercise `McpManager.callServerTool` and `registerSyncCommands` over
 * real stdio JSON-RPC transport.
 */
function writeFixtureMcpServerScript(dir: string): string {
  const scriptPath = join(dir, "fixture-mcp-server.mjs");
  const sdkMcpUrl = import.meta
    .resolve("@modelcontextprotocol/sdk/server/mcp.js");
  const sdkStdioUrl = import.meta
    .resolve("@modelcontextprotocol/sdk/server/stdio.js");
  const zodUrl = import.meta.resolve("zod");

  const code = `
import { McpServer } from ${JSON.stringify(sdkMcpUrl)};
import { StdioServerTransport } from ${JSON.stringify(sdkStdioUrl)};
import { z } from ${JSON.stringify(zodUrl)};

const server = new McpServer({
  name: "fixture-sync-mcp",
  version: "1.0.0",
});

server.registerTool(
  "list_tickets",
  {
    description: "List support tickets with cursor pagination",
    inputSchema: { cursor: z.string().optional() },
  },
  async ({ cursor }) => {
    if (!cursor) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              tickets: [
                {
                  id: "ZD-101",
                  subject: "SSO login timeout for acme.io",
                  description: "Escalated alongside ENG-77 for cto@acme.io.",
                  updated_at: "2026-12-10T08:00:00Z",
                  url: "https://acme.zendesk.example/tickets/101",
                },
              ],
              nextCursor: "zd-page-2",
            }),
          },
        ],
      };
    }
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            tickets: [
              {
                id: "ZD-102",
                subject: "Billing webhook retry check",
                description: "Follow-up check for acme.io billing.",
                updated_at: "2026-12-10T09:30:00Z",
              },
            ],
            nextCursor: "zd-page-3",
          }),
        },
      ],
    };
  },
);

server.registerTool(
  "get_runbook",
  {
    description: "Fetch markdown runbook",
    inputSchema: { slug: z.string().optional() },
  },
  async () => ({
    content: [
      {
        type: "text",
        text: "# SSO Incident Runbook\\n\\nCoordinate ENG-77 fixes with @oncall.",
      },
    ],
  }),
);

const transport = new StdioServerTransport();
await server.connect(transport);
`;
  writeFileSync(scriptPath, code, "utf8");
  return scriptPath;
}

describe("Declarative MCP Harvester & Sync State (Slice 2)", () => {
  it("validates .hooman/sync-sources.json strictly and blocks duplicate IDs, prototype keys, and path traversal", () => {
    const dir = createTempDir("hooman-sync-validate-");
    expect(loadMcpSyncSources(dir)).toEqual({ version: 1, sources: [] });

    // Path traversal rejected on config/state paths
    expect(() => resolveSafeSyncPath("../outside.json", dir)).toThrow(
      /Path traversal rejected/i,
    );
    expect(() =>
      resolveSafeSyncPath(join(dir, ".hooman") + "/../../escape.json", dir),
    ).toThrow(/Path traversal rejected/i);
    expect(() => loadSyncState("../evil-state.json", dir)).toThrow(
      /Path traversal rejected/i,
    );
    expect(() =>
      saveSyncState({ version: 1, connectors: {} }, "../evil-state.json", dir),
    ).toThrow(/Path traversal rejected/i);

    // Unsafe source IDs, tool names, dot-paths, and duplicate IDs
    expect(() =>
      SyncSourceConfigSchema.parse({
        sources: [
          {
            id: "../traversal",
            serverName: "jira",
            toolName: "search_issues",
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      SyncSourceConfigSchema.parse({
        sources: [
          {
            id: "jira-1",
            serverName: "jira/evil",
            toolName: "search_issues",
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      SyncSourceConfigSchema.parse({
        sources: [
          {
            id: "jira-1",
            serverName: "jira",
            toolName: "..\\exec",
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      SyncSourceConfigSchema.parse({
        sources: [
          {
            id: "jira-1",
            serverName: "jira",
            toolName: "search",
            itemPath: "__proto__.polluted",
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      SyncSourceConfigSchema.parse({
        sources: [
          { id: "dup-src", serverName: "jira", toolName: "list_a" },
          { id: "dup-src", serverName: "linear", toolName: "list_b" },
        ],
      }),
    ).toThrow(/Duplicate MCP sync source id/i);

    expect(() => buildMcpSyncRecordId("valid-source", "../etc/passwd")).toThrow(
      /Path traversal/i,
    );

    // Malformed JSON file throws descriptive error
    mkdirSync(join(dir, ".hooman"), { recursive: true });
    writeFileSync(syncSourcesJsonPath(dir), "{ broken json", "utf8");
    expect(() => loadMcpSyncSources(dir)).toThrow(/Invalid JSON/i);
  });

  it("persists multi-source incremental cursor & timestamp watermarks across runs and updates records idempotently", async () => {
    const dir = createTempDir("hooman-sync-cursors-");
    mkdirSync(join(dir, ".hooman"), { recursive: true });
    const statePath = syncStateJsonPath(dir);

    writeFileSync(
      syncSourcesJsonPath(dir),
      JSON.stringify(
        {
          version: 1,
          sources: [
            {
              id: "jira-sprint",
              serverName: "jira",
              toolName: "search_issues",
              args: { project: "ENG" },
              entityType: "project",
              itemPath: "issues",
              idField: "key",
              titleField: "fields.summary",
              bodyField: "fields.description",
              cursorField: "pagination.nextPage",
              cursorParam: "pageToken",
            },
            {
              id: "linear-deltas",
              serverName: "linear",
              toolName: "list_updates",
              entityType: "follow_up",
              sinceParam: "updatedAfter",
            },
            {
              id: "disabled-linear",
              serverName: "linear",
              toolName: "never_called",
              enabled: false,
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const seenCalls: Array<{
      server: string;
      tool: string;
      args: Record<string, unknown>;
    }> = [];

    const callTool = async (
      serverName: string,
      toolName: string,
      args: Record<string, unknown>,
    ): Promise<unknown> => {
      seenCalls.push({
        server: serverName,
        tool: toolName,
        args: { ...args },
      });

      if (serverName === "jira") {
        if (!args.pageToken) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  issues: [
                    {
                      key: "ENG-10",
                      fields: {
                        summary: "Initial queue worker",
                        description: "v1 queue design",
                        updated: "2026-12-01T10:00:00.000Z",
                      },
                    },
                  ],
                  pagination: { nextPage: "jira-cursor-p2" },
                }),
              },
            ],
          };
        }
        if (args.pageToken === "jira-cursor-p2") {
          return {
            structuredContent: {
              issues: [
                {
                  key: "ENG-10",
                  fields: {
                    summary: "Initial queue worker",
                    description: "v2 queue design with dead-letter retry",
                    updated: "2026-12-02T11:00:00.000Z",
                  },
                },
                {
                  key: "ENG-11",
                  fields: {
                    summary: "Add SQLite busy_timeout",
                    description: "Set 5000ms busy timeout",
                    updated: "2026-12-02T12:30:00.000Z",
                  },
                },
              ],
              pagination: { nextPage: "jira-cursor-p3" },
            },
          };
        }
        // End-of-stream empty delta on page 3 (no new nextPage returned)
        return {
          structuredContent: {
            issues: [],
          },
        };
      }

      if (serverName === "linear") {
        if (!args.updatedAfter) {
          return {
            items: [
              {
                id: "LIN-1",
                title: "Prepare Q1 launch checklist",
                body: "Draft checklist.",
                updatedAt: "2026-12-05T08:00:00.000Z",
              },
            ],
            next_cursor: "lin-cur-1",
          };
        }
        return {
          items: [
            {
              id: "LIN-2",
              title: "Finalize Q1 launch checklist",
              body: `Incremental sync since ${String(args.updatedAfter)} with cursor ${String(args.cursor)}`,
              updatedAt: "2026-12-06T09:15:00.000Z",
            },
          ],
          next_cursor: "lin-cur-2",
        };
      }

      throw new Error(`Unexpected server ${serverName}`);
    };

    const store = new KnowledgeStore(":memory:");
    const sink = createKnowledgeStoreSink(store);
    try {
      const harvester = new McpKnowledgeHarvester({
        cwd: dir,
        callTool,
        sink,
        statePath,
      });

      // Run 1: initial harvest with no prior cursors
      const run1 = await harvester.harvestAll();
      expect(run1.totalSources).toBe(2);
      expect(run1.succeededSources).toBe(2);
      expect(run1.totalItemsSynced).toBe(2);
      expect(seenCalls.some((c) => c.tool === "never_called")).toBe(false);
      expect(seenCalls[0]?.args).toEqual({ project: "ENG" });
      expect(seenCalls[1]?.args).toEqual({});

      const state1 = loadSyncState(statePath, dir);
      expect(state1.connectors["mcp:jira-sprint"]?.cursor).toBe(
        "jira-cursor-p2",
      );
      expect(state1.connectors["mcp:jira-sprint"]?.lastUpdatedWatermark).toBe(
        "2026-12-01T10:00:00.000Z",
      );
      expect(state1.connectors["mcp:linear-deltas"]?.cursor).toBe("lin-cur-1");
      expect(state1.connectors["mcp:linear-deltas"]?.lastUpdatedWatermark).toBe(
        "2026-12-05T08:00:00.000Z",
      );

      // Run 2: forwards persisted cursors + updatedAfter watermarks, updates ENG-10 idempotently
      const run2 = await harvester.harvestAll();
      expect(run2.succeededSources).toBe(2);
      expect(run2.totalItemsSynced).toBe(3);

      expect(seenCalls[2]?.args).toEqual({
        project: "ENG",
        pageToken: "jira-cursor-p2",
      });
      expect(seenCalls[3]?.args).toEqual({
        cursor: "lin-cur-1",
        updatedAfter: "2026-12-05T08:00:00.000Z",
      });

      // Only 4 unique records exist in KnowledgeStore (ENG-10 updated in place, not duplicated!)
      const allRecords = store.listRecords({ limit: 50 });
      expect(allRecords).toHaveLength(4);
      expect(
        store.getRecord("sync:mcp:jira-sprint:ENG-10")?.compiledTruth,
      ).toContain("v2 queue design with dead-letter retry");

      const state2 = loadSyncState(statePath, dir);
      expect(state2.connectors["mcp:jira-sprint"]?.cursor).toBe(
        "jira-cursor-p3",
      );
      expect(state2.connectors["mcp:jira-sprint"]?.itemsSynced).toBe(3);
      expect(state2.connectors["mcp:linear-deltas"]?.cursor).toBe("lin-cur-2");

      // Run 3 on jira-sprint alone: empty delta preserves last known cursor ("jira-cursor-p3")
      const run3Single = await harvester.harvestSource("jira-sprint");
      expect(run3Single?.ok).toBe(true);
      expect(run3Single?.itemsSynced).toBe(0);
      expect(run3Single?.cursor).toBe("jira-cursor-p3");
      expect(
        loadSyncState(statePath, dir).connectors["mcp:jira-sprint"]?.cursor,
      ).toBe("jira-cursor-p3");
    } finally {
      store.close();
    }
  });

  it("enforces org, role, and restricted ACL metadata in KnowledgeStore and extracts cross-tool entity graph links", async () => {
    const dir = createTempDir("hooman-sync-acl-graph-");
    const store = new KnowledgeStore(":memory:");
    const sink = createKnowledgeStoreSink(store);

    try {
      const summary = await harvestMcpSources({
        cwd: dir,
        statePath: syncStateJsonPath(dir),
        sink,
        sources: [
          {
            id: "hubspot-companies",
            serverName: "hubspot",
            toolName: "list_companies",
            entityType: "company",
            visibility: "org",
          },
          {
            id: "jira-ops",
            serverName: "jira",
            toolName: "list_issues",
            entityType: "project",
            visibility: "role",
            allowedRoles: ["Operator", "Approver"],
          },
          {
            id: "zendesk-support",
            serverName: "zendesk",
            toolName: "list_tickets",
            entityType: "follow_up",
            visibility: "org",
          },
          {
            id: "slack-exec-dm",
            serverName: "slack",
            toolName: "read_dm",
            entityType: "decision",
            visibility: "restricted",
            allowedActors: ["CFO@OurCo.com", "ceo@ourco.com"],
            sourceAcl: {
              channelId: "D099EXEC",
              classification: "board-confidential",
            },
          },
        ],
        callTool: async (serverName) => {
          if (serverName === "hubspot") {
            return {
              companies: [
                {
                  id: "comp-globex",
                  name: "Globex Systems",
                  description: "Enterprise manufacturing account.",
                  domain: "globex.io",
                  contactEmail: "dana@globex.io",
                },
              ],
            };
          }
          if (serverName === "jira") {
            return {
              issues: [
                {
                  key: "ENG-404",
                  summary: "ENG-404 Fix SAML assertion for Globex Systems",
                  description:
                    "Patch SAML clock skew affecting dana@globex.io on #512.",
                },
              ],
            };
          }
          if (serverName === "zendesk") {
            // Note: body does NOT repeat email/ticketKey; structured fields carry them!
            return {
              tickets: [
                {
                  id: "ZD-900",
                  subject: "Customer locked out of SSO",
                  body: "Urgent login failure reported by enterprise admin.",
                  requester_email: "dana@globex.io",
                  linked_jira: "ENG-404",
                  github_pr: "#512",
                },
              ],
            };
          }
          if (serverName === "slack") {
            return {
              messages: [
                {
                  id: "msg-77",
                  title: "Globex Systems renewal discount cap",
                  text: "Approve 15% cap once ENG-404 and ZD-900 close for globex.io.",
                },
              ],
            };
          }
          return {};
        },
      });

      expect(summary.succeededSources).toBe(4);
      expect(summary.totalItemsSynced).toBe(4);
      expect(summary.totalLinksCreated).toBeGreaterThan(0);

      const companyRec = store.getRecord(
        "sync:mcp:hubspot-companies:comp-globex",
      )!;
      const jiraRec = store.getRecord("sync:mcp:jira-ops:ENG-404", {
        role: "operator",
      })!;
      const zdRec = store.getRecord("sync:mcp:zendesk-support:ZD-900")!;
      const execRec = store.getRecord("sync:mcp:slack-exec-dm:msg-77", {
        actor: "cfo@ourco.com",
      })!;

      expect(companyRec.visibility).toBe("org");
      expect(jiraRec.visibility).toBe("role");
      expect(jiraRec.allowedRoles).toEqual(["operator", "approver"]);
      expect(execRec.visibility).toBe("restricted");
      expect(execRec.allowedActors).toEqual(["cfo@ourco.com", "ceo@ourco.com"]);
      expect(execRec.sourceAcl).toMatchObject({
        channelId: "D099EXEC",
        classification: "board-confidential",
        provider: "mcp",
        sourceId: "slack-exec-dm",
        serverName: "slack",
        toolName: "read_dm",
        itemId: "msg-77",
      });

      // Direct canAccessKnowledgeRecord assertions (fail-closed on omitted viewer)
      expect(canAccessKnowledgeRecord(companyRec)).toBe(true);
      expect(canAccessKnowledgeRecord(jiraRec)).toBe(false);
      expect(canAccessKnowledgeRecord(execRec)).toBe(false);
      expect(
        canAccessKnowledgeRecord(jiraRec, {
          actor: "ops@ourco.com",
          role: "operator",
        }),
      ).toBe(true);
      expect(
        canAccessKnowledgeRecord(execRec, {
          actor: "ops@ourco.com",
          role: "operator",
        }),
      ).toBe(false);
      expect(
        canAccessKnowledgeRecord(execRec, {
          actor: "cfo@ourco.com",
          role: "viewer",
        }),
      ).toBe(true);

      // Unauthenticated viewer graph traversal sees ONLY org records (company <-> zendesk via dana@globex.io / globex.io)
      const publicGraph = store.getEntityGraph(companyRec.id, { depth: 2 });
      expect(publicGraph.nodes.map((n) => n.id).sort()).toEqual(
        [companyRec.id, zdRec.id].sort(),
      );
      expect(publicGraph.edges.length).toBeGreaterThanOrEqual(1);

      // Operator sees org + role (company, zendesk, jira), still NOT restricted exec DM
      const operatorGraph = store.getEntityGraph(companyRec.id, {
        depth: 2,
        viewer: { actor: "ops@ourco.com", role: "operator" },
      });
      expect(operatorGraph.nodes.map((n) => n.id).sort()).toEqual(
        [companyRec.id, jiraRec.id, zdRec.id].sort(),
      );

      // Admin sees all 4 cross-linked entities across HubSpot, Jira, Zendesk, and Slack
      const adminGraph = store.getEntityGraph(companyRec.id, {
        depth: 2,
        viewer: { isAdmin: true },
      });
      expect(adminGraph.nodes.map((n) => n.id).sort()).toEqual(
        [companyRec.id, execRec.id, jiraRec.id, zdRec.id].sort(),
      );
    } finally {
      store.close();
    }
  });

  it("isolates failing MCP sources, blocks secret/traversal tool arguments, and redacts leaked credentials from payloads and errors", async () => {
    const dir = createTempDir("hooman-sync-security-");
    const statePath = syncStateJsonPath(dir);
    const store = new KnowledgeStore(":memory:");
    const sink = createKnowledgeStoreSink(store);

    const fakeGithubPat = ["ghp_", "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456"].join("");
    const fakeSlackToken = ["xoxb-", "123456789012-ABCDEFGHIJKLMNOPQRST"].join(
      "",
    );
    const fakeAnthropicKey = [
      "sk-ant-",
      "api03-abcdefghijklmnopqrstuvwxyz012345",
    ].join("");
    const fakeProdDbUrl = [
      "postgres://",
      "admin:superSecretPass",
      "@db.internal:5432/prod",
    ].join("");
    const fakeReplicaDbUrl = [
      "postgres://",
      "ro:pw123",
      "@replica.internal/analytics",
    ].join("");

    const invokedTools: string[] = [];

    try {
      const summary = await harvestMcpSources({
        cwd: dir,
        statePath,
        sink,
        sources: [
          {
            id: "secret-in-args",
            serverName: "http",
            toolName: "fetch_records",
            args: { authHeader: fakeGithubPat },
          },
          {
            id: "traversal-in-args",
            serverName: "fs",
            toolName: "read_file",
            args: { path: "../../etc/passwd" },
          },
          {
            id: "failing-server",
            serverName: "db",
            toolName: "query",
          },
          {
            id: "traversal-item-id",
            serverName: "poison",
            toolName: "list_items",
          },
          {
            id: "healthy-sanitized",
            serverName: "crm",
            toolName: "list_accounts",
            entityType: "company",
          },
        ],
        callTool: async (serverName, toolName) => {
          invokedTools.push(`${serverName}:${toolName}`);
          if (serverName === "db") {
            throw new Error(
              `Connection failed to ${fakeProdDbUrl} using Bearer ${fakeSlackToken}`,
            );
          }
          if (serverName === "poison") {
            return {
              items: [{ id: "../escape/vault", title: "Malicious ID" }],
            };
          }
          if (serverName === "crm") {
            return {
              items: [
                {
                  id: "acct-1",
                  title: "Northwind Traders",
                  description: `Webhook debug log leaked ${fakeAnthropicKey} and ${fakeReplicaDbUrl}`,
                  api_secret: "RAW_FIELD_SECRET_MUST_BE_STRIPPED",
                  url: "javascript:alert(1)",
                },
              ],
            };
          }
          return {};
        },
      });

      // Secret-in-args and traversal-in-args MUST be blocked BEFORE calling the MCP server!
      expect(invokedTools).not.toContain("http:fetch_records");
      expect(invokedTools).not.toContain("fs:read_file");

      expect(summary.totalSources).toBe(5);
      expect(summary.succeededSources).toBe(1);
      expect(summary.failedSources).toBe(4);
      expect(summary.totalItemsSynced).toBe(1);

      const byId = new Map(summary.results.map((r) => [r.sourceId, r]));
      expect(byId.get("secret-in-args")?.ok).toBe(false);
      expect(byId.get("secret-in-args")?.error).toContain("GitHub Token");
      expect(byId.get("secret-in-args")?.error).not.toContain(fakeGithubPat);

      expect(byId.get("traversal-in-args")?.ok).toBe(false);
      expect(byId.get("traversal-in-args")?.error).toMatch(/path traversal/i);

      expect(byId.get("failing-server")?.ok).toBe(false);
      expect(byId.get("failing-server")?.error).not.toContain(
        "superSecretPass",
      );
      expect(byId.get("failing-server")?.error).not.toContain(fakeSlackToken);
      expect(byId.get("failing-server")?.error).toContain("[REDACTED]");

      expect(byId.get("traversal-item-id")?.ok).toBe(false);
      expect(byId.get("traversal-item-id")?.error).toMatch(/Path traversal/i);

      // Healthy sibling source succeeded and had all secrets & unsafe javascript: URL scrubbed!
      expect(byId.get("healthy-sanitized")?.ok).toBe(true);
      const saved = store.getRecord("sync:mcp:healthy-sanitized:acct-1")!;
      expect(saved).not.toBeNull();
      expect(saved.compiledTruth).not.toContain(fakeAnthropicKey);
      expect(saved.compiledTruth).not.toContain("pw123");
      expect(saved.compiledTruth).not.toContain(
        "RAW_FIELD_SECRET_MUST_BE_STRIPPED",
      );
      expect(saved.compiledTruth).not.toContain("javascript:alert");
      expect(saved.compiledTruth).toContain("[REDACTED:ANTHROPIC_KEY]");

      // Persisted sync-state.json must also have zero raw secrets
      const rawStateJson = readFileSync(statePath, "utf8");
      expect(rawStateJson).not.toContain(fakeGithubPat);
      expect(rawStateJson).not.toContain(fakeSlackToken);
      expect(rawStateJson).not.toContain("superSecretPass");
    } finally {
      store.close();
    }
  });

  it("integrates directly with McpManager.callServerTool and executes registerSyncCommands (harvest --dry-run, --source, --json & status --json) over real stdio MCP", async () => {
    const workDir = createTempDir("hooman-sync-cli-e2e-");
    const hoomanDir = join(workDir, ".hooman");
    mkdirSync(hoomanDir, { recursive: true });

    const serverScript = writeFixtureMcpServerScript(workDir);
    const mcpJson = join(hoomanDir, "mcp.json");
    writeFileSync(
      mcpJson,
      JSON.stringify(
        {
          mcpServers: {
            support: {
              type: "stdio",
              command: process.execPath,
              args: [serverScript],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    writeFileSync(
      syncSourcesJsonPath(workDir),
      JSON.stringify(
        {
          version: 1,
          sources: [
            {
              id: "support-tickets",
              serverName: "support",
              toolName: "list_tickets",
              entityType: "follow_up",
              visibility: "org",
            },
            {
              id: "support-runbook",
              serverName: "support",
              toolName: "get_runbook",
              args: { slug: "sso-incident" },
              entityType: "note",
              visibility: "role",
              allowedRoles: ["operator"],
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const createTestProgram = () => {
      const logs: string[] = [];
      const errors: string[] = [];
      let exitCode: number | undefined;

      const host: CliCommandHost = {
        finalizeExit: (code: number) => {
          exitCode = code;
        },
        redirectLogs: () => {},
      };

      const program = new Command().name("hooman");
      // Verify strict 2-arg signature compatibility on registerSyncCommands
      const registrar: (p: Command, h: CliCommandHost) => void =
        registerSyncCommands;
      expect(typeof registrar).toBe("function");

      registerSyncCommands(program, host, {
        cwd: () => workDir,
        createManager: () => createMcpManager(createMcpConfig(mcpJson)),
      });

      const run = async (args: string[]) => {
        logs.length = 0;
        errors.length = 0;
        exitCode = undefined;
        const origLog = console.log;
        const origErr = console.error;
        console.log = (...items: unknown[]) => {
          logs.push(items.map(String).join(" "));
        };
        console.error = (...items: unknown[]) => {
          errors.push(items.map(String).join(" "));
        };
        try {
          await program.parseAsync(["node", "hooman", ...args]);
        } finally {
          console.log = origLog;
          console.error = origErr;
        }
        return {
          stdout: logs.join("\n"),
          stderr: errors.join("\n"),
          exitCode,
        };
      };

      return { program, run };
    };

    const { program, run } = createTestProgram();
    const syncCmd = program.commands.find((c) => c.name() === "sync");
    expect(syncCmd?.commands.map((c) => c.name())).toEqual([
      "harvest",
      "status",
    ]);

    // 1. --dry-run fetches & validates over real stdio MCP without creating SQLite or sync-state.json
    const dryRes = await run(["sync", "harvest", "--dry-run", "--json"]);
    expect(dryRes.exitCode).toBe(0);
    const drySummary = JSON.parse(dryRes.stdout) as McpHarvestSummary;
    expect(drySummary.dryRun).toBe(true);
    expect(drySummary.totalItemsSynced).toBe(2);
    expect(existsSync(syncStateJsonPath(workDir))).toBe(false);
    expect(existsSync(join(hoomanDir, "knowledge", "project.sqlite"))).toBe(
      false,
    );

    // 2. --source support-tickets harvests ONLY support-tickets and persists cursor "zd-page-2"
    const singleRes = await run([
      "sync",
      "harvest",
      "--source",
      "support-tickets",
      "--json",
    ]);
    expect(singleRes.exitCode).toBe(0);
    const singleSummary = JSON.parse(singleRes.stdout) as McpHarvestSummary;
    expect(singleSummary.totalSources).toBe(1);
    expect(singleSummary.totalItemsSynced).toBe(1);
    expect(singleSummary.results[0]?.cursor).toBe("zd-page-2");

    // 3. Full harvest runs incremental page 2 on support-tickets (using saved cursor "zd-page-2") + harvests support-runbook
    const fullRes = await run(["sync", "harvest"]);
    expect(fullRes.exitCode).toBe(0);
    expect(fullRes.stdout).toContain("ok\tsupport-tickets");
    expect(fullRes.stdout).toContain("cursor=zd-page-3");
    expect(fullRes.stdout).toContain("ok\tsupport-runbook");

    // 4. Verify SQLite KnowledgeStore records, ACLs, and cross-tool entity link (ZD-101 <-> runbook via ENG-77)
    const dbFile = join(hoomanDir, "knowledge", "project.sqlite");
    const store = new KnowledgeStore(dbFile);
    try {
      // Unauthenticated viewer sees ZD-101 and ZD-102 (org), NOT runbook (role=operator)
      expect(
        store
          .listRecords()
          .map((r) => r.id)
          .sort(),
      ).toEqual([
        "sync:mcp:support-tickets:ZD-101",
        "sync:mcp:support-tickets:ZD-102",
      ]);
      // Operator sees all 3 and entity graph links ZD-101 <-> runbook via ticket:ENG-77
      const operatorGraph = store.getEntityGraph(
        "sync:mcp:support-tickets:ZD-101",
        {
          depth: 2,
          viewer: { actor: "eng@acme.io", role: "operator" },
        },
      );
      expect(operatorGraph.nodes.map((n) => n.id)).toContain(
        "sync:mcp:support-runbook:" +
          operatorGraph.nodes
            .find((n) => n.id.startsWith("sync:mcp:support-runbook:"))
            ?.id.split(":")
            .at(-1),
      );
      expect(
        operatorGraph.edges.some((e) => e.evidence?.includes("ticket:ENG-77")),
      ).toBe(true);
    } finally {
      store.close();
    }

    // 5. sync status (--json and human-readable)
    const statusJsonRes = await run(["sync", "status", "--json"]);
    expect(statusJsonRes.exitCode).toBe(0);
    const statusPayload = JSON.parse(statusJsonRes.stdout) as {
      sources: Array<{
        id: string;
        visibility: string;
        watermark: { itemsSynced: number; cursor?: string } | null;
      }>;
    };
    expect(statusPayload.sources).toHaveLength(2);
    const ticketStatus = statusPayload.sources.find(
      (s) => s.id === "support-tickets",
    );
    expect(ticketStatus?.watermark?.itemsSynced).toBe(2);
    expect(ticketStatus?.watermark?.cursor).toBe("zd-page-3");

    const statusTextRes = await run(["sync", "status"]);
    expect(statusTextRes.exitCode).toBe(0);
    expect(statusTextRes.stdout).toContain("support-tickets");
    expect(statusTextRes.stdout).toContain("cursor=zd-page-3");
  }, 30_000);

  it("handles maxPages pagination with loop protection, template cursor/since args, explicit entity relations, malformed payloads, and CLI error exit codes", async () => {
    const dir = createTempDir("hooman-sync-edge-cases-");
    mkdirSync(join(dir, ".hooman"), { recursive: true });
    const statePath = syncStateJsonPath(dir);
    const store = new KnowledgeStore(":memory:");
    const sink = createKnowledgeStoreSink(store);

    try {
      const seenTemplateArgs: Array<Record<string, unknown>> = [];
      let pagedCalls = 0;

      // Circular object payload to verify stableJsonForHash & sanitizer never stack-overflow
      const circularItem: Record<string, unknown> = {
        title: "Circular diagnostic snapshot",
      };
      circularItem.selfRef = circularItem;

      const summary1 = await harvestMcpSources({
        cwd: dir,
        statePath,
        sink,
        sources: [
          {
            id: "multi-page-loop-safe",
            serverName: "pager",
            toolName: "list_pages",
            maxPages: 5,
          },
          {
            id: "template-args",
            serverName: "tmpl",
            toolName: "query_delta",
            args: {
              staticFilter: "active",
              afterToken: "${cursor}",
              modifiedSince: "${since}",
            },
          },
          {
            id: "malformed-and-relations",
            serverName: "weird",
            toolName: "dump",
          },
          {
            id: "empty-payload",
            serverName: "empty",
            toolName: "noop",
          },
        ],
        callTool: async (serverName, _toolName, args) => {
          if (serverName === "pager") {
            pagedCalls++;
            if (!args.cursor) {
              return {
                items: [
                  {
                    id: "p1",
                    title: "Parent architecture epic",
                    body: "Root architecture item.",
                  },
                ],
                nextCursor: "cur-loop",
              };
            }
            // Server returns the SAME cursor ("cur-loop") -> harvester must break loop after page 2!
            return {
              items: [
                {
                  id: "p2",
                  title: "Child implementation task",
                  body: "Subtask under parent.",
                  parentId: "p1",
                },
              ],
              nextCursor: "cur-loop",
            };
          }
          if (serverName === "tmpl") {
            seenTemplateArgs.push({ ...args });
            return {
              content: [
                {
                  type: "resource",
                  resource: {
                    text: JSON.stringify({
                      items: [
                        {
                          id: "t1",
                          title: "Template synced item",
                          body: "Synced via resource block.",
                          updatedAt: "2026-12-11T15:00:00.000Z",
                        },
                      ],
                      nextCursor: "tmpl-c2",
                    }),
                  },
                },
              ],
            };
          }
          if (serverName === "weird") {
            return {
              items: [
                null,
                undefined,
                circularItem,
                {
                  id: "blocker-1",
                  title: "Blocking migration task",
                  body: "Blocks child task.",
                  relations: [
                    {
                      toId: "sync:mcp:multi-page-loop-safe:p2",
                      relation: "blocks",
                      evidence: "migration dependency",
                    },
                  ],
                },
              ],
            };
          }
          return null;
        },
      });

      expect(summary1.failedSources).toBe(0);
      expect(summary1.succeededSources).toBe(4);
      // maxPages=5 stopped after 2 calls because page 2 repeated "cur-loop"
      expect(pagedCalls).toBe(2);

      // Run 1 template args omitted unresolved ${cursor} and ${since}
      expect(seenTemplateArgs[0]).toEqual({ staticFilter: "active" });

      // Run 2 substitutes ${cursor} and ${since} from persisted state, and resetCursor clears them
      await harvestMcpSources({
        cwd: dir,
        statePath,
        sink,
        sourceIds: ["template-args"],
        sources: [
          {
            id: "template-args",
            serverName: "tmpl",
            toolName: "query_delta",
            args: {
              staticFilter: "active",
              afterToken: "${cursor}",
              modifiedSince: "${since}",
            },
          },
        ],
        callTool: async (_s, _t, args) => {
          seenTemplateArgs.push({ ...args });
          return { items: [] };
        },
      });
      expect(seenTemplateArgs[1]).toEqual({
        staticFilter: "active",
        afterToken: "tmpl-c2",
        modifiedSince: "2026-12-11T15:00:00.000Z",
      });

      await harvestMcpSources({
        cwd: dir,
        statePath,
        sink,
        resetCursor: true,
        sourceIds: ["template-args"],
        sources: [
          {
            id: "template-args",
            serverName: "tmpl",
            toolName: "query_delta",
            args: {
              staticFilter: "active",
              afterToken: "${cursor}",
              modifiedSince: "${since}",
            },
          },
        ],
        callTool: async (_s, _t, args) => {
          seenTemplateArgs.push({ ...args });
          return { items: [] };
        },
      });
      expect(seenTemplateArgs[2]).toEqual({ staticFilter: "active" });

      // Explicit parentId -> belongs_to and relations -> blocks edges exist in KnowledgeStore graph
      const graph = store.getEntityGraph("sync:mcp:multi-page-loop-safe:p2", {
        depth: 2,
      });
      expect(graph.edges.some((e) => e.relation === "belongs_to")).toBe(true);
      expect(graph.edges.some((e) => e.relation === "blocks")).toBe(true);
    } finally {
      store.close();
    }

    // CLI error handling when .hooman/sync-sources.json is invalid
    writeFileSync(
      syncSourcesJsonPath(dir),
      JSON.stringify({
        sources: [{ id: "../bad", serverName: "x", toolName: "y" }],
      }),
      "utf8",
    );
    let cliExit: number | undefined;
    const cliOut: string[] = [];
    const program = new Command().name("hooman");
    registerSyncCommands(
      program,
      {
        finalizeExit: (code) => {
          cliExit = code;
        },
        redirectLogs: () => {},
      },
      { cwd: () => dir },
    );
    const origLog = console.log;
    console.log = (...items: unknown[]) =>
      cliOut.push(items.map(String).join(" "));
    try {
      await program.parseAsync(["node", "hooman", "sync", "harvest", "--json"]);
    } finally {
      console.log = origLog;
    }
    expect(cliExit).toBe(1);
    expect(JSON.parse(cliOut.join("\n"))).toMatchObject({ ok: false });
  });
});
