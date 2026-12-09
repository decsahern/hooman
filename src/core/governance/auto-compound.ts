import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { ledgerDbPath } from "../utils/paths.js";
import {
  ExecutionLedger,
  type LedgerEventRow,
  type LedgerEventType,
} from "./ledger.js";

const DEFAULT_SINCE_DAYS = 14;
const DEFAULT_MIN_OCCURRENCES = 2;
const DEFAULT_QUERY_LIMIT = 1000;

const FAILED_TOOL_DECISION_PATTERN =
  /\b(?:fail(?:ed|ure)?|error|denied|blocked|timeout|timed out|exception|rejected)\b/i;

const SECRET_REASON_PATTERN =
  /\b(?:secret|credential|api key|access key|token|private key|password|pem)\b/i;

const HOOK_CONFIG_REASON_PATTERN =
  /\b(?:timed out|timeout|not found|enoent|hook config|exit 127)\b/i;

export type CompoundProposalRisk = "low" | "medium";

export type CompoundProposal = {
  id: string;
  title: string;
  targetFile: string;
  rationale: string;
  occurrences: number;
  suggestedMarkdown: string;
  risk: CompoundProposalRisk;
  eventType: LedgerEventType;
  toolName?: string;
  normalizedReason: string;
  firstSeenAt: string;
  lastSeenAt: string;
  sampleActors?: string[];
};

export type GenerateAutoCompoundProposalsOptions = {
  ledgerDb?: string;
  sinceDays?: number;
  minOccurrences?: number;
  limit?: number;
};

type EventCluster = {
  key: string;
  eventType: LedgerEventType;
  toolName?: string;
  normalizedReason: string;
  sampleReason: string;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  actors: Set<string>;
};

function extractRawReason(row: LedgerEventRow): string {
  if (row.decision && row.decision.trim()) {
    return row.decision.trim();
  }
  const metaError = row.metadata?.error;
  if (typeof metaError === "string" && metaError.trim()) {
    return metaError.trim();
  }
  const metaReason = row.metadata?.reason;
  if (typeof metaReason === "string" && metaReason.trim()) {
    return metaReason.trim();
  }
  return "unspecified failure";
}

function firstLineSummary(raw: string, maxLength = 200): string {
  const firstLine = (raw.split(/\r?\n/)[0] ?? raw).trim();
  if (firstLine.length <= maxLength) {
    return firstLine;
  }
  return `${firstLine.slice(0, maxLength - 1)}…`;
}

/**
 * Normalizes a failure/block reason so repeated occurrences of the same root
 * cause cluster together cleanly despite varying timestamps, IDs, or line numbers.
 */
export function normalizeCompoundReason(raw: string): string {
  const line = firstLineSummary(raw, 240).toLowerCase();
  const normalized = line
    .replace(/\d{4}-\d{2}-\d{2}t[\d:.+-]+z?/gi, "<timestamp>")
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      "<uuid>",
    )
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hash>")
    .replace(/:\d+(?::\d+)?/g, ":<line>")
    .replace(/\b\d{4,}\b/g, "<num>")
    .replace(/\s+/g, " ")
    .replace(/^[\s:;.,-]+|[\s:;.,-]+$/g, "");

  return normalized.slice(0, 140) || "unspecified";
}

function isFailedToolCall(row: LedgerEventRow): boolean {
  if (row.eventType !== "tool_call") {
    return false;
  }
  if (row.metadata?.ok === false || row.metadata?.failed === true) {
    return true;
  }
  if (typeof row.metadata?.error === "string" && row.metadata.error.trim()) {
    return true;
  }
  if (row.decision && FAILED_TOOL_DECISION_PATTERN.test(row.decision)) {
    return true;
  }
  return false;
}

function selectTargetAndRisk(cluster: EventCluster): {
  targetFile: string;
  risk: CompoundProposalRisk;
  title: string;
  suggestedMarkdown: string;
} {
  const toolLabel = cluster.toolName ?? "workflow";

  if (cluster.eventType === "policy_deny") {
    if (SECRET_REASON_PATTERN.test(cluster.sampleReason)) {
      return {
        targetFile: "PR_REVIEW_LESSONS.md",
        risk: "low",
        title: `Codify secret-hygiene lesson for ${toolLabel}`,
        suggestedMarkdown: [
          `### Secret hygiene guardrail (${toolLabel})`,
          "",
          `- **Observed pattern:** Blocked ${cluster.occurrences}x by policy (\`${cluster.sampleReason}\`).`,
          "- **Prevention:** Never pass literal credentials to tool arguments or commit them to source files. Use `${ENV_VAR}` placeholders and install Git hooks (`hooman hooks install-git`).",
        ].join("\n"),
      };
    }

    return {
      targetFile: ".hooman/policy.json",
      risk: "medium",
      title: `Review repeated policy denial on ${toolLabel}`,
      suggestedMarkdown: [
        `### Policy review proposal: \`${toolLabel}\``,
        "",
        `- **Observed pattern:** \`policy_deny\` triggered ${cluster.occurrences}x with reason: \`${cluster.sampleReason}\`.`,
        "- **Action:** Confirm whether `.hooman/policy.json` should keep this hard deny (and document the safe alternative in `PR_REVIEW_LESSONS.md`) or narrow the rule pattern to reduce false-positive friction.",
      ].join("\n"),
    };
  }

  if (cluster.eventType === "hook_block") {
    if (HOOK_CONFIG_REASON_PATTERN.test(cluster.sampleReason)) {
      return {
        targetFile: ".hooman/hooks.json",
        risk: "medium",
        title: `Stabilize flaky/failing hook blocking ${toolLabel}`,
        suggestedMarkdown: [
          `### Hook reliability proposal: \`${toolLabel}\``,
          "",
          `- **Observed pattern:** \`hook_block\` fired ${cluster.occurrences}x with \`${cluster.sampleReason}\`.`,
          "- **Action:** Review `.hooman/hooks.json` timeout, command path, and `failClosed` configuration so legitimate work is not blocked by environment drift.",
        ].join("\n"),
      };
    }

    return {
      targetFile: "PR_REVIEW_LESSONS.md",
      risk: "low",
      title: `Add review lesson for repeated ${toolLabel} hook block`,
      suggestedMarkdown: [
        `### Recurring verification failure (${toolLabel})`,
        "",
        `- **Observed pattern:** Blocked ${cluster.occurrences}x by lifecycle hook (\`${cluster.sampleReason}\`).`,
        "- **Prevention:** Address this invariant before calling tools or pushing changes; keep local pre-push verification enabled (`hooman hooks install-git`).",
      ].join("\n"),
    };
  }

  // Recurring failed tool_call
  return {
    targetFile: "PR_REVIEW_LESSONS.md",
    risk: "low",
    title: `Document workaround for recurring ${toolLabel} failure`,
    suggestedMarkdown: [
      `### Recurring tool failure (${toolLabel})`,
      "",
      `- **Observed pattern:** Tool \`${toolLabel}\` failed ${cluster.occurrences}x (\`${cluster.sampleReason}\`).`,
      "- **Prevention:** Validate preconditions and inputs before invoking this tool, and codify a pre-check if the failure stems from workspace state.",
    ].join("\n"),
  };
}

/**
 * Queries `ExecutionLedger` for repeated `policy_deny`, `hook_block`, and
 * recurring failed `tool_call` patterns, clusters them by
 * `(eventType, toolName, normalizedReason)`, and emits structured
 * `CompoundProposal` items ready to queue into the Cockpit Approval Inbox.
 */
export function generateAutoCompoundProposals(
  options: GenerateAutoCompoundProposalsOptions = {},
): CompoundProposal[] {
  const dbPath = options.ledgerDb ?? ledgerDbPath();
  if (dbPath !== ":memory:" && !existsSync(dbPath)) {
    return [];
  }

  const sinceDays =
    typeof options.sinceDays === "number" &&
    Number.isFinite(options.sinceDays) &&
    options.sinceDays > 0
      ? options.sinceDays
      : DEFAULT_SINCE_DAYS;
  const minOccurrences = Math.max(
    1,
    Math.floor(options.minOccurrences ?? DEFAULT_MIN_OCCURRENCES),
  );
  const sinceIso = new Date(
    Date.now() - sinceDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  let events: LedgerEventRow[] = [];
  const ledger = new ExecutionLedger(dbPath);
  try {
    const policyDenies = ledger.query({
      sinceIso,
      eventType: "policy_deny",
      limit: DEFAULT_QUERY_LIMIT,
    });
    const hookBlocks = ledger.query({
      sinceIso,
      eventType: "hook_block",
      limit: DEFAULT_QUERY_LIMIT,
    });
    const failedTools = ledger
      .query({
        sinceIso,
        eventType: "tool_call",
        limit: DEFAULT_QUERY_LIMIT,
      })
      .filter(isFailedToolCall);

    events = [...policyDenies, ...hookBlocks, ...failedTools];
  } finally {
    ledger.close();
  }

  const clusters = new Map<string, EventCluster>();

  for (const row of events) {
    const rawReason = extractRawReason(row);
    const normalizedReason = normalizeCompoundReason(rawReason);
    const toolKey = (row.toolName ?? "unknown").toLowerCase();
    const key = `${row.eventType}::${toolKey}::${normalizedReason}`;

    const existing = clusters.get(key);
    if (!existing) {
      const actors = new Set<string>();
      if (row.actor) {
        actors.add(row.actor);
      }
      clusters.set(key, {
        key,
        eventType: row.eventType,
        ...(row.toolName ? { toolName: row.toolName } : {}),
        normalizedReason,
        sampleReason: firstLineSummary(rawReason),
        occurrences: 1,
        firstSeenAt: row.timestamp,
        lastSeenAt: row.timestamp,
        actors,
      });
    } else {
      existing.occurrences += 1;
      if (row.timestamp < existing.firstSeenAt) {
        existing.firstSeenAt = row.timestamp;
      }
      if (row.timestamp > existing.lastSeenAt) {
        existing.lastSeenAt = row.timestamp;
      }
      if (row.actor) {
        existing.actors.add(row.actor);
      }
    }
  }

  const proposals: CompoundProposal[] = [];

  for (const cluster of clusters.values()) {
    if (cluster.occurrences < minOccurrences) {
      continue;
    }

    const id = `compound-${createHash("sha256").update(cluster.key).digest("hex").slice(0, 12)}`;
    const { targetFile, risk, title, suggestedMarkdown } =
      selectTargetAndRisk(cluster);
    const sampleActors = [...cluster.actors].sort((a, b) => a.localeCompare(b));
    const toolText = cluster.toolName
      ? `tool "${cluster.toolName}"`
      : "an agent action";

    proposals.push({
      id,
      title,
      targetFile,
      rationale: `Detected ${cluster.occurrences} recurring "${cluster.eventType}" events on ${toolText} in the last ${sinceDays} day(s): "${cluster.sampleReason}".`,
      occurrences: cluster.occurrences,
      suggestedMarkdown,
      risk,
      eventType: cluster.eventType,
      ...(cluster.toolName ? { toolName: cluster.toolName } : {}),
      normalizedReason: cluster.normalizedReason,
      firstSeenAt: cluster.firstSeenAt,
      lastSeenAt: cluster.lastSeenAt,
      ...(sampleActors.length > 0 ? { sampleActors } : {}),
    });
  }

  proposals.sort((a, b) => {
    if (b.occurrences !== a.occurrences) {
      return b.occurrences - a.occurrences;
    }
    const tsCmp = b.lastSeenAt.localeCompare(a.lastSeenAt);
    if (tsCmp !== 0) {
      return tsCmp;
    }
    return a.id.localeCompare(b.id);
  });

  if (typeof options.limit === "number" && options.limit >= 0) {
    return proposals.slice(0, options.limit);
  }
  return proposals;
}
