import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mcpJsonPath } from "../utils/paths.js";

export type ConnectorCategory =
  | "Connector Hubs"
  | "Communication & Email"
  | "CRM & Revenue"
  | "Engineering & Docs"
  | "Finance & Ops"
  | "Meetings";

export type ConnectorField = {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  optional?: boolean;
};

export type BusinessConnector = {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  mcpServerName: string;
  transport?: "stdio" | "streamable-http";
  command?: string;
  args?: string[];
  url?: string;
  headerKey?: string;
  headerPrefix?: string;
  urlFieldKey?: string;
  supportsDynamicOAuth?: boolean;
  fields: ConnectorField[];
  setupHint: string;
};

export const BUSINESS_CONNECTOR_CATALOG: readonly BusinessConnector[] = [
  {
    id: "composio",
    name: "Composio Universal Connector Hub (1,500+ apps)",
    category: "Connector Hubs",
    description:
      "1-click OAuth access to 1,500+ business apps (Xero, Apollo, HubSpot, Gmail, Slack, Notion, Linear, Stripe). Agents request OAuth links inline automatically.",
    mcpServerName: "composio",
    transport: "streamable-http",
    url: "https://connect.composio.dev/mcp",
    headerKey: "x-api-key",
    urlFieldKey: "COMPOSIO_MCP_URL",
    supportsDynamicOAuth: true,
    fields: [
      {
        key: "COMPOSIO_API_KEY",
        label: "Composio API Key",
        placeholder: "ak_...",
        secret: true,
      },
      {
        key: "COMPOSIO_MCP_URL",
        label: "Custom Composio MCP URL (optional)",
        placeholder: "https://connect.composio.dev/mcp",
        optional: true,
      },
    ],
    setupHint:
      "Paste your Composio API key once; end-users authorize Xero, Apollo, HubSpot, and more in 1 click without engineering help.",
  },
  {
    id: "pipedream",
    name: "Pipedream Connect MCP (3,000+ apps)",
    category: "Connector Hubs",
    description:
      "Managed OAuth token vault and 3,000+ pre-built SaaS actions/triggers exposed cleanly over MCP.",
    mcpServerName: "pipedream",
    transport: "streamable-http",
    url: "https://mcp.pipedream.com",
    headerKey: "authorization",
    headerPrefix: "Bearer ",
    urlFieldKey: "PIPEDREAM_MCP_URL",
    supportsDynamicOAuth: true,
    fields: [
      {
        key: "PIPEDREAM_API_KEY",
        label: "Pipedream Connect Token / API Key",
        placeholder: "pd_...",
        secret: true,
      },
      {
        key: "PIPEDREAM_MCP_URL",
        label: "Custom Pipedream MCP URL (optional)",
        placeholder: "https://mcp.pipedream.com",
        optional: true,
      },
    ],
    setupHint:
      "Ideal for customer-facing SaaS workflows with isolated per-user OAuth credentials.",
  },
  {
    id: "google-workspace",
    name: "Google Workspace (Gmail, Calendar, Drive)",
    category: "Communication & Email",
    description:
      "Read executive inbox threads, upcoming meetings, and shared Drive docs.",
    mcpServerName: "google-workspace",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-gdrive"],
    fields: [
      {
        key: "GOOGLE_CLIENT_ID",
        label: "Google OAuth Client ID",
        placeholder: "12345.apps.googleusercontent.com",
      },
      {
        key: "GOOGLE_CLIENT_SECRET",
        label: "Google OAuth Client Secret",
        placeholder: "GOCSPX-...",
        secret: true,
      },
    ],
    setupHint:
      "Connect OAuth credentials from Google Cloud Console or your Workspace admin.",
  },
  {
    id: "microsoft-365",
    name: "Microsoft 365 (Outlook, Calendar, SharePoint)",
    category: "Communication & Email",
    description:
      "Sync Outlook mail, Teams schedules, and OneDrive/SharePoint documents.",
    mcpServerName: "microsoft-365",
    command: "npx",
    args: ["-y", "@softeria/ms-365-mcp-server"],
    fields: [
      {
        key: "MS365_CLIENT_ID",
        label: "Azure App Client ID",
        placeholder: "00000000-0000-0000-0000-000000000000",
      },
      {
        key: "MS365_TENANT_ID",
        label: "Tenant ID",
        placeholder: "common",
      },
    ],
    setupHint: "Uses Microsoft Entra device/OAuth flow with read-first scopes.",
  },
  {
    id: "slack",
    name: "Slack (Channels, Threads & Briefings)",
    category: "Communication & Email",
    description:
      "Deliver morning briefings, capture public channel decisions, and run @Hooman approvals.",
    mcpServerName: "slack",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-slack"],
    fields: [
      {
        key: "SLACK_BOT_TOKEN",
        label: "Slack Bot Token",
        placeholder: "xoxb-...",
        secret: true,
      },
      {
        key: "SLACK_TEAM_ID",
        label: "Slack Team ID",
        placeholder: "T01234567",
      },
    ],
    setupHint:
      "Invite the bot only to approved public channels for fail-closed governance.",
  },
  {
    id: "atlassian-twg",
    name: "Atlassian Teamwork Graph (Jira, Confluence, Bitbucket)",
    category: "Engineering & Docs",
    description:
      "Unified graph across Jira tickets, Confluence specs, and Bitbucket pull requests.",
    mcpServerName: "atlassian-twg",
    command: "twg",
    args: ["mcp"],
    fields: [],
    setupHint:
      "Run `twg setup` once in your terminal to sign in via Atlassian OAuth.",
  },
  {
    id: "crm-pipedrive-hubspot",
    name: "CRM (HubSpot / Pipedrive)",
    category: "CRM & Revenue",
    description:
      "Track active deals, stalled opportunities, and customer renewal context.",
    mcpServerName: "crm",
    command: "npx",
    args: ["-y", "@hubspot/mcp-server"],
    fields: [
      {
        key: "CRM_API_TOKEN",
        label: "CRM Private App / API Token",
        placeholder: "pat-...",
        secret: true,
      },
    ],
    setupHint: "Recommended read-only scopes for pipeline & deal summaries.",
  },
  {
    id: "billing-stripe-chargebee",
    name: "Billing & MRR (Stripe / Chargebee)",
    category: "Finance & Ops",
    description:
      "Monitor MRR, churn anomalies, failed invoices, and refund approvals.",
    mcpServerName: "billing",
    command: "npx",
    args: ["-y", "@stripe/mcp"],
    fields: [
      {
        key: "STRIPE_SECRET_KEY",
        label: "Restricted Read/Refund API Key",
        placeholder: "rk_live_...",
        secret: true,
      },
    ],
    setupHint:
      "Use a restricted key and pair with `.hooman/policy.json` approval rules for refunds.",
  },
  {
    id: "accounting-xero",
    name: "Accounting (Xero / QuickBooks)",
    category: "Finance & Ops",
    description:
      "Pull cash position, aged payables/receivables, and monthly P&L highlights.",
    mcpServerName: "accounting",
    command: "npx",
    args: ["-y", "xero-mcp-server"],
    fields: [
      {
        key: "XERO_CLIENT_ID",
        label: "Xero Client ID",
        placeholder: "...",
      },
      {
        key: "XERO_CLIENT_SECRET",
        label: "Xero Client Secret",
        placeholder: "...",
        secret: true,
      },
    ],
    setupHint:
      "Start with read-only accounting scopes for executive briefings.",
  },
  {
    id: "notion",
    name: "Notion Workspace",
    category: "Engineering & Docs",
    description:
      "Search company SOPs, wikis, databases, and project documentation directly from Notion.",
    mcpServerName: "notion",
    command: "npx",
    args: ["-y", "@notionhq/notion-mcp-server"],
    fields: [
      {
        key: "NOTION_TOKEN",
        label: "Notion Internal Integration Token",
        placeholder: "ntn_...",
        secret: true,
      },
    ],
    setupHint:
      "Share only the Notion pages or databases your workspace team wants Hooman to index.",
  },
  {
    id: "linear",
    name: "Linear Issues & Roadmaps",
    category: "Engineering & Docs",
    description:
      "Track engineering cycles, triage bugs, and link customer issues to product roadmaps.",
    mcpServerName: "linear",
    transport: "streamable-http",
    url: "https://mcp.linear.app/mcp",
    headerKey: "authorization",
    headerPrefix: "Bearer ",
    fields: [
      {
        key: "LINEAR_API_KEY",
        label: "Linear Personal / OAuth Token",
        placeholder: "lin_api_...",
        secret: true,
      },
    ],
    setupHint:
      "Connect with a scoped Linear token or authorize Linear directly inside Composio.",
  },
  {
    id: "apify",
    name: "Apify Managed Actors (Web & Directory Automation)",
    category: "Finance & Ops",
    description:
      "Run maintained cloud scrapers and structured web extraction actors without maintaining local browser scripts.",
    mcpServerName: "apify",
    transport: "streamable-http",
    url: "https://mcp.apify.com",
    headerKey: "authorization",
    headerPrefix: "Bearer ",
    fields: [
      {
        key: "APIFY_TOKEN",
        label: "Apify API Token",
        placeholder: "apify_api_...",
        secret: true,
      },
    ],
    setupHint:
      "Offload web research, directory extraction, and monitoring to managed Apify actors.",
  },
  {
    id: "meetings-transcripts",
    name: "Meeting Notes & Transcripts",
    category: "Meetings",
    description:
      "Ingest meeting notes into Hooman's Knowledge Brain (Decisions, Follow-ups, People).",
    mcpServerName: "meetings",
    command: "hooman",
    args: ["knowledge", "mcp"],
    fields: [],
    setupHint:
      "Works out of the box using Chief of Staff Meeting Writeback or any transcript folder.",
  },
];

export type ConnectorStatus = BusinessConnector & {
  configured: boolean;
  missingFields: string[];
};

export type CustomMcpServerSummary = {
  name: string;
  type: "stdio" | "streamable-http" | "sse";
  url?: string;
  command?: string;
  hasAuthHeaders: boolean;
};

type RawServerEntry = {
  type?: unknown;
  command?: unknown;
  args?: unknown;
  env?: Record<string, string>;
  url?: unknown;
  headers?: Record<string, string>;
};

function readMcpJson(filePath: string): {
  mcpServers: Record<string, Record<string, unknown>>;
} {
  if (!existsSync(filePath)) {
    return { mcpServers: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
      mcpServers?: Record<string, Record<string, unknown>>;
    };
    return {
      mcpServers:
        parsed && typeof parsed.mcpServers === "object" && parsed.mcpServers
          ? parsed.mcpServers
          : {},
    };
  } catch {
    return { mcpServers: {} };
  }
}

function writeMcpJson(
  filePath: string,
  mcp: { mcpServers: Record<string, Record<string, unknown>> },
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(mcp, null, 2)}\n`, "utf8");
}

function findHeaderValue(
  headers: Record<string, string> | undefined,
  headerKey: string | undefined,
): string | undefined {
  if (!headers || !headerKey) {
    return undefined;
  }
  const needle = headerKey.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === needle && typeof v === "string" && v.trim()) {
      return v.trim();
    }
  }
  return undefined;
}

export function checkConnectorStatuses(
  mcpFilePath: string = mcpJsonPath(),
): ConnectorStatus[] {
  const mcp = readMcpJson(mcpFilePath);
  return BUSINESS_CONNECTOR_CATALOG.map((connector) => {
    const serverEntry = mcp.mcpServers[connector.mcpServerName] as
      | RawServerEntry
      | undefined;
    const isRemote = connector.transport === "streamable-http";
    const missingFields = connector.fields
      .filter((f) => {
        if (f.optional) {
          return false;
        }
        const inEnv = process.env[f.key]?.trim();
        if (isRemote) {
          if (f.key === connector.urlFieldKey) {
            const hasUrl =
              typeof serverEntry?.url === "string" &&
              serverEntry.url.trim().length > 0;
            return !hasUrl && !inEnv;
          }
          const inHeader = findHeaderValue(
            serverEntry?.headers,
            connector.headerKey,
          );
          const inServerEnv = serverEntry?.env?.[f.key]?.trim();
          return !inHeader && !inServerEnv && !inEnv;
        }
        const inServer = serverEntry?.env?.[f.key]?.trim();
        return !inServer && !inEnv;
      })
      .map((f) => f.key);

    const requiredFields = connector.fields.filter((f) => !f.optional);
    const configured =
      requiredFields.length === 0
        ? Boolean(serverEntry) || connector.id === "meetings-transcripts"
        : Boolean(serverEntry) && missingFields.length === 0;

    return {
      ...connector,
      configured,
      missingFields,
    };
  });
}

export function saveConnectorToMcpConfig(
  connectorId: string,
  envValues: Record<string, string>,
  mcpFilePath: string = mcpJsonPath(),
): BusinessConnector {
  const connector = BUSINESS_CONNECTOR_CATALOG.find(
    (c) => c.id === connectorId,
  );
  if (!connector) {
    throw new Error(`Unknown connector "${connectorId}".`);
  }

  const mcp = readMcpJson(mcpFilePath);

  if (connector.transport === "streamable-http") {
    const customUrl = connector.urlFieldKey
      ? envValues[connector.urlFieldKey]?.trim()
      : undefined;
    const resolvedUrl = customUrl || connector.url;
    if (!resolvedUrl || !/^https?:\/\//i.test(resolvedUrl)) {
      throw new Error(
        `Connector "${connector.id}" requires a valid http(s) MCP URL.`,
      );
    }

    const headers: Record<string, string> = {};
    for (const field of connector.fields) {
      if (field.key === connector.urlFieldKey) {
        continue;
      }
      const val = envValues[field.key]?.trim();
      if (val && connector.headerKey) {
        const prefix = connector.headerPrefix ?? "";
        const formatted =
          prefix && !val.toLowerCase().startsWith(prefix.toLowerCase())
            ? `${prefix}${val}`
            : val;
        headers[connector.headerKey] = formatted;
      }
    }

    mcp.mcpServers[connector.mcpServerName] = {
      type: "streamable-http",
      url: resolvedUrl,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };

    writeMcpJson(mcpFilePath, mcp);
    return connector;
  }

  const cleanEnv: Record<string, string> = {};
  for (const field of connector.fields) {
    const val = envValues[field.key]?.trim();
    if (val) {
      cleanEnv[field.key] = val;
    }
  }

  mcp.mcpServers[connector.mcpServerName] = {
    type: "stdio",
    command: connector.command ?? "npx",
    args: connector.args ?? [],
    ...(Object.keys(cleanEnv).length > 0 ? { env: cleanEnv } : {}),
  };

  writeMcpJson(mcpFilePath, mcp);
  return connector;
}

const CATALOG_SERVER_NAMES = new Set(
  BUSINESS_CONNECTOR_CATALOG.map((c) => c.mcpServerName),
);

/**
 * Lists custom MCP servers configured in `mcp.json` outside the built-in
 * connector catalog, masking credential values.
 */
export function listCustomMcpServers(
  mcpFilePath: string = mcpJsonPath(),
): CustomMcpServerSummary[] {
  const mcp = readMcpJson(mcpFilePath);
  const out: CustomMcpServerSummary[] = [];

  for (const name of Object.keys(mcp.mcpServers).sort((a, b) =>
    a.localeCompare(b),
  )) {
    if (CATALOG_SERVER_NAMES.has(name)) {
      continue;
    }
    const raw = mcp.mcpServers[name] as RawServerEntry | undefined;
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const rawUrl = typeof raw.url === "string" ? raw.url.trim() : undefined;
    const rawCommand =
      typeof raw.command === "string" ? raw.command.trim() : undefined;
    const type: CustomMcpServerSummary["type"] =
      raw.type === "sse"
        ? "sse"
        : raw.type === "streamable-http" || rawUrl
          ? "streamable-http"
          : "stdio";
    const hasAuthHeaders = Boolean(
      (raw.headers && Object.keys(raw.headers).length > 0) ||
        (raw.env && Object.keys(raw.env).length > 0),
    );
    out.push({
      name,
      type,
      ...(rawUrl ? { url: rawUrl } : {}),
      ...(rawCommand ? { command: rawCommand } : {}),
      hasAuthHeaders,
    });
  }

  return out;
}

/**
 * Adds or updates a custom remote `streamable-http` MCP server in `mcp.json`.
 */
export function saveCustomMcpServer(
  input: {
    name: string;
    url: string;
    apiKey?: string;
    headerName?: string;
    headerPrefix?: string;
  },
  mcpFilePath: string = mcpJsonPath(),
): CustomMcpServerSummary {
  const cleanName = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleanName) {
    throw new Error("A valid server name (letters, numbers, hyphens) is required.");
  }

  const cleanUrl = input.url.trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(cleanUrl);
  } catch {
    throw new Error("A valid http(s) MCP endpoint URL is required.");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("Custom MCP URL must start with http:// or https://.");
  }

  const headers: Record<string, string> = {};
  const cleanKey = input.apiKey?.trim();
  if (cleanKey) {
    const headerName = (input.headerName?.trim() || "authorization").toLowerCase();
    const prefix =
      input.headerPrefix !== undefined
        ? input.headerPrefix
        : headerName === "authorization"
          ? "Bearer "
          : "";
    headers[headerName] =
      prefix && !cleanKey.toLowerCase().startsWith(prefix.toLowerCase())
        ? `${prefix}${cleanKey}`
        : cleanKey;
  }

  const mcp = readMcpJson(mcpFilePath);
  mcp.mcpServers[cleanName] = {
    type: "streamable-http",
    url: cleanUrl,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
  writeMcpJson(mcpFilePath, mcp);

  return {
    name: cleanName,
    type: "streamable-http",
    url: cleanUrl,
    hasAuthHeaders: Object.keys(headers).length > 0,
  };
}

/** Removes an MCP server entry by name from `mcp.json`. */
export function removeMcpServer(
  serverName: string,
  mcpFilePath: string = mcpJsonPath(),
): boolean {
  const cleanName = serverName.trim();
  if (!cleanName) {
    return false;
  }
  const mcp = readMcpJson(mcpFilePath);
  if (!Object.prototype.hasOwnProperty.call(mcp.mcpServers, cleanName)) {
    return false;
  }
  delete mcp.mcpServers[cleanName];
  writeMcpJson(mcpFilePath, mcp);
  return true;
}
