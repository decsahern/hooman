import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mcpJsonPath } from "../utils/paths.js";

export type ConnectorCategory =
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
};

export type BusinessConnector = {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  mcpServerName: string;
  command: string;
  args: string[];
  fields: ConnectorField[];
  setupHint: string;
};

export const BUSINESS_CONNECTOR_CATALOG: readonly BusinessConnector[] = [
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

export function checkConnectorStatuses(
  mcpFilePath: string = mcpJsonPath(),
): ConnectorStatus[] {
  const mcp = readMcpJson(mcpFilePath);
  return BUSINESS_CONNECTOR_CATALOG.map((connector) => {
    const serverEntry = mcp.mcpServers[connector.mcpServerName] as
      { env?: Record<string, string> } | undefined;
    const missingFields = connector.fields
      .filter((f) => {
        const inServer = serverEntry?.env?.[f.key]?.trim();
        const inEnv = process.env[f.key]?.trim();
        return !inServer && !inEnv;
      })
      .map((f) => f.key);

    const configured =
      connector.fields.length === 0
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
  const cleanEnv: Record<string, string> = {};
  for (const field of connector.fields) {
    const val = envValues[field.key]?.trim();
    if (val) {
      cleanEnv[field.key] = val;
    }
  }

  mcp.mcpServers[connector.mcpServerName] = {
    command: connector.command,
    args: connector.args,
    ...(Object.keys(cleanEnv).length > 0 ? { env: cleanEnv } : {}),
  };

  mkdirSync(dirname(mcpFilePath), { recursive: true });
  writeFileSync(mcpFilePath, `${JSON.stringify(mcp, null, 2)}\n`, "utf8");
  return connector;
}
