import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectorStatus } from "../connectors/catalog.js";
import { localWorkflowsPath } from "../utils/paths.js";
import {
  WorkflowDefinitionSchema,
  type WorkflowDefinition,
  type WorkflowStep,
} from "./schema.js";

export type WorkflowConnectorRequirement = {
  keyword: string;
  appLabel: string;
  suggestedConnectorId: string;
  fallbackHubId?: string;
  configured: boolean;
  configuredVia?: string;
};

export type WorkflowDryRunRisk = "read-only" | "approval-gate" | "external-write";

export type WorkflowDryRunStep = {
  id: string;
  title: string;
  type: WorkflowStep["type"];
  risk: WorkflowDryRunRisk;
  summary: string;
};

export type WorkflowDraftResult = {
  id: string;
  name: string;
  description: string;
  scheduleCron?: string;
  scheduleLabel?: string;
  requiresApproval: boolean;
  connectors: WorkflowConnectorRequirement[];
  missingConnectors: WorkflowConnectorRequirement[];
  definition: WorkflowDefinition;
  dryRunPreview: WorkflowDryRunStep[];
  yaml: string;
};

export type DraftWorkflowInput = {
  description: string;
  name?: string;
  availableConnectors?: readonly Pick<ConnectorStatus, "id" | "configured">[];
  configuredConnectors?: readonly string[];
  requireApprovalForExternal?: boolean;
};

export type SaveWorkflowInput = {
  id: string;
  definition: WorkflowDefinition;
  workflowsDir?: string;
  overwrite?: boolean;
};

export type SaveWorkflowResult = {
  id: string;
  filePath: string;
  definition: WorkflowDefinition;
};

type ConnectorMatchRule = {
  keyword: string;
  pattern: RegExp;
  appLabel: string;
  catalogIds: readonly string[];
};

const CONNECTOR_MATCH_RULES: readonly ConnectorMatchRule[] = [
  {
    keyword: "xero",
    pattern: /\bxero\b/i,
    appLabel: "Xero",
    catalogIds: ["accounting-xero", "composio"],
  },
  {
    keyword: "quickbooks",
    pattern: /\bquickbooks?\b/i,
    appLabel: "QuickBooks",
    catalogIds: ["accounting-xero", "composio"],
  },
  {
    keyword: "stripe",
    pattern: /\bstripe\b/i,
    appLabel: "Stripe",
    catalogIds: ["billing-stripe-chargebee", "composio"],
  },
  {
    keyword: "chargebee",
    pattern: /\bchargebee\b/i,
    appLabel: "Chargebee",
    catalogIds: ["billing-stripe-chargebee", "composio"],
  },
  {
    keyword: "gmail",
    pattern: /\bgmail\b/i,
    appLabel: "Gmail",
    catalogIds: ["google-workspace", "composio"],
  },
  {
    keyword: "drive",
    pattern: /\b(?:google\s+)?drive\b/i,
    appLabel: "Google Drive",
    catalogIds: ["google-workspace", "composio"],
  },
  {
    keyword: "calendar",
    pattern: /\bcalendar\b/i,
    appLabel: "Calendar",
    catalogIds: ["google-workspace", "microsoft-365", "composio"],
  },
  {
    keyword: "outlook",
    pattern: /\boutlook\b|\bmicrosoft\s*365\b|\bm365\b/i,
    appLabel: "Microsoft 365",
    catalogIds: ["microsoft-365", "composio"],
  },
  {
    keyword: "teams",
    pattern: /\bmicrosoft\s+teams\b|\bms\s+teams\b/i,
    appLabel: "Microsoft Teams",
    catalogIds: ["microsoft-365", "composio"],
  },
  {
    keyword: "slack",
    pattern: /\bslack\b/i,
    appLabel: "Slack",
    catalogIds: ["slack", "composio"],
  },
  {
    keyword: "notion",
    pattern: /\bnotion\b/i,
    appLabel: "Notion",
    catalogIds: ["notion", "composio"],
  },
  {
    keyword: "hubspot",
    pattern: /\bhubspot\b/i,
    appLabel: "HubSpot",
    catalogIds: ["crm-pipedrive-hubspot", "composio"],
  },
  {
    keyword: "pipedrive",
    pattern: /\bpipedrive\b/i,
    appLabel: "Pipedrive",
    catalogIds: ["crm-pipedrive-hubspot", "composio"],
  },
  {
    keyword: "salesforce",
    pattern: /\bsalesforce\b/i,
    appLabel: "Salesforce",
    catalogIds: ["composio", "pipedream"],
  },
  {
    keyword: "apollo",
    pattern: /\bapollo\b/i,
    appLabel: "Apollo",
    catalogIds: ["composio", "pipedream"],
  },
  {
    keyword: "apify",
    pattern: /\bapify\b/i,
    appLabel: "Apify",
    catalogIds: ["apify", "composio"],
  },
  {
    keyword: "mailgun",
    pattern: /\bmailgun\b/i,
    appLabel: "Mailgun",
    catalogIds: ["composio", "pipedream"],
  },
  {
    keyword: "jira",
    pattern: /\bjira\b/i,
    appLabel: "Jira",
    catalogIds: ["atlassian-twg", "composio"],
  },
  {
    keyword: "confluence",
    pattern: /\bconfluence\b/i,
    appLabel: "Confluence",
    catalogIds: ["atlassian-twg", "composio"],
  },
  {
    keyword: "bitbucket",
    pattern: /\bbitbucket\b/i,
    appLabel: "Bitbucket",
    catalogIds: ["atlassian-twg", "composio"],
  },
  {
    keyword: "github",
    pattern: /\bgithub\b/i,
    appLabel: "GitHub",
    catalogIds: ["composio", "pipedream"],
  },
  {
    keyword: "linear",
    pattern: /\blinear\b/i,
    appLabel: "Linear",
    catalogIds: ["linear", "composio"],
  },
  {
    keyword: "zendesk",
    pattern: /\bzendesk\b/i,
    appLabel: "Zendesk",
    catalogIds: ["composio", "pipedream"],
  },
  {
    keyword: "composio",
    pattern: /\bcomposio\b/i,
    appLabel: "Composio Hub",
    catalogIds: ["composio"],
  },
];

const EXTERNAL_SIDE_EFFECT_RE =
  /\b(send|email|mail|post|publish|message|dm|notify|chase|follow[- ]?up|invoice|refund|charge|delete|update|create|merge|push|book|invite|outreach|sequence|write\s+back|reply)\b/i;

function slugifyWorkflowId(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "custom-playbook";
}

function deriveWorkflowName(description: string, explicitName?: string): string {
  if (explicitName?.trim()) {
    return explicitName.trim();
  }
  const firstSentence =
    description
      .trim()
      .split(/[\r\n.!?]+/)[0]
      ?.trim() ?? description.trim();
  const compact = firstSentence.slice(0, 72).trim();
  if (!compact) {
    return "Custom playbook";
  }
  return compact.charAt(0).toUpperCase() + compact.slice(1);
}

function parseHourFromMatch(hourStr: string, ampm?: string): number {
  let hour = Number.parseInt(hourStr, 10);
  if (!Number.isFinite(hour)) {
    return 8;
  }
  const mod = ampm?.toLowerCase();
  if (mod === "pm" && hour < 12) {
    hour += 12;
  } else if (mod === "am" && hour === 12) {
    hour = 0;
  }
  return Math.max(0, Math.min(23, hour));
}

function detectScheduleHint(description: string): {
  scheduleCron?: string;
  scheduleLabel?: string;
} {
  const timeMatch = /\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(
    description,
  );
  const hour = timeMatch
    ? parseHourFromMatch(timeMatch[1] ?? "8", timeMatch[3])
    : 8;
  const minute = timeMatch?.[2]
    ? Math.max(0, Math.min(59, Number.parseInt(timeMatch[2], 10) || 0))
    : 0;

  const weekdayMap: Array<{ pattern: RegExp; cronDow: number; label: string }> =
    [
      { pattern: /\bevery\s+monday\b|\bmondays?\b/i, cronDow: 1, label: "Mondays" },
      { pattern: /\bevery\s+tuesday\b|\btuesdays?\b/i, cronDow: 2, label: "Tuesdays" },
      {
        pattern: /\bevery\s+wednesday\b|\bwednesdays?\b/i,
        cronDow: 3,
        label: "Wednesdays",
      },
      {
        pattern: /\bevery\s+thursday\b|\bthursdays?\b/i,
        cronDow: 4,
        label: "Thursdays",
      },
      { pattern: /\bevery\s+friday\b|\bfridays?\b/i, cronDow: 5, label: "Fridays" },
    ];

  for (const day of weekdayMap) {
    if (day.pattern.test(description)) {
      const hh = String(hour).padStart(2, "0");
      const mm = String(minute).padStart(2, "0");
      return {
        scheduleCron: `${minute} ${hour} * * ${day.cronDow}`,
        scheduleLabel: `Weekly on ${day.label} at ${hh}:${mm}`,
      };
    }
  }

  if (/\bhourly\b|\bevery\s+hour\b/i.test(description)) {
    return { scheduleCron: "0 * * * *", scheduleLabel: "Hourly" };
  }

  if (/\bdaily\b|\bevery\s+(?:day|morning|weekday)\b/i.test(description)) {
    const isWeekdayOnly = /\bweekday\b/i.test(description);
    const hh = String(hour).padStart(2, "0");
    const mm = String(minute).padStart(2, "0");
    return {
      scheduleCron: `${minute} ${hour} * * ${isWeekdayOnly ? "1-5" : "*"}`,
      scheduleLabel: `${isWeekdayOnly ? "Weekdays" : "Daily"} at ${hh}:${mm}`,
    };
  }

  if (/\bweekly\b|\bevery\s+week\b/i.test(description)) {
    const hh = String(hour).padStart(2, "0");
    const mm = String(minute).padStart(2, "0");
    return {
      scheduleCron: `${minute} ${hour} * * 1`,
      scheduleLabel: `Weekly on Mondays at ${hh}:${mm}`,
    };
  }

  return {};
}

function serializeWorkflowToYaml(def: WorkflowDefinition): string {
  const lines: string[] = [];
  lines.push(`name: ${JSON.stringify(def.name)}`);
  if (def.description) {
    lines.push(`description: ${JSON.stringify(def.description)}`);
  }
  if (def.vars && Object.keys(def.vars).length > 0) {
    lines.push("vars:");
    for (const [k, v] of Object.entries(def.vars)) {
      lines.push(`  ${k}: ${JSON.stringify(v)}`);
    }
  }
  lines.push("steps:");
  for (const step of def.steps) {
    lines.push(`  - id: ${JSON.stringify(step.id)}`);
    lines.push(`    type: ${JSON.stringify(step.type)}`);
    if (step.type === "agent") {
      if (step.mode) {
        lines.push(`    mode: ${JSON.stringify(step.mode)}`);
      }
      lines.push(`    prompt: ${JSON.stringify(step.prompt)}`);
    } else if (step.type === "shell") {
      lines.push(`    command: ${JSON.stringify(step.command)}`);
    } else if (step.type === "approval") {
      lines.push(`    prompt: ${JSON.stringify(step.prompt)}`);
    } else if (step.type === "artifact") {
      lines.push(`    artifactType: ${JSON.stringify(step.artifactType)}`);
      lines.push(`    title: ${JSON.stringify(step.title)}`);
      lines.push(`    content: ${JSON.stringify(step.content)}`);
    } else if (step.type === "parallel") {
      lines.push("    tasks:");
      for (const task of step.tasks) {
        lines.push(`      - kind: ${JSON.stringify(task.kind)}`);
        lines.push(`        query: ${JSON.stringify(task.query)}`);
      }
    }
    if ("continueOnError" in step && step.continueOnError !== undefined) {
      lines.push(`    continueOnError: ${String(step.continueOnError)}`);
    }
    if (step.when) {
      lines.push(`    when: ${JSON.stringify(step.when)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Compiles a plain-English request into a validated declarative Hooman workflow
 * with connector requirement checks, mandatory approval gates for external writes,
 * and a human-readable dry-run simulation preview.
 */
export function draftWorkflowFromDescription(
  input: DraftWorkflowInput,
): WorkflowDraftResult {
  const description = input.description.trim();
  if (!description) {
    throw new Error("A plain-English workflow description is required.");
  }

  const name = deriveWorkflowName(description, input.name);
  const id = slugifyWorkflowId(input.name?.trim() || name);
  const { scheduleCron, scheduleLabel } = detectScheduleHint(description);

  const configuredIds = new Set<string>(
    (input.configuredConnectors ?? []).map((c) => c.trim()),
  );
  for (const conn of input.availableConnectors ?? []) {
    if (conn.configured) {
      configuredIds.add(conn.id);
    }
  }

  const connectors: WorkflowConnectorRequirement[] = [];
  for (const rule of CONNECTOR_MATCH_RULES) {
    if (!rule.pattern.test(description)) {
      continue;
    }
    const configuredVia = rule.catalogIds.find((cid) => configuredIds.has(cid));
    const fallbackHubId = rule.catalogIds.find(
      (cid) => cid === "composio" || cid === "pipedream",
    );
    connectors.push({
      keyword: rule.keyword,
      appLabel: rule.appLabel,
      suggestedConnectorId: rule.catalogIds[0] ?? "composio",
      ...(fallbackHubId ? { fallbackHubId } : {}),
      configured: Boolean(configuredVia),
      ...(configuredVia ? { configuredVia } : {}),
    });
  }

  const missingConnectors = connectors.filter((c) => !c.configured);
  const hasExternalSideEffect = EXTERNAL_SIDE_EFFECT_RE.test(description);
  const requiresApproval =
    input.requireApprovalForExternal !== false && hasExternalSideEffect;

  const toolNames =
    connectors.length > 0
      ? connectors.map((c) => c.appLabel).join(", ")
      : "workspace Knowledge Brain & configured tools";

  const steps: WorkflowStep[] = [
    {
      id: "gather-context",
      type: "agent",
      mode: "report-only",
      prompt: [
        `Read-only preparation for "${name}".`,
        `User goal: ${description}`,
        `Use ${toolNames} and the company Knowledge Brain to gather the exact records, context, and proposed actions.`,
        "Do NOT send emails, post messages, or mutate external systems in this step — output a concise structured action plan and exact draft payloads only.",
      ].join("\n"),
    },
    {
      id: "save-preview",
      type: "artifact",
      artifactType: "report",
      title: `${name} — Dry-Run Plan`,
      content: "{{steps.gather-context.output}}",
    },
  ];

  const dryRunPreview: WorkflowDryRunStep[] = [
    {
      id: "gather-context",
      title: "Gather context & prepare drafts (read-only)",
      type: "agent",
      risk: "read-only",
      summary: `Reads ${toolNames} and prepares exact candidate items/drafts without mutating external systems.`,
    },
    {
      id: "save-preview",
      title: "Save dry-run report artifact",
      type: "artifact",
      risk: "read-only",
      summary: `Writes "${name} — Dry-Run Plan" to durable workspace artifacts for inspection.`,
    },
  ];

  if (requiresApproval) {
    steps.push({
      id: "approve-execution",
      type: "approval",
      prompt: `Approve executing external actions prepared by "${name}" (${description})? Review the generated dry-run report first.`,
    });
    steps.push({
      id: "execute-actions",
      type: "agent",
      mode: "agent",
      prompt: [
        `Human approval granted for "${name}".`,
        "Execute ONLY the approved actions from the prepared plan below, logging exact record IDs and outcomes:",
        "{{steps.gather-context.output}}",
      ].join("\n\n"),
    });

    dryRunPreview.push({
      id: "approve-execution",
      title: "Human approval checkpoint",
      type: "approval",
      risk: "approval-gate",
      summary:
        "Pauses workflow execution until a human operator/approver clicks Allow in Approvals.",
    });
    dryRunPreview.push({
      id: "execute-actions",
      title: "Execute approved external actions",
      type: "agent",
      risk: "external-write",
      summary: `Performs only the approved updates/sends across ${toolNames}.`,
    });
  }

  const vars: Record<string, string> = {
    ...(scheduleCron ? { scheduleCron } : {}),
    ...(scheduleLabel ? { scheduleLabel } : {}),
  };

  const definition = WorkflowDefinitionSchema.parse({
    name,
    description,
    ...(Object.keys(vars).length > 0 ? { vars } : {}),
    steps,
  });

  const yaml = serializeWorkflowToYaml(definition);

  return {
    id,
    name,
    description,
    ...(scheduleCron ? { scheduleCron } : {}),
    ...(scheduleLabel ? { scheduleLabel } : {}),
    requiresApproval,
    connectors,
    missingConnectors,
    definition,
    dryRunPreview,
    yaml,
  };
}

/**
 * Validates and persists a workflow definition under `.hooman/workflows/<id>.yaml`.
 */
export function saveWorkflowDefinition(
  input: SaveWorkflowInput,
): SaveWorkflowResult {
  const cleanId = input.id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(cleanId)) {
    throw new Error(
      "Workflow id must start with a letter or digit and contain only lowercase letters, numbers, and hyphens.",
    );
  }
  const validated = WorkflowDefinitionSchema.parse(input.definition);
  const workflowsDir = input.workflowsDir ?? localWorkflowsPath();
  const filePath = join(workflowsDir, `${cleanId}.yaml`);

  if (input.overwrite === false && existsSync(filePath)) {
    throw new Error(`Workflow "${cleanId}" already exists.`);
  }

  mkdirSync(workflowsDir, { recursive: true });
  writeFileSync(filePath, serializeWorkflowToYaml(validated), "utf8");

  return {
    id: cleanId,
    filePath,
    definition: validated,
  };
}
