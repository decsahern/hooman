import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import {
  extractCrossToolReferences,
  isNonConsumerDomain,
  normalizeEntityTitle,
  type CrossToolReferences,
} from "../knowledge/graph.js";
import {
  ENTITY_RELATIONS,
  KNOWLEDGE_ENTITY_TYPES,
  RECORD_VISIBILITIES,
  type EntityLinkInput,
  type EntityRelation,
  type KnowledgeAuthority,
  type KnowledgeEntityType,
  type KnowledgeRecord,
  type KnowledgeScope,
} from "../knowledge/schema.js";
import type { Manager as McpManager } from "../mcp/manager.js";
import { scanToolInputForSecrets } from "../policy/secret-scan.js";
import { getCwd } from "../utils/cwd-context.js";
import {
  loadSyncState,
  mcpSourceWatermarkKey,
  resolveSafeSyncPath,
  saveSyncState,
  syncSourcesJsonPath,
  syncStateJsonPath,
  type SyncKnowledgeSink,
  type SyncVisibility,
} from "./state.js";

const SAFE_IDENTIFIER_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const RAW_TRAVERSAL_SEGMENT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const ENCODED_TRAVERSAL_RE = /%2e%2e(?:%2f|%5c|[\\/])/i;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_COMPILED_TRUTH_CHARS = 256_000;
const MAX_ITEMS_PER_PAGE = 5_000;

const SafeIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (val) => SAFE_IDENTIFIER_RE.test(val) && !val.includes(".."),
    "Must be a safe identifier ([a-zA-Z0-9._-], no path separators or '..').",
  );

const SafeToolNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(
    (val) =>
      !CONTROL_CHAR_RE.test(val) &&
      !val.includes("\\") &&
      !val.includes("..") &&
      !val.startsWith("/"),
    "Must be a safe MCP tool name (no control characters, backslashes, or '..').",
  );

const SafeDotPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((val) => {
    if (CONTROL_CHAR_RE.test(val) || val.includes("..")) {
      return false;
    }
    const segments = val
      .split(".")
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0 || segments.length > 16) {
      return false;
    }
    return segments.every((seg) => !UNSAFE_OBJECT_KEYS.has(seg));
  }, "Must be a safe dot-path without prototype keys or '..'.");

const SafeParamKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (val) =>
      !CONTROL_CHAR_RE.test(val) &&
      !UNSAFE_OBJECT_KEYS.has(val) &&
      !val.includes(".."),
    "Must be a safe argument key.",
  );

export const McpSyncSourceSchema = z.object({
  id: SafeIdentifierSchema,
  serverName: SafeIdentifierSchema,
  toolName: SafeToolNameSchema,
  args: z.record(z.string(), z.unknown()).optional(),
  entityType: z.enum(KNOWLEDGE_ENTITY_TYPES).optional(),
  visibility: z.enum(RECORD_VISIBILITIES).optional(),
  allowedRoles: z.array(z.string().trim().min(1)).optional(),
  allowedActors: z.array(z.string().trim().min(1)).optional(),
  sourceAcl: z.record(z.string(), z.unknown()).optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
  enabled: z.boolean().optional(),
  itemPath: SafeDotPathSchema.optional(),
  idField: SafeDotPathSchema.optional(),
  titleField: SafeDotPathSchema.optional(),
  bodyField: SafeDotPathSchema.optional(),
  urlField: SafeDotPathSchema.optional(),
  updatedAtField: SafeDotPathSchema.optional(),
  cursorField: SafeDotPathSchema.optional(),
  cursorParam: SafeParamKeySchema.optional(),
  sinceParam: SafeParamKeySchema.optional(),
  maxPages: z.number().int().min(1).max(50).optional(),
});

export const SyncSourceConfigSchema = z
  .object({
    version: z.literal(1).optional(),
    sources: z.array(McpSyncSourceSchema),
  })
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < val.sources.length; i++) {
      const src = val.sources[i];
      if (!src) {
        continue;
      }
      if (seen.has(src.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sources", i, "id"],
          message: `Duplicate MCP sync source id "${src.id}".`,
        });
      }
      seen.add(src.id);
    }
  });

export type McpSyncSource = {
  id: string;
  serverName: string;
  toolName: string;
  args?: Record<string, unknown>;
  entityType?: KnowledgeEntityType;
  visibility?: SyncVisibility;
  allowedRoles?: string[];
  allowedActors?: string[];
  sourceAcl?: Record<string, unknown>;
  tags?: string[];
  enabled?: boolean;
  itemPath?: string;
  idField?: string;
  titleField?: string;
  bodyField?: string;
  urlField?: string;
  updatedAtField?: string;
  cursorField?: string;
  cursorParam?: string;
  sinceParam?: string;
  maxPages?: number;
};

export type SyncSourceConfig = {
  version?: 1;
  sources: McpSyncSource[];
};

export type McpToolCaller = (
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
) => Promise<unknown>;

export type McpServerToolManager = Pick<McpManager, "callServerTool">;

export type HarvestMcpSourcesOptions = {
  cwd?: string;
  configPath?: string;
  sources?: readonly McpSyncSource[];
  callTool?: McpToolCaller;
  mcpManager?: McpServerToolManager;
  signal?: AbortSignal;
  sink: SyncKnowledgeSink;
  statePath?: string;
  scope?: KnowledgeScope;
  authority?: KnowledgeAuthority;
  sourceIds?: readonly string[];
  dryRun?: boolean;
  resetCursor?: boolean;
};

export type McpSourceHarvestResult = {
  sourceId: string;
  serverName: string;
  toolName: string;
  ok: boolean;
  dryRun: boolean;
  itemsSynced: number;
  linksCreated: number;
  recordIds: string[];
  cursor?: string;
  lastUpdatedWatermark?: string;
  references: CrossToolReferences;
  error?: string;
  harvestedAt: string;
};

export type McpHarvestSummary = {
  results: McpSourceHarvestResult[];
  totalSources: number;
  succeededSources: number;
  failedSources: number;
  totalItemsSynced: number;
  totalLinksCreated: number;
  dryRun: boolean;
  harvestedAt: string;
};

/**
 * Adapts `McpManager.callServerTool` (`src/core/mcp/manager.ts`) into an `McpToolCaller`.
 */
export function createMcpManagerToolCaller(
  manager: McpServerToolManager,
  signal?: AbortSignal,
): McpToolCaller {
  return (serverName, toolName, args) =>
    manager.callServerTool(
      serverName,
      {
        name: toolName,
        arguments: args,
      },
      signal,
    );
}

export function buildMcpSyncRecordId(sourceId: string, itemId: string): string {
  const cleanSourceId = sourceId.trim();
  if (
    !cleanSourceId ||
    !SAFE_IDENTIFIER_RE.test(cleanSourceId) ||
    cleanSourceId.includes("..")
  ) {
    throw new Error(`Unsafe MCP sync source id: "${sourceId}".`);
  }
  const cleanItemId = sanitizeItemId(itemId);
  return `sync:mcp:${cleanSourceId}:${cleanItemId}`;
}

function sanitizeItemId(rawItemId: string): string {
  const trimmed = rawItemId.trim();
  if (!trimmed) {
    throw new Error("MCP sync item id must not be empty.");
  }
  if (
    CONTROL_CHAR_RE.test(trimmed) ||
    RAW_TRAVERSAL_SEGMENT_RE.test(trimmed) ||
    ENCODED_TRAVERSAL_RE.test(trimmed)
  ) {
    throw new Error("Path traversal or control characters in MCP item id.");
  }
  if (trimmed.length > 180) {
    const prefix = trimmed.slice(0, 48).replace(/[^a-zA-Z0-9._:-]/g, "_");
    const digest = shortDeterministicHash(trimmed, 16);
    return `${prefix}-${digest}`;
  }
  return trimmed;
}

export function loadMcpSyncSources(
  cwd: string = getCwd(),
  configPath?: string,
): SyncSourceConfig {
  const filePath =
    configPath !== undefined
      ? resolveSafeSyncPath(configPath, cwd)
      : syncSourcesJsonPath(cwd);
  if (!existsSync(filePath)) {
    return { version: 1, sources: [] };
  }
  const raw = readFileSync(filePath, "utf8");
  if (!raw.trim()) {
    return { version: 1, sources: [] };
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${filePath}: ${msg}`);
  }
  const validated = SyncSourceConfigSchema.parse(parsedJson);
  return {
    version: validated.version ?? 1,
    sources: validated.sources.map(normalizeValidatedSource),
  };
}

function normalizeValidatedSource(
  src: z.infer<typeof McpSyncSourceSchema>,
): McpSyncSource {
  return {
    id: src.id,
    serverName: src.serverName,
    toolName: src.toolName,
    ...(src.args !== undefined ? { args: src.args } : {}),
    ...(src.entityType !== undefined ? { entityType: src.entityType } : {}),
    ...(src.visibility !== undefined ? { visibility: src.visibility } : {}),
    ...(src.allowedRoles !== undefined
      ? { allowedRoles: src.allowedRoles }
      : {}),
    ...(src.allowedActors !== undefined
      ? { allowedActors: src.allowedActors }
      : {}),
    ...(src.sourceAcl !== undefined ? { sourceAcl: src.sourceAcl } : {}),
    ...(src.tags !== undefined ? { tags: src.tags } : {}),
    ...(src.enabled !== undefined ? { enabled: src.enabled } : {}),
    ...(src.itemPath !== undefined ? { itemPath: src.itemPath } : {}),
    ...(src.idField !== undefined ? { idField: src.idField } : {}),
    ...(src.titleField !== undefined ? { titleField: src.titleField } : {}),
    ...(src.bodyField !== undefined ? { bodyField: src.bodyField } : {}),
    ...(src.urlField !== undefined ? { urlField: src.urlField } : {}),
    ...(src.updatedAtField !== undefined
      ? { updatedAtField: src.updatedAtField }
      : {}),
    ...(src.cursorField !== undefined ? { cursorField: src.cursorField } : {}),
    ...(src.cursorParam !== undefined ? { cursorParam: src.cursorParam } : {}),
    ...(src.sinceParam !== undefined ? { sinceParam: src.sinceParam } : {}),
    ...(src.maxPages !== undefined ? { maxPages: src.maxPages } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getByPath(root: unknown, path: string): unknown {
  const segments = path
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0 || segments.length > 16) {
    return undefined;
  }
  let current: unknown = root;
  for (const segment of segments) {
    if (UNSAFE_OBJECT_KEYS.has(segment)) {
      return undefined;
    }
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
      continue;
    }
    if (
      isPlainRecord(current) &&
      Object.prototype.hasOwnProperty.call(current, segment)
    ) {
      current = current[segment];
      continue;
    }
    return undefined;
  }
  return current;
}

function toCleanString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

const REDACTION_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  {
    pattern:
      /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
    replacement: "[REDACTED:PRIVATE_KEY]",
  },
  {
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
    replacement: "[REDACTED:PRIVATE_KEY]",
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED:AWS_KEY]",
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: "[REDACTED:GITHUB_PAT]",
  },
  {
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    replacement: "[REDACTED:ANTHROPIC_KEY]",
  },
  {
    pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/g,
    replacement: "[REDACTED:OPENAI_KEY]",
  },
  {
    pattern: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/g,
    replacement: "[REDACTED:STRIPE_KEY]",
  },
  {
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
    replacement: "[REDACTED:SLACK_TOKEN]",
  },
  {
    pattern:
      /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|https?):\/\/)[^:\s/@]+:[^@\s/]+@/gi,
    replacement: "$1[REDACTED]@",
  },
  {
    pattern: /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
    replacement: "$1 [REDACTED]",
  },
];

/**
 * Redacts embedded credentials, API keys, PEM blocks, Bearer tokens, and URL
 * userinfo credentials from harvested text or error strings.
 */
export function redactSecretsInText(input: string): string {
  if (!input) {
    return input;
  }
  let current = input;
  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    current = current.replace(pattern, replacement);
  }
  return current;
}

function assertSafeToolArguments(
  value: unknown,
  sourceId: string,
  depth = 0,
): void {
  if (depth > 16) {
    throw new Error(
      `Tool arguments for MCP source "${sourceId}" exceed maximum nesting depth.`,
    );
  }
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value === "string") {
    if (value.includes("\0")) {
      throw new Error(
        `Blocked MCP harvest for source "${sourceId}": null byte in tool arguments.`,
      );
    }
    if (
      RAW_TRAVERSAL_SEGMENT_RE.test(value) ||
      ENCODED_TRAVERSAL_RE.test(value)
    ) {
      throw new Error(
        `Blocked MCP harvest for source "${sourceId}": path traversal detected in tool arguments.`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeToolArguments(item, sourceId, depth + 1);
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) {
        throw new Error(
          `Blocked MCP harvest for source "${sourceId}": unsafe key "${key}" in tool arguments.`,
        );
      }
      assertSafeToolArguments(entry, sourceId, depth + 1);
    }
  }
}

function buildEffectiveToolArgs(
  source: McpSyncSource,
  activeCursor: string | undefined,
  activeSince: string | undefined,
): Record<string, unknown> {
  let cursorInjected = false;
  let sinceInjected = false;

  const transformValue = (val: unknown, depth = 0): unknown => {
    if (depth > 16) {
      return val;
    }
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed === "${cursor}" || trimmed === "{{cursor}}") {
        cursorInjected = true;
        return activeCursor;
      }
      if (
        trimmed === "${since}" ||
        trimmed === "${lastSyncedAt}" ||
        trimmed === "${watermark}" ||
        trimmed === "{{since}}"
      ) {
        sinceInjected = true;
        return activeSince;
      }
      return val;
    }
    if (Array.isArray(val)) {
      return val
        .map((entry) => transformValue(entry, depth + 1))
        .filter((entry) => entry !== undefined);
    }
    if (isPlainRecord(val)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        if (UNSAFE_OBJECT_KEYS.has(k)) {
          continue;
        }
        const mapped = transformValue(v, depth + 1);
        if (mapped !== undefined) {
          out[k] = mapped;
        }
      }
      return out;
    }
    return val;
  };

  const base = (transformValue(source.args ?? {}) ?? {}) as Record<
    string,
    unknown
  >;

  if (activeCursor !== undefined && !cursorInjected) {
    const key = source.cursorParam ?? "cursor";
    base[key] = activeCursor;
  }
  if (source.sinceParam && activeSince !== undefined && !sinceInjected) {
    base[source.sinceParam] = activeSince;
  }

  return base;
}

function tryParseJsonStructured(raw: string): unknown | undefined {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed) || isPlainRecord(parsed)) {
      return parsed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

type UnwrappedMcpPayload =
  | { kind: "json"; value: unknown }
  | { kind: "text"; text: string }
  | { kind: "empty" };

function unwrapMcpToolResult(raw: unknown): UnwrappedMcpPayload {
  if (raw === null || raw === undefined) {
    return { kind: "empty" };
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { kind: "empty" };
    }
    const parsed = tryParseJsonStructured(trimmed);
    if (parsed !== undefined) {
      return { kind: "json", value: parsed };
    }
    return { kind: "text", text: trimmed };
  }

  if (Array.isArray(raw)) {
    return { kind: "json", value: raw };
  }

  if (isPlainRecord(raw)) {
    if (raw.isError === true) {
      const errorTexts: string[] = [];
      if (Array.isArray(raw.content)) {
        for (const block of raw.content) {
          if (
            isPlainRecord(block) &&
            typeof block.text === "string" &&
            block.text.trim()
          ) {
            errorTexts.push(block.text.trim());
          }
        }
      }
      if (typeof raw.error === "string" && raw.error.trim()) {
        errorTexts.push(raw.error.trim());
      }
      throw new Error(
        redactSecretsInText(
          errorTexts.join(" ") || "MCP tool returned an error result.",
        ),
      );
    }

    if (raw.structuredContent !== undefined && raw.structuredContent !== null) {
      if (typeof raw.structuredContent === "string") {
        const parsed = tryParseJsonStructured(raw.structuredContent);
        return parsed !== undefined
          ? { kind: "json", value: parsed }
          : raw.structuredContent.trim()
            ? { kind: "text", text: raw.structuredContent.trim() }
            : { kind: "empty" };
      }
      return { kind: "json", value: raw.structuredContent };
    }

    if (Array.isArray(raw.content)) {
      const validBlocks = raw.content.filter(
        (entry): entry is Record<string, unknown> =>
          isPlainRecord(entry) && typeof entry.type === "string",
      );
      if (raw.content.length === 0) {
        return { kind: "empty" };
      }
      if (validBlocks.length === raw.content.length) {
        const textBlocks: string[] = [];
        for (const block of validBlocks) {
          if (block.type === "text" && typeof block.text === "string") {
            const clean = block.text.trim();
            if (clean) {
              textBlocks.push(clean);
            }
          } else if (
            block.type === "resource" &&
            isPlainRecord(block.resource) &&
            typeof block.resource.text === "string"
          ) {
            const clean = block.resource.text.trim();
            if (clean) {
              textBlocks.push(clean);
            }
          }
        }
        if (textBlocks.length === 0) {
          return { kind: "empty" };
        }
        if (textBlocks.length === 1) {
          const only = textBlocks[0]!;
          const parsed = tryParseJsonStructured(only);
          return parsed !== undefined
            ? { kind: "json", value: parsed }
            : { kind: "text", text: only };
        }

        const parsedBlocks = textBlocks.map((b) => tryParseJsonStructured(b));
        if (parsedBlocks.every((p) => p !== undefined)) {
          const combined: unknown[] = [];
          for (const entry of parsedBlocks) {
            if (Array.isArray(entry)) {
              combined.push(...entry);
            } else {
              combined.push(entry);
            }
          }
          return { kind: "json", value: combined };
        }

        const joined = textBlocks.join("\n\n");
        const parsedJoined = tryParseJsonStructured(joined);
        return parsedJoined !== undefined
          ? { kind: "json", value: parsedJoined }
          : { kind: "text", text: joined };
      }
    }

    return { kind: "json", value: raw };
  }

  const scalar = toCleanString(raw);
  return scalar ? { kind: "text", text: scalar } : { kind: "empty" };
}

const COMMON_ARRAY_CONTAINER_KEYS = [
  "items",
  "results",
  "records",
  "values",
  "issues",
  "tickets",
  "nodes",
  "entries",
  "rows",
  "events",
  "pages",
  "pullRequests",
  "pull_requests",
  "deals",
  "companies",
  "accounts",
  "organizations",
  "contacts",
  "customers",
  "users",
  "projects",
  "documents",
  "files",
  "channels",
  "threads",
  "commits",
  "invoices",
  "subscriptions",
  "messages",
  "list",
  "data",
] as const;

const DEFAULT_CURSOR_PATHS = [
  "nextCursor",
  "next_cursor",
  "after_cursor",
  "afterCursor",
  "nextPageToken",
  "next_page_token",
  "meta.next_cursor",
  "meta.after_cursor",
  "meta.nextCursor",
  "meta.nextPageToken",
  "pagination.next_cursor",
  "pagination.nextCursor",
  "pagination.after_cursor",
  "pagination.cursor",
] as const;

function hasArrayContainerKey(record: Record<string, unknown>): boolean {
  for (const key of COMMON_ARRAY_CONTAINER_KEYS) {
    if (Array.isArray(record[key])) {
      return true;
    }
  }
  if (isPlainRecord(record.data)) {
    for (const key of COMMON_ARRAY_CONTAINER_KEYS) {
      if (Array.isArray(record.data[key])) {
        return true;
      }
    }
  }
  return false;
}

function extractResponseCursor(
  value: unknown,
  explicitCursorField?: string,
): string | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  if (explicitCursorField) {
    return sanitizeCursorValue(getByPath(value, explicitCursorField));
  }
  for (const path of DEFAULT_CURSOR_PATHS) {
    const candidate = sanitizeCursorValue(getByPath(value, path));
    if (candidate) {
      return candidate;
    }
  }
  if (isPlainRecord(value.pageInfo)) {
    if (value.pageInfo.hasNextPage !== false) {
      const endCursor = sanitizeCursorValue(value.pageInfo.endCursor);
      if (endCursor) {
        return endCursor;
      }
    }
  }
  if (hasArrayContainerKey(value)) {
    const topCursor = sanitizeCursorValue(value.cursor);
    if (topCursor) {
      return topCursor;
    }
  }
  return undefined;
}

function sanitizeCursorValue(raw: unknown): string | undefined {
  const str = toCleanString(raw);
  if (!str) {
    return undefined;
  }
  if (
    CONTROL_CHAR_RE.test(str) ||
    RAW_TRAVERSAL_SEGMENT_RE.test(str) ||
    ENCODED_TRAVERSAL_RE.test(str) ||
    str.length > 2048
  ) {
    return undefined;
  }
  return str;
}

function extractJsonItems(value: unknown, itemPath?: string): unknown[] {
  let extracted: unknown[] = [];
  if (itemPath) {
    const resolved = getByPath(value, itemPath);
    if (Array.isArray(resolved)) {
      extracted = resolved;
    } else if (resolved !== undefined && resolved !== null) {
      extracted = [resolved];
    }
  } else if (Array.isArray(value)) {
    extracted = value;
  } else if (isPlainRecord(value)) {
    let foundArray: unknown[] | undefined;
    for (const key of COMMON_ARRAY_CONTAINER_KEYS) {
      if (Array.isArray(value[key])) {
        foundArray = value[key] as unknown[];
        break;
      }
    }
    if (!foundArray && isPlainRecord(value.data)) {
      for (const key of COMMON_ARRAY_CONTAINER_KEYS) {
        if (Array.isArray(value.data[key])) {
          foundArray = value.data[key] as unknown[];
          break;
        }
      }
    }
    extracted = foundArray ?? [value];
  }

  return extracted.slice(0, MAX_ITEMS_PER_PAGE);
}

function stableJsonForHash(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): string {
  if (depth > 16) {
    return '"[MaxDepth]"';
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return '"[Circular]"';
    }
    seen.add(value);
    return `[${value.map((v) => stableJsonForHash(v, seen, depth + 1)).join(",")}]`;
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) {
      return '"[Circular]"';
    }
    seen.add(value);
    const keys = Object.keys(value)
      .filter((k) => !UNSAFE_OBJECT_KEYS.has(k))
      .sort();
    return `{${keys
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stableJsonForHash(value[k], seen, depth + 1)}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function shortDeterministicHash(seed: string, length: number = 16): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, length);
}

const SENSITIVE_FIELD_RE =
  /(secret|password|passwd|token|api[_-]?key|access[_-]?key|client[_-]?secret|authorization|cookie|private[_-]?key|credential|bearer|session[_-]?key)/i;

const DEFAULT_ID_PATHS = [
  "id",
  "key",
  "uid",
  "uuid",
  "slug",
  "number",
  "shortId",
  "sha",
  "hash",
  "permalink",
  "url",
  "html_url",
] as const;

const DEFAULT_TITLE_PATHS = [
  "title",
  "name",
  "summary",
  "subject",
  "headline",
  "fields.summary",
  "message",
  "key",
  "slug",
  "id",
] as const;

const DEFAULT_BODY_PATHS = [
  "body",
  "description",
  "content",
  "text",
  "markdown",
  "fields.description",
  "summary",
  "message",
  "excerpt",
  "snippet",
] as const;

const DEFAULT_URL_PATHS = [
  "url",
  "html_url",
  "web_url",
  "webLink",
  "permalink",
  "link",
  "links.html.href",
  "self",
] as const;

const DEFAULT_UPDATED_AT_PATHS = [
  "updatedAt",
  "updated_at",
  "updated",
  "fields.updated",
  "last_edited_time",
  "lastSeen",
  "last_seen",
  "modifiedAt",
  "modified_at",
  "createdAt",
  "created_at",
  "timestamp",
] as const;

const SUMMARY_META_KEYS = [
  "status",
  "state",
  "priority",
  "severity",
  "level",
  "stage",
  "owner",
  "assignee",
  "author",
  "requester",
  "company",
  "account",
  "domain",
  "email",
  "contactEmail",
  "culprit",
  "repository",
  "branch",
  "project",
  "count",
  "amount",
  "value",
  "currency",
  "plan",
] as const;

function firstStringFromPaths(
  item: Record<string, unknown>,
  explicitPath: string | undefined,
  fallbackPaths: readonly string[],
): string | undefined {
  if (explicitPath) {
    const val = getByPath(item, explicitPath);
    const str = toCleanString(val);
    if (str) {
      return str;
    }
    if (isPlainRecord(val) || Array.isArray(val)) {
      return JSON.stringify(sanitizeStructuredObject(val), null, 2);
    }
  }
  for (const path of fallbackPaths) {
    const str = toCleanString(getByPath(item, path));
    if (str) {
      return str;
    }
  }
  return undefined;
}

function sanitizeStructuredObject(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): unknown {
  if (depth > 8 || value === null || value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    return redactSecretsInText(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return [];
    }
    seen.add(value);
    return value
      .slice(0, 100)
      .map((entry) => sanitizeStructuredObject(entry, seen, depth + 1))
      .filter((entry) => entry !== undefined);
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) {
      return {};
    }
    seen.add(value);
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (UNSAFE_OBJECT_KEYS.has(key) || SENSITIVE_FIELD_RE.test(key)) {
        continue;
      }
      const mapped = sanitizeStructuredObject(val, seen, depth + 1);
      if (mapped !== undefined) {
        clean[key] = mapped;
      }
    }
    return clean;
  }
  return undefined;
}

function formatStructuredFallback(item: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(item)) {
    if (
      UNSAFE_OBJECT_KEYS.has(key) ||
      SENSITIVE_FIELD_RE.test(key) ||
      value === null ||
      value === undefined
    ) {
      continue;
    }
    const scalar = toCleanString(value);
    if (scalar) {
      lines.push(`${key}: ${redactSecretsInText(scalar)}`);
    } else if (Array.isArray(value)) {
      const scalars = value
        .map((v) => {
          const direct = toCleanString(v);
          if (direct) {
            return direct;
          }
          if (isPlainRecord(v)) {
            return toCleanString(v.name ?? v.title ?? v.id);
          }
          return undefined;
        })
        .filter((s): s is string => Boolean(s))
        .map(redactSecretsInText);
      if (scalars.length > 0) {
        lines.push(`${key}: ${scalars.join(", ")}`);
      }
    } else if (isPlainRecord(value)) {
      const nestedName = toCleanString(
        value.name ??
          value.title ??
          value.email ??
          value.displayName ??
          value.id,
      );
      if (nestedName) {
        lines.push(`${key}: ${redactSecretsInText(nestedName)}`);
      }
    }
  }
  return lines.join("\n");
}

function collectNonSensitiveText(
  value: unknown,
  out: string[],
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): void {
  if (depth > 6 || value === null || value === undefined || out.length > 200) {
    return;
  }
  if (typeof value === "string") {
    const clean = value.trim();
    if (clean) {
      out.push(redactSecretsInText(clean));
    }
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    for (const item of value) {
      collectNonSensitiveText(item, out, seen, depth + 1);
    }
    return;
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    for (const [key, entry] of Object.entries(value)) {
      if (UNSAFE_OBJECT_KEYS.has(key) || SENSITIVE_FIELD_RE.test(key)) {
        continue;
      }
      collectNonSensitiveText(entry, out, seen, depth + 1);
    }
  }
}

function extractItemTags(item: Record<string, unknown>): string[] {
  const collected: string[] = [];
  for (const field of ["tags", "labels", "fields.labels"] as const) {
    const raw = getByPath(item, field);
    if (!Array.isArray(raw)) {
      continue;
    }
    for (const entry of raw) {
      if (typeof entry === "string" && entry.trim()) {
        collected.push(entry.trim().toLowerCase());
      } else if (isPlainRecord(entry)) {
        const name = toCleanString(entry.name ?? entry.label ?? entry.value);
        if (name) {
          collected.push(name.toLowerCase());
        }
      }
    }
  }
  return collected;
}

function normalizeActorList(
  actors: readonly string[] | undefined,
): string[] | undefined {
  if (!actors || actors.length === 0) {
    return undefined;
  }
  const normalized = [
    ...new Set(actors.map((a) => a.trim().toLowerCase()).filter(Boolean)),
  ];
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeRoleList(
  roles: readonly string[] | undefined,
): string[] | undefined {
  if (!roles || roles.length === 0) {
    return undefined;
  }
  const normalized = [
    ...new Set(roles.map((r) => r.trim().toLowerCase()).filter(Boolean)),
  ];
  return normalized.length > 0 ? normalized : undefined;
}

function extractMarkdownTitle(text: string, fallback: string): string {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*#{1,3}\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  const firstNonEmpty = lines.map((l) => l.trim()).find(Boolean);
  if (firstNonEmpty && firstNonEmpty.length <= 96) {
    return firstNonEmpty;
  }
  return fallback;
}

function buildMetaHeaderLines(item: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const key of SUMMARY_META_KEYS) {
    if (SENSITIVE_FIELD_RE.test(key)) {
      continue;
    }
    const raw = item[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    const str =
      toCleanString(raw) ??
      (isPlainRecord(raw)
        ? toCleanString(raw.name ?? raw.title ?? raw.email ?? raw.displayName)
        : undefined);
    if (str) {
      const label = key.charAt(0).toUpperCase() + key.slice(1);
      lines.push(`${label}: ${redactSecretsInText(str)}`);
    }
  }
  return lines;
}

function sanitizeHttpUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (
    !/^https?:\/\//i.test(trimmed) ||
    CONTROL_CHAR_RE.test(trimmed) ||
    RAW_TRAVERSAL_SEGMENT_RE.test(trimmed) ||
    ENCODED_TRAVERSAL_RE.test(trimmed)
  ) {
    return undefined;
  }
  return redactSecretsInText(trimmed);
}

function advanceTimestampWatermark(
  currentMax: string | undefined,
  candidate: string | undefined,
): string | undefined {
  if (!candidate) {
    return currentMax;
  }
  const candidateMs = Date.parse(candidate);
  if (!Number.isFinite(candidateMs)) {
    return currentMax;
  }
  if (!currentMax) {
    return new Date(candidateMs).toISOString();
  }
  const currentMs = Date.parse(currentMax);
  if (!Number.isFinite(currentMs) || candidateMs > currentMs) {
    return new Date(candidateMs).toISOString();
  }
  return currentMax;
}

function emptyReferences(): CrossToolReferences {
  return {
    emails: [],
    ticketKeys: [],
    issueRefs: [],
    domains: [],
    handles: [],
  };
}

function mergeReferences(
  target: {
    emails: Set<string>;
    ticketKeys: Set<string>;
    issueRefs: Set<string>;
    domains: Set<string>;
    handles: Set<string>;
  },
  refs: CrossToolReferences,
): void {
  for (const e of refs.emails) {
    target.emails.add(e);
  }
  for (const t of refs.ticketKeys) {
    target.ticketKeys.add(t);
  }
  for (const i of refs.issueRefs) {
    target.issueRefs.add(i);
  }
  for (const d of refs.domains) {
    target.domains.add(d);
  }
  for (const h of refs.handles) {
    target.handles.add(h);
  }
}

type ExplicitLinkHint = {
  fromRecordId: string;
  targetRef: string;
  relation: EntityRelation;
  evidence: string;
};

function extractExplicitLinkHints(
  fromRecordId: string,
  item: Record<string, unknown>,
): ExplicitLinkHint[] {
  const hints: ExplicitLinkHint[] = [];
  const validRelations = new Set<string>(ENTITY_RELATIONS);

  const pushTarget = (
    rawTarget: unknown,
    relation: EntityRelation,
    evidence: string,
  ) => {
    const str = toCleanString(rawTarget);
    if (str && !CONTROL_CHAR_RE.test(str) && str.length <= 256) {
      hints.push({ fromRecordId, targetRef: str, relation, evidence });
    }
  };

  for (const [field, relation] of [
    ["parentId", "belongs_to"],
    ["parent_id", "belongs_to"],
    ["blocks", "blocks"],
    ["resolves", "resolves"],
    ["relatedIds", "related_to"],
    ["related_ids", "related_to"],
  ] as const) {
    const raw = item[field];
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        pushTarget(entry, relation, `field:${field}`);
      }
    } else if (raw !== undefined && raw !== null) {
      pushTarget(raw, relation, `field:${field}`);
    }
  }

  for (const relField of ["relations", "entityLinks"] as const) {
    const rawList = item[relField];
    if (!Array.isArray(rawList)) {
      continue;
    }
    for (const relObj of rawList) {
      if (!isPlainRecord(relObj)) {
        continue;
      }
      const target = relObj.toId ?? relObj.targetId ?? relObj.target;
      const rawRel = toCleanString(relObj.relation);
      const relation: EntityRelation =
        rawRel && validRelations.has(rawRel)
          ? (rawRel as EntityRelation)
          : "related_to";
      pushTarget(
        target,
        relation,
        toCleanString(relObj.evidence) ?? `field:${relField}`,
      );
    }
  }

  return hints;
}

function resolveTargetRecordId(
  sink: SyncKnowledgeSink,
  sourceId: string,
  targetRef: string,
  activeRecords: readonly KnowledgeRecord[],
): string | undefined {
  const candidates = [
    targetRef,
    SAFE_IDENTIFIER_RE.test(sourceId) &&
    !RAW_TRAVERSAL_SEGMENT_RE.test(targetRef)
      ? `sync:mcp:${sourceId}:${targetRef}`
      : undefined,
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    const found = activeRecords.find(
      (r) => r.id === candidate || r.slug === candidate,
    );
    if (found) {
      return found.id;
    }
  }

  const normalizedTarget = normalizeEntityTitle(targetRef);
  for (const rec of activeRecords) {
    if (
      normalizedTarget &&
      normalizeEntityTitle(rec.title) === normalizedTarget
    ) {
      return rec.id;
    }
    if (rec.title.includes(targetRef)) {
      const refs = extractCrossToolReferences(
        `${rec.title}\n${rec.compiledTruth}`,
      );
      if (
        refs.ticketKeys.includes(targetRef) ||
        refs.emails.includes(targetRef.toLowerCase()) ||
        refs.domains.includes(targetRef.toLowerCase())
      ) {
        return rec.id;
      }
    }
  }

  if (sink.getRecord) {
    for (const candidate of candidates) {
      const direct = sink.getRecord(candidate, { isAdmin: true });
      if (direct) {
        return direct.id;
      }
    }
  }

  return undefined;
}

/**
 * Links cross-tool entity references across harvested records in `KnowledgeStore`
 * (or any `SyncKnowledgeSink` supporting `linkEntities` / `linkRecords` / `autoLinkRecord`).
 * Returns the number of unique entity edges linked for this batch.
 */
export function linkHarvestedEntities(params: {
  sink: SyncKnowledgeSink;
  sourceId: string;
  recordIds: readonly string[];
  explicitHints?: readonly ExplicitLinkHint[];
}): number {
  const { sink, sourceId, recordIds, explicitHints = [] } = params;
  if (recordIds.length === 0) {
    return 0;
  }

  const linkFn = sink.linkEntities
    ? sink.linkEntities.bind(sink)
    : sink.linkRecords
      ? sink.linkRecords.bind(sink)
      : undefined;

  const uniqueEdges = new Set<string>();
  const recordEdge = (fromId: string, toId: string, relation: string) => {
    if (fromId && toId && fromId !== toId) {
      uniqueEdges.add(`${fromId}::${toId}::${relation}`);
    }
  };

  if (sink.autoLinkRecord) {
    for (const recordId of recordIds) {
      try {
        const res = sink.autoLinkRecord(recordId);
        if (Array.isArray(res)) {
          for (const edge of res) {
            if (
              isPlainRecord(edge) &&
              typeof edge.fromId === "string" &&
              typeof edge.toId === "string" &&
              typeof edge.relation === "string"
            ) {
              recordEdge(edge.fromId, edge.toId, edge.relation);
            }
          }
        }
      } catch {
        // Best-effort auto-linking never aborts harvesting.
      }
    }
  }

  if (!linkFn) {
    return uniqueEdges.size;
  }

  const activeRecords = sink.listRecords
    ? sink.listRecords({ limit: 1000, viewer: { isAdmin: true } })
    : [];

  for (const hint of explicitHints) {
    const resolvedTarget = resolveTargetRecordId(
      sink,
      sourceId,
      hint.targetRef,
      activeRecords,
    );
    if (!resolvedTarget || resolvedTarget === hint.fromRecordId) {
      continue;
    }
    const edgeInput: EntityLinkInput = {
      fromId: hint.fromRecordId,
      toId: resolvedTarget,
      relation: hint.relation,
      weight: 0.95,
      evidence: hint.evidence,
    };
    try {
      linkFn(edgeInput);
      recordEdge(edgeInput.fromId, edgeInput.toId, edgeInput.relation);
    } catch {
      // Ignore unresolvable or self-referential edge failures.
    }
  }

  // Fallback cross-tool reference linking for custom sinks without autoLinkRecord.
  if (!sink.autoLinkRecord && activeRecords.length > 1) {
    const batchSet = new Set(recordIds);
    const profiles = activeRecords.map((rec) => ({
      rec,
      refs: extractCrossToolReferences(
        `${rec.title}\n${rec.compiledTruth}\n${rec.tags.join(" ")}`,
      ),
    }));

    for (const left of profiles) {
      if (!batchSet.has(left.rec.id)) {
        continue;
      }
      for (const right of profiles) {
        if (left.rec.id === right.rec.id) {
          continue;
        }
        const sharedSignals = [
          ...left.refs.ticketKeys
            .filter((t) => right.refs.ticketKeys.includes(t))
            .map((t) => `ticket:${t}`),
          ...left.refs.emails
            .filter((e) => right.refs.emails.includes(e))
            .map((e) => `email:${e}`),
          ...left.refs.domains
            .filter(
              (d) => isNonConsumerDomain(d) && right.refs.domains.includes(d),
            )
            .map((d) => `domain:${d}`),
          ...left.refs.issueRefs
            .filter((i) => right.refs.issueRefs.includes(i))
            .map((i) => `issue:${i}`),
        ];
        if (sharedSignals.length === 0) {
          continue;
        }
        const [fromId, toId] =
          left.rec.id < right.rec.id
            ? [left.rec.id, right.rec.id]
            : [right.rec.id, left.rec.id];
        try {
          linkFn({
            fromId,
            toId,
            relation: "related_to",
            weight: 0.9,
            evidence: sharedSignals.slice(0, 3).join(", "),
          });
          recordEdge(fromId, toId, "related_to");
        } catch {
          // Best-effort linking.
        }
      }
    }
  }

  return uniqueEdges.size;
}

function sanitizeConfigSourceAcl(
  sourceAcl: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!sourceAcl) {
    return {};
  }
  const sanitized = sanitizeStructuredObject(sourceAcl);
  return isPlainRecord(sanitized) ? sanitized : {};
}

function clampCompiledTruth(text: string): string {
  if (text.length <= MAX_COMPILED_TRUTH_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_COMPILED_TRUTH_CHARS)}\n\n[Truncated at ${MAX_COMPILED_TRUTH_CHARS} characters]`;
}

export async function harvestMcpSources(
  options: HarvestMcpSourcesOptions,
): Promise<McpHarvestSummary> {
  const cwd = options.cwd ?? getCwd();
  const statePath =
    options.statePath !== undefined
      ? resolveSafeSyncPath(options.statePath, cwd)
      : syncStateJsonPath(cwd);
  const scope = options.scope ?? "org";
  const authority = options.authority ?? "member";
  const dryRun = Boolean(options.dryRun);
  const resetCursor = Boolean(options.resetCursor);

  const callTool: McpToolCaller | undefined =
    options.callTool ??
    (options.mcpManager
      ? createMcpManagerToolCaller(options.mcpManager, options.signal)
      : undefined);
  if (!callTool) {
    throw new Error(
      "harvestMcpSources requires either `callTool` or `mcpManager`.",
    );
  }

  const rawSources = options.sources
    ? SyncSourceConfigSchema.parse({
        version: 1,
        sources: options.sources,
      }).sources.map(normalizeValidatedSource)
    : loadMcpSyncSources(cwd, options.configPath).sources;

  const filterSet = options.sourceIds ? new Set(options.sourceIds) : undefined;
  const activeSources = rawSources.filter((src) => {
    if (src.enabled === false) {
      return false;
    }
    if (filterSet && !filterSet.has(src.id)) {
      return false;
    }
    return true;
  });

  const results: McpSourceHarvestResult[] = [];
  const runIso = new Date().toISOString();

  for (const source of activeSources) {
    const harvestedAt = new Date().toISOString();
    const state = loadSyncState(statePath, cwd);
    const watermarkKey = mcpSourceWatermarkKey(source.id);
    const prior = state.connectors[watermarkKey];
    const recordIds: string[] = [];
    const seenRecordIds = new Set<string>();
    const explicitHints: ExplicitLinkHint[] = [];
    const refCollector = {
      emails: new Set<string>(),
      ticketKeys: new Set<string>(),
      issueRefs: new Set<string>(),
      domains: new Set<string>(),
      handles: new Set<string>(),
    };

    let activeCursor = resetCursor ? undefined : prior?.cursor;
    let latestCursor = activeCursor;
    let latestUpdatedWatermark = resetCursor
      ? undefined
      : prior?.lastUpdatedWatermark;
    const activeSince = resetCursor
      ? undefined
      : (prior?.lastUpdatedWatermark ?? prior?.lastSyncedAt);

    try {
      const visibility: SyncVisibility = source.visibility ?? "org";
      const allowedRoles = normalizeRoleList(source.allowedRoles);
      const allowedActors = normalizeActorList(source.allowedActors);
      const customSourceAcl = sanitizeConfigSourceAcl(source.sourceAcl);
      const baseTags = [
        "sync",
        "mcp",
        source.serverName.toLowerCase(),
        source.id.toLowerCase(),
        ...(source.tags ?? []).map((t) => t.trim().toLowerCase()),
      ].filter(Boolean);

      const maxPages = source.maxPages ?? 1;
      const seenCursors = new Set<string>();
      if (activeCursor) {
        seenCursors.add(activeCursor);
      }

      for (let page = 0; page < maxPages; page++) {
        const effectiveArgs = buildEffectiveToolArgs(
          source,
          activeCursor,
          activeSince,
        );
        assertSafeToolArguments(effectiveArgs, source.id);

        const secretMatch = scanToolInputForSecrets(
          `mcp:${source.serverName}:${source.toolName}`,
          effectiveArgs,
        );
        if (secretMatch) {
          throw new Error(
            `Blocked MCP harvest for source "${source.id}": tool arguments contain a potential secret (${secretMatch.name}: ${secretMatch.redactedSample}).`,
          );
        }

        const rawResult = await callTool(
          source.serverName,
          source.toolName,
          effectiveArgs,
        );
        const unwrapped = unwrapMcpToolResult(rawResult);

        let pageNextCursor: string | undefined;

        if (unwrapped.kind === "json") {
          pageNextCursor = extractResponseCursor(
            unwrapped.value,
            source.cursorField,
          );
          if (pageNextCursor) {
            latestCursor = pageNextCursor;
          }

          const items = extractJsonItems(unwrapped.value, source.itemPath);
          for (const entry of items) {
            if (entry === null || entry === undefined) {
              continue;
            }
            let itemId: string;
            let title: string;
            let body: string;
            let sourceUrl: string | undefined;
            let updatedAt: string | undefined;
            let itemTags: string[] = [];
            let itemFieldStrings: string[] = [];

            if (isPlainRecord(entry)) {
              const candidateId = firstStringFromPaths(
                entry,
                source.idField,
                DEFAULT_ID_PATHS,
              );
              itemId = candidateId
                ? sanitizeItemId(candidateId)
                : shortDeterministicHash(stableJsonForHash(entry));

              const rawTitle =
                firstStringFromPaths(
                  entry,
                  source.titleField,
                  DEFAULT_TITLE_PATHS,
                ) ?? `${source.id} ${itemId}`;
              title = redactSecretsInText(rawTitle);

              const explicitBody = firstStringFromPaths(
                entry,
                source.bodyField,
                DEFAULT_BODY_PATHS,
              );
              const metaLines = buildMetaHeaderLines(entry);
              if (explicitBody) {
                const safeBody = redactSecretsInText(explicitBody);
                body =
                  metaLines.length > 0
                    ? [...metaLines, safeBody].join("\n")
                    : safeBody;
              } else {
                body = formatStructuredFallback(entry) || title;
              }

              const rawUrl = firstStringFromPaths(
                entry,
                source.urlField,
                DEFAULT_URL_PATHS,
              );
              if (
                rawUrl &&
                (source.urlField !== undefined || /^https?:\/\//i.test(rawUrl))
              ) {
                sourceUrl = sanitizeHttpUrl(rawUrl);
              }

              updatedAt = firstStringFromPaths(
                entry,
                source.updatedAtField,
                DEFAULT_UPDATED_AT_PATHS,
              );
              latestUpdatedWatermark = advanceTimestampWatermark(
                latestUpdatedWatermark,
                updatedAt,
              );

              itemTags = extractItemTags(entry);
              collectNonSensitiveText(entry, itemFieldStrings);
            } else {
              const scalarText = toCleanString(entry);
              if (!scalarText) {
                continue;
              }
              const safeScalar = redactSecretsInText(scalarText);
              itemId = shortDeterministicHash(safeScalar);
              title = `${source.id}: ${safeScalar.slice(0, 72)}`;
              body = safeScalar;
              itemFieldStrings = [safeScalar];
            }

            const recordId = buildMcpSyncRecordId(source.id, itemId);
            if (isPlainRecord(entry)) {
              explicitHints.push(...extractExplicitLinkHints(recordId, entry));
            }

            const itemRefs = extractCrossToolReferences(
              [title, body, ...itemFieldStrings].join("\n"),
            );
            mergeReferences(refCollector, itemRefs);

            const baseText = `${title}\n${body}`;
            const missingRefs = [
              ...itemRefs.ticketKeys,
              ...itemRefs.emails,
              ...itemRefs.domains.filter(isNonConsumerDomain),
              ...itemRefs.issueRefs,
              ...itemRefs.handles,
            ].filter(
              (token) => !baseText.toLowerCase().includes(token.toLowerCase()),
            );

            const compiledParts = [
              body.trim() || title,
              missingRefs.length > 0
                ? `References: ${missingRefs.slice(0, 20).join(", ")}`
                : undefined,
              sourceUrl ? `Source URL: ${sourceUrl}` : undefined,
            ].filter((p): p is string => Boolean(p));

            const compiledTruth = clampCompiledTruth(
              redactSecretsInText(compiledParts.join("\n\n")),
            );
            const tags = [...new Set([...baseTags, ...itemTags])];

            if (!dryRun) {
              options.sink.upsertRecord({
                id: recordId,
                slug: recordId,
                scope,
                type: source.entityType ?? "note",
                title,
                compiledTruth,
                authority,
                status: "confirmed",
                source: `mcp:${source.serverName}:${source.toolName}`,
                actor: `sync:mcp:${source.id}`,
                tags,
                visibility,
                ...(allowedRoles ? { allowedRoles } : {}),
                ...(allowedActors ? { allowedActors } : {}),
                sourceAcl: {
                  ...customSourceAcl,
                  provider: "mcp",
                  sourceId: source.id,
                  serverName: source.serverName,
                  toolName: source.toolName,
                  itemId,
                  ...(sourceUrl ? { sourceUrl } : {}),
                  ...(updatedAt ? { sourceUpdatedAt: updatedAt } : {}),
                  harvestedAt,
                },
              });
            }

            if (!seenRecordIds.has(recordId)) {
              seenRecordIds.add(recordId);
              recordIds.push(recordId);
            }
          }
        } else if (unwrapped.kind === "text") {
          const safeText = clampCompiledTruth(
            redactSecretsInText(unwrapped.text),
          );
          const argsSeed =
            source.args && Object.keys(source.args).length > 0
              ? shortDeterministicHash(
                  stableJsonForHash({
                    toolName: source.toolName,
                    args: source.args,
                  }),
                  12,
                )
              : "document";
          const recordId = buildMcpSyncRecordId(source.id, argsSeed);
          const title = redactSecretsInText(
            extractMarkdownTitle(
              safeText,
              `${source.serverName}/${source.toolName}`,
            ),
          );
          const tags = [...new Set(baseTags)];
          const textRefs = extractCrossToolReferences(`${title}\n${safeText}`);
          mergeReferences(refCollector, textRefs);

          if (!dryRun) {
            options.sink.upsertRecord({
              id: recordId,
              slug: recordId,
              scope,
              type: source.entityType ?? "note",
              title,
              compiledTruth: safeText,
              authority,
              status: "confirmed",
              source: `mcp:${source.serverName}:${source.toolName}`,
              actor: `sync:mcp:${source.id}`,
              tags,
              visibility,
              ...(allowedRoles ? { allowedRoles } : {}),
              ...(allowedActors ? { allowedActors } : {}),
              sourceAcl: {
                ...customSourceAcl,
                provider: "mcp",
                sourceId: source.id,
                serverName: source.serverName,
                toolName: source.toolName,
                itemId: argsSeed,
                harvestedAt,
              },
            });
          }

          if (!seenRecordIds.has(recordId)) {
            seenRecordIds.add(recordId);
            recordIds.push(recordId);
          }
        }

        if (!pageNextCursor || seenCursors.has(pageNextCursor)) {
          break;
        }
        seenCursors.add(pageNextCursor);
        activeCursor = pageNextCursor;
      }

      const linksCreated = dryRun
        ? 0
        : linkHarvestedEntities({
            sink: options.sink,
            sourceId: source.id,
            recordIds,
            explicitHints,
          });

      if (!dryRun) {
        state.connectors[watermarkKey] = {
          adapterId: watermarkKey,
          providerId: "mcp",
          sourceId: source.id,
          serverName: source.serverName,
          toolName: source.toolName,
          lastSyncedAt: harvestedAt,
          lastAttemptAt: harvestedAt,
          ...(latestCursor ? { cursor: latestCursor } : {}),
          ...(latestUpdatedWatermark
            ? { lastUpdatedWatermark: latestUpdatedWatermark }
            : {}),
          itemsSynced: (prior?.itemsSynced ?? 0) + recordIds.length,
          lastRunItems: recordIds.length,
          linksCreated,
        };
        saveSyncState(state, statePath, cwd);
      }

      results.push({
        sourceId: source.id,
        serverName: source.serverName,
        toolName: source.toolName,
        ok: true,
        dryRun,
        itemsSynced: recordIds.length,
        linksCreated,
        recordIds,
        ...(latestCursor ? { cursor: latestCursor } : {}),
        ...(latestUpdatedWatermark
          ? { lastUpdatedWatermark: latestUpdatedWatermark }
          : {}),
        references: {
          emails: [...refCollector.emails],
          ticketKeys: [...refCollector.ticketKeys],
          issueRefs: [...refCollector.issueRefs],
          domains: [...refCollector.domains],
          handles: [...refCollector.handles],
        },
        harvestedAt,
      });
    } catch (error) {
      const rawError = error instanceof Error ? error.message : String(error);
      const errorMsg = redactSecretsInText(rawError);

      if (!dryRun) {
        state.connectors[watermarkKey] = {
          adapterId: watermarkKey,
          providerId: "mcp",
          sourceId: source.id,
          serverName: source.serverName,
          toolName: source.toolName,
          ...(prior?.lastSyncedAt ? { lastSyncedAt: prior.lastSyncedAt } : {}),
          ...(prior?.cursor ? { cursor: prior.cursor } : {}),
          ...(prior?.lastUpdatedWatermark
            ? { lastUpdatedWatermark: prior.lastUpdatedWatermark }
            : {}),
          itemsSynced: prior?.itemsSynced ?? 0,
          lastRunItems: 0,
          linksCreated: 0,
          lastError: errorMsg,
          lastAttemptAt: harvestedAt,
        };
        saveSyncState(state, statePath, cwd);
      }

      results.push({
        sourceId: source.id,
        serverName: source.serverName,
        toolName: source.toolName,
        ok: false,
        dryRun,
        itemsSynced: 0,
        linksCreated: 0,
        recordIds: [],
        ...(prior?.cursor && !resetCursor ? { cursor: prior.cursor } : {}),
        ...(prior?.lastUpdatedWatermark && !resetCursor
          ? { lastUpdatedWatermark: prior.lastUpdatedWatermark }
          : {}),
        references: emptyReferences(),
        error: errorMsg,
        harvestedAt,
      });
    }
  }

  const succeededSources = results.filter((r) => r.ok).length;
  const failedSources = results.length - succeededSources;
  const totalItemsSynced = results.reduce((sum, r) => sum + r.itemsSynced, 0);
  const totalLinksCreated = results.reduce((sum, r) => sum + r.linksCreated, 0);

  return {
    results,
    totalSources: results.length,
    succeededSources,
    failedSources,
    totalItemsSynced,
    totalLinksCreated,
    dryRun,
    harvestedAt: runIso,
  };
}

export class McpKnowledgeHarvester {
  private readonly cwd: string;
  private readonly configPath?: string;
  private readonly statePath?: string;
  private readonly callTool?: McpToolCaller;
  private readonly mcpManager?: McpServerToolManager;
  private readonly signal?: AbortSignal;
  private readonly sink: SyncKnowledgeSink;
  private readonly scope?: KnowledgeScope;
  private readonly authority?: KnowledgeAuthority;

  public constructor(
    options: Omit<
      HarvestMcpSourcesOptions,
      "sources" | "sourceIds" | "dryRun" | "resetCursor"
    >,
  ) {
    if (!options.callTool && !options.mcpManager) {
      throw new Error(
        "McpKnowledgeHarvester requires either `callTool` or `mcpManager`.",
      );
    }
    this.cwd = options.cwd ?? getCwd();
    this.configPath = options.configPath;
    this.statePath = options.statePath;
    this.callTool = options.callTool;
    this.mcpManager = options.mcpManager;
    this.signal = options.signal;
    this.sink = options.sink;
    this.scope = options.scope;
    this.authority = options.authority;
  }

  public loadSources(): SyncSourceConfig {
    return loadMcpSyncSources(this.cwd, this.configPath);
  }

  public async harvestAll(options?: {
    sourceIds?: readonly string[];
    sources?: readonly McpSyncSource[];
    dryRun?: boolean;
    resetCursor?: boolean;
  }): Promise<McpHarvestSummary> {
    return harvestMcpSources({
      cwd: this.cwd,
      ...(this.configPath ? { configPath: this.configPath } : {}),
      ...(this.statePath ? { statePath: this.statePath } : {}),
      ...(this.callTool ? { callTool: this.callTool } : {}),
      ...(this.mcpManager ? { mcpManager: this.mcpManager } : {}),
      ...(this.signal ? { signal: this.signal } : {}),
      sink: this.sink,
      ...(this.scope ? { scope: this.scope } : {}),
      ...(this.authority ? { authority: this.authority } : {}),
      ...(options?.sourceIds ? { sourceIds: options.sourceIds } : {}),
      ...(options?.sources ? { sources: options.sources } : {}),
      ...(options?.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
      ...(options?.resetCursor !== undefined
        ? { resetCursor: options.resetCursor }
        : {}),
    });
  }

  public async harvestSource(
    sourceId: string,
    options?: { dryRun?: boolean; resetCursor?: boolean },
  ): Promise<McpSourceHarvestResult | undefined> {
    const summary = await this.harvestAll({
      sourceIds: [sourceId],
      ...(options?.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
      ...(options?.resetCursor !== undefined
        ? { resetCursor: options.resetCursor }
        : {}),
    });
    return summary.results[0];
  }
}
