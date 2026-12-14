import { deriveToolResources } from "../approvals/allowlist.js";
import { matchWildcard } from "../approvals/wildcard.js";
import { normalizeUserPath } from "../utils/normalize-user-path.js";
import type { EffectivePolicy, PolicyRule } from "./schema.js";
import { scanToolInputForSecrets } from "./secret-scan.js";

export type PolicyDecision =
  | { decision: "allow" }
  | { decision: "deny"; reason: string; matchedRule?: PolicyRule }
  | { decision: "require_approval"; reason: string; matchedRule?: PolicyRule };

function serializeInputCandidate(input: unknown): string {
  if (typeof input === "string") {
    return input;
  }
  try {
    return JSON.stringify(input) ?? "";
  } catch {
    return String(input ?? "");
  }
}

function normalizePathForMatch(value: string): string {
  return value.replaceAll("\\", "/");
}

function extractMultiEditPaths(toolName: string, toolInput: unknown): string[] {
  if (
    toolName !== "edit_multiple_files" ||
    !toolInput ||
    typeof toolInput !== "object"
  ) {
    return [];
  }
  const edits = (toolInput as { edits?: unknown }).edits;
  if (!Array.isArray(edits)) {
    return [];
  }
  const out: string[] = [];
  for (const item of edits) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const rec = item as { path?: unknown; new_path?: unknown };
    for (const raw of [rec.path, rec.new_path]) {
      if (typeof raw === "string" && raw.trim()) {
        out.push(raw.trim());
        out.push(normalizeUserPath(raw));
      }
    }
  }
  return out;
}

function matchesRule(
  rule: PolicyRule,
  toolName: string,
  resources: readonly string[],
  serializedInput: string,
): boolean {
  if (!matchWildcard(toolName, rule.tool)) {
    return false;
  }
  const pattern = rule.pattern ?? "*";
  if (pattern === "*") {
    return true;
  }
  const normalizedPattern = normalizePathForMatch(pattern);
  if (rule.tool.includes("*") && matchWildcard(toolName, pattern)) {
    return true;
  }
  for (const resource of resources) {
    const normalizedResource = normalizePathForMatch(resource);
    if (
      matchWildcard(resource, pattern) ||
      matchWildcard(normalizedResource, normalizedPattern)
    ) {
      return true;
    }
  }
  if (
    serializedInput &&
    (matchWildcard(serializedInput, pattern) ||
      matchWildcard(normalizePathForMatch(serializedInput), normalizedPattern))
  ) {
    return true;
  }
  return false;
}

/**
 * Deterministically evaluates a tool call against the merged policy.
 * Order of precedence:
 *   1. `deny` rules (hard block — never bypassable by yolo/allowlist)
 *   2. `secretScan` (blocks or forces approval when credentials are detected)
 *   3. `requireApproval` rules (forces human approval even under `--yolo`)
 */
export function evaluatePolicy(
  toolName: string,
  toolInput: unknown,
  policy: EffectivePolicy,
): PolicyDecision {
  const derived = deriveToolResources(toolName, toolInput).values;
  const extraEditPaths = extractMultiEditPaths(toolName, toolInput);
  const resources =
    extraEditPaths.length > 0 ? [...derived, ...extraEditPaths] : derived;
  const serializedInput = serializeInputCandidate(toolInput);

  for (const rule of policy.deny) {
    if (matchesRule(rule, toolName, resources, serializedInput)) {
      const reason =
        rule.reason ??
        `Blocked by policy deny rule (${rule.tool}${rule.pattern ? `: ${rule.pattern}` : ""}).`;
      return { decision: "deny", reason, matchedRule: rule };
    }
  }

  if (policy.secretScan.enabled) {
    const match = scanToolInputForSecrets(
      toolName,
      toolInput,
      policy.secretScan.customPatterns,
    );
    if (match) {
      const reason = `Potential secret detected (${match.name}: ${match.redactedSample}) in "${toolName}" input.`;
      return policy.secretScan.blockOnMatch
        ? { decision: "deny", reason }
        : { decision: "require_approval", reason };
    }
  }

  for (const rule of policy.requireApproval) {
    if (matchesRule(rule, toolName, resources, serializedInput)) {
      const reason =
        rule.reason ??
        `Requires explicit human approval per policy (${rule.tool}${rule.pattern ? `: ${rule.pattern}` : ""}).`;
      return { decision: "require_approval", reason, matchedRule: rule };
    }
  }

  return { decision: "allow" };
}
