import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import * as yaml from "js-yaml";
import type {
  HarnessArtifactInfo,
  HarnessHookEntryInfo,
  HarnessHooksInfo,
  HarnessInspectorStateInfo,
  HarnessKnowledgeFileInfo,
  HarnessPackInfo,
  HarnessPacksInfo,
  HarnessPolicyInfo,
  HarnessPolicyRuleInfo,
  HarnessWorkflowInfo,
} from "./shared/harness";

const MAX_READ_BYTES = 512 * 1024;
const PREVIEW_MAX_CHARS = 180;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function readTextCapped(filePath: string): Promise<string> {
  const info = await stat(filePath);
  if (info.size > MAX_READ_BYTES) {
    const raw = await readFile(filePath, "utf8");
    return raw.slice(0, MAX_READ_BYTES);
  }
  return readFile(filePath, "utf8");
}

function humanizeFileName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, "");
  const withoutDate = stem.replace(/^\d{4}-\d{2}-\d{2}-/, "");
  const label = (withoutDate || stem).replace(/[-_]+/g, " ").trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : fileName;
}

function extractDateFromFileName(fileName: string): string | undefined {
  const match = fileName.match(/^(\d{4}-\d{2}-\d{2})\b/);
  return match?.[1];
}

function parseMarkdownFrontmatter(content: string): {
  meta: JsonRecord;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { meta: {}, body: content };
  }
  try {
    const loaded = yaml.load(match[1] ?? "");
    return {
      meta: isRecord(loaded) ? loaded : {},
      body: content.slice(match[0].length),
    };
  } catch {
    return { meta: {}, body: content.slice(match[0].length) };
  }
}

function extractFirstHeading(markdown: string): string | undefined {
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^#\s+(.+)$/);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  return undefined;
}

function summarizeMarkdown(markdown: string): string | undefined {
  const lines = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith("```"));
  if (lines.length === 0) {
    return undefined;
  }
  const joined = lines.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) {
    return undefined;
  }
  return joined.length <= PREVIEW_MAX_CHARS
    ? joined
    : `${joined.slice(0, PREVIEW_MAX_CHARS - 1)}…`;
}

type ArtifactIndexEntry = {
  id?: string;
  type?: string;
  title?: string;
  filePath?: string;
  tags?: string[];
  preview?: string;
  createdAt?: string;
};

async function loadArtifactIndex(
  artifactsDir: string,
): Promise<Map<string, ArtifactIndexEntry>> {
  const indexByName = new Map<string, ArtifactIndexEntry>();
  const indexPath = join(artifactsDir, "index.jsonl");
  try {
    const raw = await readTextCapped(indexPath);
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!isRecord(parsed)) continue;
        const filePath = asString(parsed.filePath);
        if (!filePath) continue;
        indexByName.set(basename(filePath), {
          id: asString(parsed.id),
          type: asString(parsed.type),
          title: asString(parsed.title),
          filePath,
          tags: asStringArray(parsed.tags),
          preview: asString(parsed.preview),
          createdAt: asString(parsed.createdAt),
        });
      } catch {
        continue;
      }
    }
  } catch {
    // No index.jsonl — direct directory scan still works.
  }
  return indexByName;
}

async function loadArtifacts(
  hoomanDir: string,
): Promise<HarnessArtifactInfo[]> {
  const artifactsDir = join(hoomanDir, "artifacts");
  let entries;
  try {
    entries = await readdir(artifactsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const indexByName = await loadArtifactIndex(artifactsDir);
  const items: HarnessArtifactInfo[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = extname(entry.name).toLowerCase();
    if (ext !== ".md" && ext !== ".json") continue;

    const filePath = join(artifactsDir, entry.name);
    const indexed = indexByName.get(entry.name);
    let mtimeIso: string | undefined;
    try {
      const info = await stat(filePath);
      mtimeIso = info.mtime.toISOString();
    } catch {
      // Ignore stat failure.
    }

    if (ext === ".md") {
      let title = indexed?.title;
      let kind = indexed?.type;
      let date = indexed?.createdAt;
      let preview = indexed?.preview;
      let tags = indexed?.tags ?? [];
      let id = indexed?.id ?? entry.name;

      try {
        const raw = await readTextCapped(filePath);
        const { meta, body } = parseMarkdownFrontmatter(raw);
        id = asString(meta.id) ?? id;
        title =
          asString(meta.title) ??
          title ??
          extractFirstHeading(body) ??
          humanizeFileName(entry.name);
        kind = asString(meta.type) ?? asString(meta.kind) ?? kind ?? "markdown";
        date =
          asString(meta.createdAt) ??
          asString(meta.date) ??
          date ??
          extractDateFromFileName(entry.name) ??
          mtimeIso;
        const metaTags = asStringArray(meta.tags);
        if (metaTags.length > 0) {
          tags = metaTags;
        }
        preview = preview ?? summarizeMarkdown(body);
      } catch {
        title = title ?? humanizeFileName(entry.name);
        kind = kind ?? "markdown";
        date = date ?? extractDateFromFileName(entry.name) ?? mtimeIso;
      }

      items.push({
        id,
        title,
        kind,
        date,
        path: filePath,
        fileName: entry.name,
        preview,
        tags,
      });
      continue;
    }

    // `.json` artifact
    let title = indexed?.title ?? humanizeFileName(entry.name);
    let kind = indexed?.type ?? "json";
    let date =
      indexed?.createdAt ?? extractDateFromFileName(entry.name) ?? mtimeIso;
    let preview = indexed?.preview;
    let tags = indexed?.tags ?? [];
    let id = indexed?.id ?? entry.name;

    try {
      const raw = await readTextCapped(filePath);
      const parsed = JSON.parse(raw) as unknown;
      if (isRecord(parsed)) {
        id = asString(parsed.id) ?? id;
        title = asString(parsed.title) ?? asString(parsed.name) ?? title;
        kind = asString(parsed.type) ?? asString(parsed.kind) ?? kind;
        date =
          asString(parsed.createdAt) ??
          asString(parsed.updatedAt) ??
          asString(parsed.date) ??
          date;
        const parsedTags = asStringArray(parsed.tags);
        if (parsedTags.length > 0) {
          tags = parsedTags;
        }
        preview =
          asString(parsed.summary) ??
          asString(parsed.description) ??
          preview ??
          `JSON keys: ${Object.keys(parsed).slice(0, 6).join(", ")}`;
      }
    } catch {
      preview = preview ?? "JSON artifact";
    }

    items.push({
      id,
      title,
      kind,
      date,
      path: filePath,
      fileName: entry.name,
      preview,
      tags,
    });
  }

  return items.sort((a, b) => {
    const dateCmp = (b.date ?? "").localeCompare(a.date ?? "");
    return dateCmp !== 0 ? dateCmp : a.fileName.localeCompare(b.fileName);
  });
}

async function collectFilesRecursive(
  dir: string,
  maxDepth: number,
  depth = 0,
): Promise<string[]> {
  if (depth > maxDepth) {
    return [];
  }
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isFile()) {
      files.push(full);
    } else if (entry.isDirectory() && depth < maxDepth) {
      files.push(...(await collectFilesRecursive(full, maxDepth, depth + 1)));
    }
  }
  return files;
}

async function loadKnowledgeFiles(
  hoomanDir: string,
): Promise<{ files: HarnessKnowledgeFileInfo[]; knowledgeDbExists: boolean }> {
  const memoryDir = join(hoomanDir, "memory");
  const candidatePaths = await collectFilesRecursive(memoryDir, 2);
  const files: HarnessKnowledgeFileInfo[] = [];

  for (const filePath of candidatePaths) {
    const fileName = basename(filePath);
    const ext = extname(fileName).toLowerCase();
    if (
      ext !== ".md" &&
      ext !== ".markdown" &&
      ext !== ".txt" &&
      ext !== ".jsonl"
    ) {
      continue;
    }

    const rel = relative(memoryDir, filePath).replaceAll("\\", "/");
    let updatedAt: string | undefined;
    try {
      const info = await stat(filePath);
      updatedAt = info.mtime.toISOString();
    } catch {
      // Ignore stat failure.
    }

    if (ext === ".jsonl") {
      let entryCount = 0;
      let preview: string | undefined;
      try {
        const raw = await readTextCapped(filePath);
        const lines = raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        entryCount = lines.length;
        for (let i = lines.length - 1; i >= 0; i -= 1) {
          try {
            const parsed = JSON.parse(lines[i]!) as unknown;
            if (isRecord(parsed)) {
              const content = asString(parsed.content);
              if (content) {
                preview =
                  content.length <= PREVIEW_MAX_CHARS
                    ? content
                    : `${content.slice(0, PREVIEW_MAX_CHARS - 1)}…`;
                break;
              }
            }
          } catch {
            continue;
          }
        }
      } catch {
        // Ignore read error.
      }
      files.push({
        id: rel,
        title: humanizeFileName(fileName),
        fileName,
        relativePath: rel,
        path: filePath,
        kind: "jsonl",
        updatedAt,
        preview,
        entryCount,
      });
      continue;
    }

    let title = humanizeFileName(fileName);
    let preview: string | undefined;
    try {
      const raw = await readTextCapped(filePath);
      const { meta, body } = parseMarkdownFrontmatter(raw);
      title = asString(meta.title) ?? extractFirstHeading(body) ?? title;
      preview = summarizeMarkdown(body);
    } catch {
      // Ignore read error.
    }

    files.push({
      id: rel,
      title,
      fileName,
      relativePath: rel,
      path: filePath,
      kind: ext === ".txt" ? "note" : "markdown",
      updatedAt,
      preview,
    });
  }

  files.sort((a, b) => {
    const dateCmp = (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    return dateCmp !== 0
      ? dateCmp
      : a.relativePath.localeCompare(b.relativePath);
  });

  const knowledgeDbExists =
    (await pathExists(join(hoomanDir, "knowledge.db"))) ||
    (await pathExists(join(hoomanDir, "knowledge", "knowledge.db")));

  return { files, knowledgeDbExists };
}

function parsePolicyRules(value: unknown): HarnessPolicyRuleInfo[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rules: HarnessPolicyRuleInfo[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const tool = asString(item.tool);
    if (!tool) continue;
    rules.push({
      tool,
      pattern: asString(item.pattern),
      reason: asString(item.reason),
    });
  }
  return rules;
}

async function loadPolicy(hoomanDir: string): Promise<HarnessPolicyInfo> {
  const filePath = join(hoomanDir, "policy.json");
  const base: HarnessPolicyInfo = {
    exists: false,
    path: filePath,
    deny: [],
    requireApproval: [],
    secretScan: {
      enabled: false,
      blockOnMatch: true,
      customPatternCount: 0,
    },
  };
  if (!(await pathExists(filePath))) {
    return base;
  }
  base.exists = true;
  try {
    const raw = await readTextCapped(filePath);
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) {
      base.parseError = "policy.json must contain a JSON object.";
      return base;
    }
    base.deny = parsePolicyRules(parsed.deny);
    base.requireApproval = parsePolicyRules(parsed.requireApproval);
    const scan = isRecord(parsed.secretScan) ? parsed.secretScan : undefined;
    if (scan) {
      base.secretScan = {
        enabled: scan.enabled === true,
        blockOnMatch:
          typeof scan.blockOnMatch === "boolean" ? scan.blockOnMatch : true,
        customPatternCount: Array.isArray(scan.customPatterns)
          ? scan.customPatterns.length
          : 0,
      };
    }
  } catch (error) {
    base.parseError = describeError(error);
  }
  return base;
}

function parseHookEntries(value: unknown): HarnessHookEntryInfo[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const entries: HarnessHookEntryInfo[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const command = asString(item.command);
    if (!command) continue;
    entries.push({
      id: asString(item.id),
      matcher: asString(item.matcher),
      command,
      timeoutMs: asNumber(item.timeoutMs),
      maxRetries: asNumber(item.maxRetries),
      failClosed:
        typeof item.failClosed === "boolean" ? item.failClosed : undefined,
    });
  }
  return entries;
}

async function loadHooks(hoomanDir: string): Promise<HarnessHooksInfo> {
  const filePath = join(hoomanDir, "hooks.json");
  const base: HarnessHooksInfo = {
    exists: false,
    path: filePath,
    PreToolUse: [],
    PostToolUse: [],
    Stop: [],
    SessionStart: [],
    PreCompact: [],
  };
  if (!(await pathExists(filePath))) {
    return base;
  }
  base.exists = true;
  try {
    const raw = await readTextCapped(filePath);
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) {
      base.parseError = "hooks.json must contain a JSON object.";
      return base;
    }
    base.PreToolUse = parseHookEntries(parsed.PreToolUse);
    base.PostToolUse = parseHookEntries(parsed.PostToolUse);
    base.Stop = parseHookEntries(parsed.Stop);
    base.SessionStart = parseHookEntries(parsed.SessionStart);
    base.PreCompact = parseHookEntries(parsed.PreCompact);
  } catch (error) {
    base.parseError = describeError(error);
  }
  return base;
}

async function loadWorkflows(
  hoomanDir: string,
): Promise<HarnessWorkflowInfo[]> {
  const workflowsDir = join(hoomanDir, "workflows");
  let entries;
  try {
    entries = await readdir(workflowsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const workflows: HarnessWorkflowInfo[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = extname(entry.name).toLowerCase();
    if (ext !== ".yaml" && ext !== ".yml") continue;

    const filePath = join(workflowsDir, entry.name);
    const fallbackName = entry.name.replace(/\.ya?ml$/i, "");

    try {
      const raw = await readTextCapped(filePath);
      const parsed = yaml.load(raw);
      if (!isRecord(parsed)) {
        workflows.push({
          name: fallbackName,
          fileName: entry.name,
          path: filePath,
          stepCount: 0,
          stepTypes: [],
          parseError: "Workflow file must define a YAML mapping.",
        });
        continue;
      }
      const steps = Array.isArray(parsed.steps) ? parsed.steps : [];
      const stepTypes = [
        ...new Set(
          steps
            .map((step) => (isRecord(step) ? asString(step.type) : undefined))
            .filter((type): type is string => Boolean(type)),
        ),
      ];
      workflows.push({
        name: asString(parsed.name) ?? fallbackName,
        fileName: entry.name,
        path: filePath,
        description: asString(parsed.description),
        stepCount: steps.length,
        stepTypes,
      });
    } catch (error) {
      workflows.push({
        name: fallbackName,
        fileName: entry.name,
        path: filePath,
        stepCount: 0,
        stepTypes: [],
        parseError: describeError(error),
      });
    }
  }

  return workflows.sort((a, b) => a.name.localeCompare(b.name));
}

async function loadPacks(hoomanDir: string): Promise<HarnessPacksInfo> {
  const filePath = join(hoomanDir, "packs.lock.json");
  const base: HarnessPacksInfo = {
    exists: false,
    path: filePath,
    packs: [],
  };
  if (!(await pathExists(filePath))) {
    return base;
  }
  base.exists = true;
  try {
    const raw = await readTextCapped(filePath);
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) {
      base.parseError = "packs.lock.json must contain a JSON object.";
      return base;
    }
    const packsObj = isRecord(parsed.packs) ? parsed.packs : {};
    const packs: HarnessPackInfo[] = [];
    for (const [key, value] of Object.entries(packsObj)) {
      if (!isRecord(value)) continue;
      packs.push({
        name: asString(value.name) ?? key,
        version: asString(value.version) ?? "0.0.0",
        source: asString(value.source) ?? "",
        digest: asString(value.digest),
        installedAt: asString(value.installedAt),
        installedFileCount: Array.isArray(value.installedFiles)
          ? value.installedFiles.length
          : 0,
      });
    }
    base.packs = packs.sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    base.parseError = describeError(error);
  }
  return base;
}

/**
 * Read-only workspace inspection of `.hooman/` for the VS Code Harness
 * Inspector view. Never writes to disk and tolerates missing/malformed files.
 */
export async function loadHarnessInspectorState(
  workspaceRoot: string,
): Promise<HarnessInspectorStateInfo> {
  const hoomanDir = join(workspaceRoot, ".hooman");
  const [
    hoomanDirExists,
    artifacts,
    knowledge,
    policy,
    hooks,
    workflows,
    packs,
  ] = await Promise.all([
    pathExists(hoomanDir),
    loadArtifacts(hoomanDir),
    loadKnowledgeFiles(hoomanDir),
    loadPolicy(hoomanDir),
    loadHooks(hoomanDir),
    loadWorkflows(hoomanDir),
    loadPacks(hoomanDir),
  ]);

  return {
    workspaceRoot,
    hoomanDir,
    hoomanDirExists,
    loadedAt: new Date().toISOString(),
    artifacts,
    knowledgeFiles: knowledge.files,
    knowledgeDbExists: knowledge.knowledgeDbExists,
    policy,
    hooks,
    workflows,
    packs,
  };
}
