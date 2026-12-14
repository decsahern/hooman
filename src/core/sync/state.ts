import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  EntityLink,
  EntityLinkInput,
  KnowledgeRecord,
  KnowledgeRecordInput,
  KnowledgeViewerContext,
  RecordVisibility,
} from "../knowledge/schema.js";
import type {
  KnowledgeListOptions,
  KnowledgeStore,
} from "../knowledge/store.js";
import { getCwd } from "../utils/cwd-context.js";
import { APP_FOLDER } from "../utils/paths.js";

export type SyncVisibility = RecordVisibility;

export type SyncConnectorWatermark = {
  adapterId: string;
  providerId: string;
  sourceId?: string;
  serverName?: string;
  toolName?: string;
  lastSyncedAt?: string;
  cursor?: string;
  lastUpdatedWatermark?: string;
  itemsSynced: number;
  lastRunItems?: number;
  linksCreated?: number;
  lastError?: string;
  lastAttemptAt?: string;
};

export type SyncStateFile = {
  version: 1;
  connectors: Record<string, SyncConnectorWatermark>;
};

export type SyncKnowledgeRecordInput = KnowledgeRecordInput & {
  visibility?: SyncVisibility;
  allowedRoles?: string[];
  allowedActors?: string[];
  sourceAcl?: Record<string, unknown>;
};

/**
 * Adapter sink contract bridging harvested records and cross-tool entity links
 * into Slice 1's `KnowledgeStore` (while remaining directly satisfied by
 * `KnowledgeStore` instances or lightweight test doubles).
 */
export type SyncKnowledgeSink = {
  upsertRecord(input: SyncKnowledgeRecordInput): KnowledgeRecord | unknown;
  linkEntities?(input: EntityLinkInput): EntityLink | unknown;
  linkRecords?(input: EntityLinkInput): EntityLink | unknown;
  autoLinkRecord?(recordId: string): EntityLink[] | unknown;
  listRecords?(options?: KnowledgeListOptions): KnowledgeRecord[];
  getRecord?(
    idOrSlug: string,
    viewer?: KnowledgeViewerContext,
  ): KnowledgeRecord | null;
};

const RAW_TRAVERSAL_SEGMENT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * Validates and resolves a sync config/state file path, blocking null bytes,
 * control characters, raw `..` traversal segments, and relative paths that
 * escape `cwd`.
 */
export function resolveSafeSyncPath(filePath: string, cwd?: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) {
    throw new Error("Sync file path must not be empty.");
  }
  if (/[\x00-\x1f]/.test(trimmed)) {
    throw new Error(
      "Invalid sync file path: control characters are forbidden.",
    );
  }
  if (RAW_TRAVERSAL_SEGMENT_RE.test(trimmed)) {
    throw new Error(`Path traversal rejected in sync file path: "${trimmed}".`);
  }

  if (isAbsolute(trimmed)) {
    return resolve(trimmed);
  }

  const baseDir = resolve(cwd ?? getCwd());
  const resolved = resolve(baseDir, trimmed);
  const rel = relative(baseDir, resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(
      `Path traversal rejected: "${trimmed}" escapes workspace "${baseDir}".`,
    );
  }
  return resolved;
}

export function syncStateJsonPath(cwd: string = getCwd()): string {
  return join(resolve(cwd), APP_FOLDER, "sync-state.json");
}

export function syncSourcesJsonPath(cwd: string = getCwd()): string {
  return join(resolve(cwd), APP_FOLDER, "sync-sources.json");
}

export function mcpSourceWatermarkKey(sourceId: string): string {
  return `mcp:${sourceId.trim()}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeWatermark(
  key: string,
  raw: unknown,
): SyncConnectorWatermark | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const adapterId =
    typeof raw.adapterId === "string" && raw.adapterId.trim()
      ? raw.adapterId.trim()
      : key;
  const providerId =
    typeof raw.providerId === "string" && raw.providerId.trim()
      ? raw.providerId.trim()
      : "mcp";
  const itemsSynced =
    typeof raw.itemsSynced === "number" &&
    Number.isFinite(raw.itemsSynced) &&
    raw.itemsSynced >= 0
      ? Math.floor(raw.itemsSynced)
      : 0;

  const clean: SyncConnectorWatermark = {
    adapterId,
    providerId,
    itemsSynced,
  };

  if (typeof raw.sourceId === "string" && raw.sourceId.trim()) {
    clean.sourceId = raw.sourceId.trim();
  }
  if (typeof raw.serverName === "string" && raw.serverName.trim()) {
    clean.serverName = raw.serverName.trim();
  }
  if (typeof raw.toolName === "string" && raw.toolName.trim()) {
    clean.toolName = raw.toolName.trim();
  }
  if (typeof raw.lastSyncedAt === "string" && raw.lastSyncedAt.trim()) {
    clean.lastSyncedAt = raw.lastSyncedAt.trim();
  }
  if (typeof raw.cursor === "string" && raw.cursor.trim()) {
    clean.cursor = raw.cursor.trim();
  }
  if (
    typeof raw.lastUpdatedWatermark === "string" &&
    raw.lastUpdatedWatermark.trim()
  ) {
    clean.lastUpdatedWatermark = raw.lastUpdatedWatermark.trim();
  }
  if (
    typeof raw.lastRunItems === "number" &&
    Number.isFinite(raw.lastRunItems) &&
    raw.lastRunItems >= 0
  ) {
    clean.lastRunItems = Math.floor(raw.lastRunItems);
  }
  if (
    typeof raw.linksCreated === "number" &&
    Number.isFinite(raw.linksCreated) &&
    raw.linksCreated >= 0
  ) {
    clean.linksCreated = Math.floor(raw.linksCreated);
  }
  if (typeof raw.lastError === "string" && raw.lastError.trim()) {
    clean.lastError = raw.lastError.trim();
  }
  if (typeof raw.lastAttemptAt === "string" && raw.lastAttemptAt.trim()) {
    clean.lastAttemptAt = raw.lastAttemptAt.trim();
  }

  return clean;
}

export function loadSyncState(
  statePath: string = syncStateJsonPath(),
  cwd?: string,
): SyncStateFile {
  const resolvedPath = resolveSafeSyncPath(statePath, cwd);
  if (!existsSync(resolvedPath)) {
    return { version: 1, connectors: {} };
  }
  try {
    const raw = readFileSync(resolvedPath, "utf8");
    if (!raw.trim()) {
      return { version: 1, connectors: {} };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed) || !isPlainObject(parsed.connectors)) {
      return { version: 1, connectors: {} };
    }
    const connectors: Record<string, SyncConnectorWatermark> = Object.create(
      null,
    ) as Record<string, SyncConnectorWatermark>;
    for (const [key, entry] of Object.entries(parsed.connectors)) {
      const trimmedKey = key.trim();
      if (!trimmedKey || UNSAFE_OBJECT_KEYS.has(trimmedKey)) {
        continue;
      }
      const sanitized = sanitizeWatermark(trimmedKey, entry);
      if (sanitized) {
        connectors[trimmedKey] = sanitized;
      }
    }
    return {
      version: 1,
      connectors: { ...connectors },
    };
  } catch {
    return { version: 1, connectors: {} };
  }
}

export function saveSyncState(
  state: SyncStateFile,
  statePath: string = syncStateJsonPath(),
  cwd?: string,
): void {
  const resolvedPath = resolveSafeSyncPath(statePath, cwd);
  mkdirSync(dirname(resolvedPath), { recursive: true });

  const safeConnectors: Record<string, SyncConnectorWatermark> = {};
  for (const [key, entry] of Object.entries(state.connectors ?? {})) {
    const trimmedKey = key.trim();
    if (!trimmedKey || UNSAFE_OBJECT_KEYS.has(trimmedKey)) {
      continue;
    }
    const sanitized = sanitizeWatermark(trimmedKey, entry);
    if (sanitized) {
      safeConnectors[trimmedKey] = sanitized;
    }
  }

  const payload: SyncStateFile = {
    version: 1,
    connectors: safeConnectors,
  };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const tempPath = `${resolvedPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    writeFileSync(tempPath, serialized, "utf8");
    renameSync(tempPath, resolvedPath);
  } catch {
    rmSync(tempPath, { force: true });
    writeFileSync(resolvedPath, serialized, "utf8");
  }
}

/**
 * Explicit adapter wrapping Slice 1's `KnowledgeStore` as a `SyncKnowledgeSink`,
 * bridging record upserts (`upsertRecord`) and entity graph edges (`linkEntities`,
 * `linkRecords`, `autoLinkRecord`).
 */
export class KnowledgeStoreSyncSink implements SyncKnowledgeSink {
  public constructor(public readonly store: KnowledgeStore) {}

  public upsertRecord(input: SyncKnowledgeRecordInput): KnowledgeRecord {
    return this.store.upsertRecord(input);
  }

  public linkEntities(input: EntityLinkInput): EntityLink {
    return this.store.linkRecords(input);
  }

  public linkRecords(input: EntityLinkInput): EntityLink {
    return this.store.linkRecords(input);
  }

  public autoLinkRecord(recordId: string): EntityLink[] {
    return this.store.autoLinkRecord(recordId);
  }

  public listRecords(options?: KnowledgeListOptions): KnowledgeRecord[] {
    return this.store.listRecords(options);
  }

  public getRecord(
    idOrSlug: string,
    viewer?: KnowledgeViewerContext,
  ): KnowledgeRecord | null {
    return this.store.getRecord(idOrSlug, viewer);
  }
}

export function createKnowledgeStoreSink(
  store: KnowledgeStore,
): KnowledgeStoreSyncSink {
  return new KnowledgeStoreSyncSink(store);
}
