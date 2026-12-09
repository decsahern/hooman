import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  KNOWLEDGE_ENTITY_TYPES,
  RECORD_VISIBILITIES,
  type KnowledgeAuthority,
  type KnowledgeEntityType,
  type KnowledgeScope,
} from "../knowledge/schema.js";
import { getCwd } from "../utils/cwd-context.js";
import { APP_FOLDER } from "../utils/paths.js";
import {
  loadSyncState,
  saveSyncState,
  syncStateJsonPath,
  type SyncKnowledgeSink,
  type SyncVisibility,
} from "./engine.js";

export const McpSyncSourceSchema = z.object({
  id: z.string().trim().min(1),
  serverName: z.string().trim().min(1),
  toolName: z.string().trim().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
  entityType: z.enum(KNOWLEDGE_ENTITY_TYPES).optional(),
  visibility: z.enum(RECORD_VISIBILITIES).optional(),
  allowedRoles: z.array(z.string().trim().min(1)).optional(),
  allowedActors: z.array(z.string().trim().min(1)).optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
  enabled: z.boolean().optional(),
  itemPath: z.string().trim().min(1).optional(),
  idField: z.string().trim().min(1).optional(),
  titleField: z.string().trim().min(1).optional(),
  bodyField: z.string().trim().min(1).optional(),
  urlField: z.string().trim().min(1).optional(),
});

export const SyncSourceConfigSchema = z.object({
  version: z.literal(1).optional(),
  sources: z.array(McpSyncSourceSchema),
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
  tags?: string[];
  enabled?: boolean;
  itemPath?: string;
  idField?: string;
  titleField?: string;
  bodyField?: string;
  urlField?: string;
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

export type HarvestMcpSourcesOptions = {
  cwd?: string;
  configPath?: string;
  sources?: readonly McpSyncSource[];
  callTool: McpToolCaller;
  sink: SyncKnowledgeSink;
  statePath?: string;
  scope?: KnowledgeScope;
  authority?: KnowledgeAuthority;
  sourceIds?: readonly string[];
};

export type McpSourceHarvestResult = {
  sourceId: string;
  serverName: string;
  toolName: string;
  ok: boolean;
  itemsSynced: number;
  recordIds: string[];
  error?: string;
  harvestedAt: string;
};

export type McpHarvestSummary = {
  results: McpSourceHarvestResult[];
  totalSources: number;
  succeededSources: number;
  failedSources: number;
  totalItemsSynced: number;
  harvestedAt: string;
};

export function syncSourcesJsonPath(cwd: string = getCwd()): string {
  return join(cwd, APP_FOLDER, "sync-sources.json");
}

export function buildMcpSyncRecordId(sourceId: string, itemId: string): string {
  return `sync:mcp:${sourceId.trim()}:${itemId.trim()}`;
}

export function loadMcpSyncSources(
  cwd: string = getCwd(),
  configPath?: string,
): SyncSourceConfig {
  const filePath = configPath ?? syncSourcesJsonPath(cwd);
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
    sources: validated.sources.map((src) => ({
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
      ...(src.tags !== undefined ? { tags: src.tags } : {}),
      ...(src.enabled !== undefined ? { enabled: src.enabled } : {}),
      ...(src.itemPath !== undefined ? { itemPath: src.itemPath } : {}),
      ...(src.idField !== undefined ? { idField: src.idField } : {}),
      ...(src.titleField !== undefined ? { titleField: src.titleField } : {}),
      ...(src.bodyField !== undefined ? { bodyField: src.bodyField } : {}),
      ...(src.urlField !== undefined ? { urlField: src.urlField } : {}),
    })),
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
  let current: unknown = root;
  for (const segment of segments) {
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
        errorTexts.join(" ") || "MCP tool returned an error result.",
      );
    }

    if (raw.structuredContent !== undefined && raw.structuredContent !== null) {
      return { kind: "json", value: raw.structuredContent };
    }

    if (
      Array.isArray(raw.content) &&
      raw.content.every(
        (entry) => isPlainRecord(entry) && typeof entry.type === "string",
      )
    ) {
      const textBlocks: string[] = [];
      for (const block of raw.content) {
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

    return { kind: "json", value: raw };
  }

  return { kind: "text", text: String(raw) };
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
  "contacts",
  "subscriptions",
  "list",
  "data",
] as const;

function extractJsonItems(value: unknown, itemPath?: string): unknown[] {
  if (itemPath) {
    const resolved = getByPath(value, itemPath);
    if (Array.isArray(resolved)) {
      return resolved;
    }
    if (resolved !== undefined && resolved !== null) {
      return [resolved];
    }
    return [];
  }

  if (Array.isArray(value)) {
    return value;
  }

  if (isPlainRecord(value)) {
    for (const key of COMMON_ARRAY_CONTAINER_KEYS) {
      if (Array.isArray(value[key])) {
        return value[key] as unknown[];
      }
    }
    if (isPlainRecord(value.data)) {
      for (const key of COMMON_ARRAY_CONTAINER_KEYS) {
        if (Array.isArray(value.data[key])) {
          return value.data[key] as unknown[];
        }
      }
    }
    return [value];
  }

  return [];
}

function stableJsonForHash(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJsonForHash(v)).join(",")}]`;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${stableJsonForHash(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function shortDeterministicHash(seed: string, length: number = 16): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, length);
}

const SENSITIVE_FIELD_RE =
  /(secret|password|passwd|token|api[_-]?key|authorization|cookie|private[_-]?key|credential)/i;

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
      return JSON.stringify(val, null, 2);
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

function formatStructuredFallback(item: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(item)) {
    if (SENSITIVE_FIELD_RE.test(key) || value === null || value === undefined) {
      continue;
    }
    const scalar = toCleanString(value);
    if (scalar) {
      lines.push(`${key}: ${scalar}`);
    } else if (Array.isArray(value)) {
      const scalars = value
        .map(
          (v) =>
            toCleanString(v) ??
            (isPlainRecord(v)
              ? toCleanString(v.name ?? v.title ?? v.id)
              : undefined),
        )
        .filter((s): s is string => Boolean(s));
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
        lines.push(`${key}: ${nestedName}`);
      }
    }
  }
  return lines.join("\n");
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
      lines.push(`${label}: ${str}`);
    }
  }
  return lines;
}

export async function harvestMcpSources(
  options: HarvestMcpSourcesOptions,
): Promise<McpHarvestSummary> {
  const cwd = options.cwd ?? getCwd();
  const statePath = options.statePath ?? syncStateJsonPath(cwd);
  const scope = options.scope ?? "org";
  const authority = options.authority ?? "member";

  const configuredSources =
    options.sources ?? loadMcpSyncSources(cwd, options.configPath).sources;
  const filterSet = options.sourceIds ? new Set(options.sourceIds) : undefined;
  const activeSources = configuredSources.filter((src) => {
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
    const state = loadSyncState(statePath);
    const watermarkKey = `mcp:${source.id}`;
    const prior = state.connectors[watermarkKey];
    const recordIds: string[] = [];

    try {
      const rawResult = await options.callTool(
        source.serverName,
        source.toolName,
        source.args ?? {},
      );
      const unwrapped = unwrapMcpToolResult(rawResult);
      const visibility: SyncVisibility = source.visibility ?? "org";
      const allowedRoles = normalizeRoleList(source.allowedRoles);
      const allowedActors = normalizeActorList(source.allowedActors);
      const baseTags = [
        "sync",
        "mcp",
        source.serverName.toLowerCase(),
        source.id.toLowerCase(),
        ...(source.tags ?? []).map((t) => t.trim().toLowerCase()),
      ].filter(Boolean);

      if (unwrapped.kind === "json") {
        const items = extractJsonItems(unwrapped.value, source.itemPath);
        for (const entry of items) {
          let itemId: string;
          let title: string;
          let body: string;
          let sourceUrl: string | undefined;
          let updatedAt: string | undefined;
          let itemTags: string[] = [];

          if (isPlainRecord(entry)) {
            itemId =
              firstStringFromPaths(entry, source.idField, DEFAULT_ID_PATHS) ??
              shortDeterministicHash(stableJsonForHash(entry));
            title =
              firstStringFromPaths(
                entry,
                source.titleField,
                DEFAULT_TITLE_PATHS,
              ) ?? `${source.id} ${itemId}`;
            const explicitBody = firstStringFromPaths(
              entry,
              source.bodyField,
              DEFAULT_BODY_PATHS,
            );
            const metaLines = buildMetaHeaderLines(entry);
            if (explicitBody) {
              body =
                metaLines.length > 0
                  ? [...metaLines, explicitBody].join("\n")
                  : explicitBody;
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
              sourceUrl = rawUrl;
            }

            updatedAt = firstStringFromPaths(
              entry,
              undefined,
              DEFAULT_UPDATED_AT_PATHS,
            );
            itemTags = extractItemTags(entry);
          } else {
            const scalarText = toCleanString(entry);
            if (!scalarText) {
              continue;
            }
            itemId = shortDeterministicHash(scalarText);
            title = `${source.id}: ${scalarText.slice(0, 72)}`;
            body = scalarText;
          }

          const recordId = buildMcpSyncRecordId(source.id, itemId);
          const compiledParts = [
            body.trim() || title,
            sourceUrl ? `Source URL: ${sourceUrl}` : undefined,
          ].filter((p): p is string => Boolean(p));
          const tags = [...new Set([...baseTags, ...itemTags])];

          options.sink.upsertRecord({
            id: recordId,
            slug: recordId,
            scope,
            type: source.entityType ?? "note",
            title,
            compiledTruth: compiledParts.join("\n\n"),
            authority,
            status: "confirmed",
            source: `mcp:${source.serverName}:${source.toolName}`,
            actor: `sync:mcp:${source.id}`,
            tags,
            visibility,
            ...(allowedRoles ? { allowedRoles } : {}),
            ...(allowedActors ? { allowedActors } : {}),
            sourceAcl: {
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
          recordIds.push(recordId);
        }
      } else if (unwrapped.kind === "text") {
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
        const title = extractMarkdownTitle(
          unwrapped.text,
          `${source.serverName}/${source.toolName}`,
        );
        const tags = [...new Set(baseTags)];

        options.sink.upsertRecord({
          id: recordId,
          slug: recordId,
          scope,
          type: source.entityType ?? "note",
          title,
          compiledTruth: unwrapped.text,
          authority,
          status: "confirmed",
          source: `mcp:${source.serverName}:${source.toolName}`,
          actor: `sync:mcp:${source.id}`,
          tags,
          visibility,
          ...(allowedRoles ? { allowedRoles } : {}),
          ...(allowedActors ? { allowedActors } : {}),
          sourceAcl: {
            provider: "mcp",
            sourceId: source.id,
            serverName: source.serverName,
            toolName: source.toolName,
            itemId: argsSeed,
            harvestedAt,
          },
        });
        recordIds.push(recordId);
      }

      state.connectors[watermarkKey] = {
        adapterId: watermarkKey,
        providerId: "mcp",
        lastSyncedAt: harvestedAt,
        lastAttemptAt: harvestedAt,
        itemsSynced: (prior?.itemsSynced ?? 0) + recordIds.length,
        lastRunItems: recordIds.length,
      };
      saveSyncState(state, statePath);

      results.push({
        sourceId: source.id,
        serverName: source.serverName,
        toolName: source.toolName,
        ok: true,
        itemsSynced: recordIds.length,
        recordIds,
        harvestedAt,
      });
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      state.connectors[watermarkKey] = {
        adapterId: watermarkKey,
        providerId: "mcp",
        ...(prior?.lastSyncedAt ? { lastSyncedAt: prior.lastSyncedAt } : {}),
        ...(prior?.cursor ? { cursor: prior.cursor } : {}),
        itemsSynced: prior?.itemsSynced ?? 0,
        lastRunItems: 0,
        lastError: errorMsg,
        lastAttemptAt: harvestedAt,
      };
      saveSyncState(state, statePath);

      results.push({
        sourceId: source.id,
        serverName: source.serverName,
        toolName: source.toolName,
        ok: false,
        itemsSynced: 0,
        recordIds: [],
        error: errorMsg,
        harvestedAt,
      });
    }
  }

  const succeededSources = results.filter((r) => r.ok).length;
  const failedSources = results.length - succeededSources;
  const totalItemsSynced = results.reduce((sum, r) => sum + r.itemsSynced, 0);

  return {
    results,
    totalSources: results.length,
    succeededSources,
    failedSources,
    totalItemsSynced,
    harvestedAt: runIso,
  };
}

export class McpKnowledgeHarvester {
  private readonly cwd: string;
  private readonly configPath?: string;
  private readonly statePath?: string;
  private readonly callTool: McpToolCaller;
  private readonly sink: SyncKnowledgeSink;
  private readonly scope?: KnowledgeScope;
  private readonly authority?: KnowledgeAuthority;

  public constructor(
    options: Omit<HarvestMcpSourcesOptions, "sources" | "sourceIds">,
  ) {
    this.cwd = options.cwd ?? getCwd();
    this.configPath = options.configPath;
    this.statePath = options.statePath;
    this.callTool = options.callTool;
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
  }): Promise<McpHarvestSummary> {
    return harvestMcpSources({
      cwd: this.cwd,
      ...(this.configPath ? { configPath: this.configPath } : {}),
      ...(this.statePath ? { statePath: this.statePath } : {}),
      callTool: this.callTool,
      sink: this.sink,
      ...(this.scope ? { scope: this.scope } : {}),
      ...(this.authority ? { authority: this.authority } : {}),
      ...(options?.sourceIds ? { sourceIds: options.sourceIds } : {}),
      ...(options?.sources ? { sources: options.sources } : {}),
    });
  }

  public async harvestSource(
    sourceId: string,
  ): Promise<McpSourceHarvestResult | undefined> {
    const summary = await this.harvestAll({ sourceIds: [sourceId] });
    return summary.results[0];
  }
}
