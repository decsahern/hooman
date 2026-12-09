import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { APP_FOLDER } from "../utils/paths.js";
import type { KnowledgeEntityType, KnowledgeScope } from "./schema.js";
import type { KnowledgeStore } from "./store.js";

export type AutoIngestOptions = {
  cwd: string;
  store: KnowledgeStore;
  scope?: KnowledgeScope;
  maxFiles?: number;
  maxCharsPerFile?: number;
};

export type AutoIngestCategoryCounts = {
  docs: number;
  governance: number;
  org: number;
  workspace: number;
};

export type AutoIngestResult = {
  ok: true;
  filesScanned: number;
  recordsUpserted: number;
  skippedFiles: number;
  categories: AutoIngestCategoryCounts;
  recordIds: string[];
  ingestedAt: string;
};

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "vendor",
  "coverage",
  ".turbo",
  "reference",
  ".cache",
]);

const SENSITIVE_FILE_RE =
  /(?:^\.env(?:$|\.)|secret|credential|token|private|id_rsa|oauth-tokens|\.(?:pem|key|p12|pfx|sqlite3?|db)$)/i;

const ROOT_DOC_CANDIDATES = [
  "README.md",
  "AGENTS.md",
  "DESIGN.md",
  "PR_REVIEW_LESSONS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
] as const;

/**
 * Redacts API tokens, bearer headers, and inline secret assignments before
 * persisting workspace content into the Knowledge Brain.
 */
export function redactSensitiveText(text: string): string {
  return text
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|ATBB[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|rk_live_[A-Za-z0-9]{16,}|sk_live_[A-Za-z0-9]{16,}|apify_api_[A-Za-z0-9]{16,})\b/g, "[REDACTED_TOKEN]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{16,}/gi, "Bearer [REDACTED_TOKEN]")
    .replace(
      /\b(api[_-]?key|secret|password|token)\s*[:=]\s*(["']?)[A-Za-z0-9._\-/+=]{12,}\2/gi,
      "$1=[REDACTED]",
    );
}

function deterministicRecordId(relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/");
  const digest = createHash("sha256")
    .update(normalized)
    .digest("hex")
    .slice(0, 16);
  return `ingest:ws:${digest}`;
}

function extractMarkdownTitle(content: string, fallback: string): string {
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*#\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return fallback;
}

function readUtf8Safe(filePath: string): string | null {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size > 512 * 1024) {
      return null;
    }
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function collectMarkdownFiles(
  dirPath: string,
  maxDepth: number,
  depth: number = 0,
): string[] {
  if (depth > maxDepth || !existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (SENSITIVE_FILE_RE.test(entry.name)) {
      continue;
    }
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      results.push(...collectMarkdownFiles(full, maxDepth, depth + 1));
    } else if (entry.isFile() && /\.(?:md|mdx)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

type PreparedCandidate = {
  relPath: string;
  category: keyof AutoIngestCategoryCounts;
  entityType: KnowledgeEntityType;
  title: string;
  compiledTruth: string;
  tags: string[];
};

function prepareMarkdownCandidate(
  cwd: string,
  filePath: string,
  category: keyof AutoIngestCategoryCounts,
  maxChars: number,
): PreparedCandidate | null {
  const fileName = basename(filePath);
  if (SENSITIVE_FILE_RE.test(fileName)) {
    return null;
  }
  const raw = readUtf8Safe(filePath);
  if (!raw || !raw.trim()) {
    return null;
  }
  const relPath = relative(cwd, filePath).replace(/\\/g, "/");
  const redacted = redactSensitiveText(raw).trim();
  if (!redacted) {
    return null;
  }
  const truncated =
    redacted.length > maxChars
      ? `${redacted.slice(0, maxChars)}\n\n[Truncated]`
      : redacted;
  const fallbackTitle = relPath;
  const title = extractMarkdownTitle(redacted, fallbackTitle);
  const entityType: KnowledgeEntityType =
    fileName === "README.md" || fileName === "DESIGN.md" ? "project" : "note";

  return {
    relPath,
    category,
    entityType,
    title,
    compiledTruth: truncated,
    tags: ["auto-ingest", category, fileName.toLowerCase()],
  };
}

function summarizePackageJson(
  cwd: string,
  maxChars: number,
): PreparedCandidate | null {
  const filePath = join(cwd, "package.json");
  const raw = readUtf8Safe(filePath);
  if (!raw) {
    return null;
  }
  try {
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const lines: string[] = [];
    if (typeof pkg.name === "string" && pkg.name.trim()) {
      lines.push(`Package: ${pkg.name.trim()}`);
    }
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      lines.push(`Version: ${pkg.version.trim()}`);
    }
    if (typeof pkg.description === "string" && pkg.description.trim()) {
      lines.push(`Description: ${pkg.description.trim()}`);
    }
    if (
      pkg.scripts &&
      typeof pkg.scripts === "object" &&
      !Array.isArray(pkg.scripts)
    ) {
      const scriptKeys = Object.keys(pkg.scripts);
      if (scriptKeys.length > 0) {
        lines.push(`Available scripts: ${scriptKeys.join(", ")}`);
      }
    }
    if (lines.length === 0) {
      return null;
    }
    const summary = redactSensitiveText(lines.join("\n")).slice(0, maxChars);
    return {
      relPath: "package.json",
      category: "workspace",
      entityType: "project",
      title:
        typeof pkg.name === "string" && pkg.name.trim()
          ? `Project: ${pkg.name.trim()}`
          : "Project package metadata",
      compiledTruth: summary,
      tags: ["auto-ingest", "workspace", "package"],
    };
  } catch {
    return null;
  }
}

function summarizePeopleJson(
  cwd: string,
  maxChars: number,
): PreparedCandidate | null {
  const relPath = `${APP_FOLDER}/org/people.json`;
  const raw = readUtf8Safe(join(cwd, APP_FOLDER, "org", "people.json"));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as { members?: unknown[] };
    const members = Array.isArray(parsed.members) ? parsed.members : [];
    const lines: string[] = [];
    for (const entry of members) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        continue;
      }
      const m = entry as Record<string, unknown>;
      const name = typeof m.name === "string" ? m.name.trim() : "";
      const id = typeof m.id === "string" ? m.id.trim() : "";
      const role = typeof m.role === "string" ? m.role.trim() : "member";
      const scopes = Array.isArray(m.scopes)
        ? m.scopes.filter((s): s is string => typeof s === "string")
        : [];
      if (name || id) {
        lines.push(
          `- ${name || id} (role: ${role}${scopes.length > 0 ? `, scopes: ${scopes.join(", ")}` : ""})`,
        );
      }
    }
    if (lines.length === 0) {
      return null;
    }
    return {
      relPath,
      category: "org",
      entityType: "person",
      title: "Organization directory & roles",
      compiledTruth: redactSensitiveText(lines.join("\n")).slice(0, maxChars),
      tags: ["auto-ingest", "org", "people"],
    };
  } catch {
    return null;
  }
}

function summarizeWorkspaceJson(
  cwd: string,
  maxChars: number,
): PreparedCandidate | null {
  const relPath = `${APP_FOLDER}/workspace.json`;
  const raw = readUtf8Safe(join(cwd, APP_FOLDER, "workspace.json"));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as { repos?: unknown[] };
    const repos = Array.isArray(parsed.repos) ? parsed.repos : [];
    const lines: string[] = [];
    for (const entry of repos.slice(0, 60)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        continue;
      }
      const r = entry as Record<string, unknown>;
      const name = typeof r.name === "string" ? r.name.trim() : "";
      const branch =
        typeof r.defaultBranch === "string" ? r.defaultBranch.trim() : "";
      const role = typeof r.role === "string" ? r.role.trim() : "";
      if (name) {
        lines.push(
          `- ${name}${branch ? ` (${branch})` : ""}${role ? `: ${role}` : ""}`,
        );
      }
    }
    if (lines.length === 0) {
      return null;
    }
    return {
      relPath,
      category: "workspace",
      entityType: "project",
      title: `Workspace repository map (${repos.length} repo(s))`,
      compiledTruth: redactSensitiveText(lines.join("\n")).slice(0, maxChars),
      tags: ["auto-ingest", "workspace", "repos"],
    };
  } catch {
    return null;
  }
}

function summarizePolicyJson(
  cwd: string,
  maxChars: number,
): PreparedCandidate | null {
  const relPath = `${APP_FOLDER}/policy.json`;
  const raw = readUtf8Safe(join(cwd, APP_FOLDER, "policy.json"));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as {
      allow?: unknown[];
      requireApproval?: unknown[];
      deny?: unknown[];
    };
    const allow = Array.isArray(parsed.allow) ? parsed.allow.length : 0;
    const approve = Array.isArray(parsed.requireApproval)
      ? parsed.requireApproval.length
      : 0;
    const deny = Array.isArray(parsed.deny) ? parsed.deny.length : 0;
    const summary = [
      `Allow rules: ${allow}`,
      `Require-approval rules: ${approve}`,
      `Deny rules: ${deny}`,
    ].join("\n");
    return {
      relPath,
      category: "governance",
      entityType: "decision",
      title: "Workspace governance policy guardrails",
      compiledTruth: summary.slice(0, maxChars),
      tags: ["auto-ingest", "governance", "policy"],
    };
  } catch {
    return null;
  }
}

function summarizeMcpJsonSafe(
  cwd: string,
  maxChars: number,
): PreparedCandidate | null {
  const relPath = `${APP_FOLDER}/mcp.json`;
  const raw = readUtf8Safe(join(cwd, APP_FOLDER, "mcp.json"));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as {
      mcpServers?: Record<string, Record<string, unknown>>;
    };
    const servers =
      parsed.mcpServers && typeof parsed.mcpServers === "object"
        ? parsed.mcpServers
        : {};
    const names = Object.keys(servers).sort((a, b) => a.localeCompare(b));
    if (names.length === 0) {
      return null;
    }
    // Extract ONLY server name and transport type (never env/headers/credentials).
    const lines = names.map((name) => {
      const cfg = servers[name];
      const transport =
        cfg && typeof cfg.type === "string"
          ? cfg.type
          : cfg && typeof cfg.url === "string"
            ? "streamable-http"
            : "stdio";
      return `- ${name} (${transport})`;
    });
    return {
      relPath,
      category: "workspace",
      entityType: "note",
      title: "Configured MCP tool servers",
      compiledTruth: lines.join("\n").slice(0, maxChars),
      tags: ["auto-ingest", "workspace", "mcp"],
    };
  } catch {
    return null;
  }
}

/**
 * Safely scans high-signal workspace documentation and non-secret metadata
 * in read-only mode to populate Hooman's Knowledge Brain in one click.
 */
export function autoIngestWorkspaceContext(
  options: AutoIngestOptions,
): AutoIngestResult {
  const cwd = options.cwd;
  const scope = options.scope ?? "org";
  const maxFiles = Math.max(1, options.maxFiles ?? 40);
  const maxChars = Math.max(256, options.maxCharsPerFile ?? 4000);

  const candidates: PreparedCandidate[] = [];
  let skippedFiles = 0;

  // Inspect root entries to count ignored sensitive files accurately while staying fast.
  try {
    for (const entry of readdirSync(cwd, { withFileTypes: true })) {
      if (entry.isFile() && SENSITIVE_FILE_RE.test(entry.name)) {
        skippedFiles += 1;
      }
    }
  } catch {
    // ignore unreadable directory
  }

  // 1. Root documentation
  for (const docName of ROOT_DOC_CANDIDATES) {
    const fullPath = join(cwd, docName);
    if (!existsSync(fullPath)) {
      continue;
    }
    const candidate = prepareMarkdownCandidate(cwd, fullPath, "docs", maxChars);
    if (candidate) {
      candidates.push(candidate);
    } else {
      skippedFiles += 1;
    }
  }

  // 2. Structured workspace/org/governance metadata
  for (const structured of [
    summarizePackageJson(cwd, maxChars),
    summarizePeopleJson(cwd, maxChars),
    summarizeWorkspaceJson(cwd, maxChars),
    summarizePolicyJson(cwd, maxChars),
    summarizeMcpJsonSafe(cwd, maxChars),
  ]) {
    if (structured) {
      candidates.push(structured);
    }
  }

  // 3. Markdown docs under docs/, .hooman/knowledge/, and .hooman/skills/
  const extraDocDirs: Array<{
    dir: string;
    category: keyof AutoIngestCategoryCounts;
  }> = [
    { dir: join(cwd, "docs"), category: "docs" },
    { dir: join(cwd, APP_FOLDER, "knowledge"), category: "docs" },
    { dir: join(cwd, APP_FOLDER, "skills"), category: "workspace" },
  ];

  const seenRelPaths = new Set(candidates.map((c) => c.relPath));
  for (const { dir, category } of extraDocDirs) {
    const mdFiles = collectMarkdownFiles(dir, 3);
    for (const filePath of mdFiles) {
      const rel = relative(cwd, filePath).replace(/\\/g, "/");
      if (seenRelPaths.has(rel)) {
        continue;
      }
      seenRelPaths.add(rel);
      const candidate = prepareMarkdownCandidate(
        cwd,
        filePath,
        category,
        maxChars,
      );
      if (candidate) {
        candidates.push(candidate);
      } else {
        skippedFiles += 1;
      }
    }
  }

  const bounded = candidates.slice(0, maxFiles);
  skippedFiles += Math.max(0, candidates.length - bounded.length);

  const categories: AutoIngestCategoryCounts = {
    docs: 0,
    governance: 0,
    org: 0,
    workspace: 0,
  };
  const recordIds: string[] = [];

  for (const item of bounded) {
    const recordId = deterministicRecordId(item.relPath);
    options.store.upsertRecord({
      id: recordId,
      slug: recordId,
      scope,
      type: item.entityType,
      title: item.title,
      compiledTruth: item.compiledTruth,
      authority: "member",
      status: "confirmed",
      source: `auto-ingest:${item.relPath}`,
      actor: "auto-ingest",
      tags: item.tags,
      visibility: "org",
    });
    categories[item.category] += 1;
    recordIds.push(recordId);
  }

  return {
    ok: true,
    filesScanned: bounded.length,
    recordsUpserted: recordIds.length,
    skippedFiles,
    categories,
    recordIds,
    ingestedAt: new Date().toISOString(),
  };
}
