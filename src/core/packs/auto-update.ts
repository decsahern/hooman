import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { installPack, readPacksLock } from "./installer.js";
import { PackManifestSchema, type PackLockEntry } from "./schema.js";

const DEFAULT_GIT_TIMEOUT_MS = 5_000;

export type PackFreshnessStatus = "up_to_date" | "update_available" | "unknown";

export type PackFreshnessItem = {
  id: string;
  version: string;
  latestVersion?: string;
  source: string;
  status: PackFreshnessStatus;
  currentHash?: string;
  latestHash?: string;
  reason?: string;
};

export type CheckPackFreshnessOptions = {
  cwd: string;
  gitTimeoutMs?: number;
};

export type AutoSyncPackAction = {
  id: string;
  source: string;
  previousVersion: string;
  newVersion: string;
  previousHash?: string;
  newHash: string;
  status: "updated" | "failed";
  error?: string;
};

export type AutoSyncInstalledPacksOptions = {
  cwd: string;
  apply?: boolean;
  gitTimeoutMs?: number;
};

export type AutoSyncInstalledPacksResult = {
  applied: boolean;
  checked: PackFreshnessItem[];
  updated: AutoSyncPackAction[];
  failed: AutoSyncPackAction[];
};

type RemoteSyncCacheEntry = {
  remoteHead: string;
  digest: string;
  syncedAt: string;
};

function isRemoteGitSource(source: string): boolean {
  return /^(?:https?:\/\/|git@|ssh:\/\/)/.test(source.trim());
}

function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function collectFilesSorted(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        out.push(full);
      }
    }
  };
  if (existsSync(root)) {
    walk(root);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/**
 * Computes the exact same destination-relative SHA-256 digest that `installPack`
 * records in `.hooman/packs.lock.json`, directly from a local pack source dir.
 */
function computeLocalPackSourceDigest(packRoot: string): {
  version: string;
  digest: string;
} {
  const manifestPath = join(packRoot, "hooman-pack.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing hooman-pack.json in "${packRoot}".`);
  }
  const manifest = PackManifestSchema.parse(
    JSON.parse(readFileSync(manifestPath, "utf8")),
  );

  // Map destination-relative path (".hooman/...") -> absolute source path
  const fileMap = new Map<string, string>();

  const addDirAsset = (srcRel: string | undefined, destSubdir: string) => {
    if (!srcRel) {
      return;
    }
    const srcDir = join(packRoot, srcRel);
    if (!existsSync(srcDir)) {
      return;
    }
    for (const srcFile of collectFilesSorted(srcDir)) {
      const relInSubdir = relative(srcDir, srcFile).replaceAll("\\", "/");
      fileMap.set(`.hooman/${destSubdir}/${relInSubdir}`, srcFile);
    }
  };

  const addFileAsset = (srcRel: string | undefined, destName: string) => {
    if (!srcRel) {
      return;
    }
    const srcFile = join(packRoot, srcRel);
    if (!existsSync(srcFile)) {
      return;
    }
    fileMap.set(`.hooman/${destName}`, srcFile);
  };

  addDirAsset(manifest.skillsDir, "skills");
  addDirAsset(manifest.agentsDir, "agents");
  addDirAsset(manifest.workflowsDir, "workflows");
  addDirAsset(manifest.profilesDir, "profiles");
  addFileAsset(manifest.policyFile, "policy.json");
  addFileAsset(manifest.hooksFile, "hooks.json");
  addFileAsset(manifest.workspaceTemplate, "workspace.json");
  addFileAsset(manifest.mcpTemplate, "mcp.template.json");

  const sortedRelPaths = [...fileMap.keys()].sort((a, b) => a.localeCompare(b));
  if (sortedRelPaths.length === 0) {
    return {
      version: manifest.version,
      digest: sha256Buffer(readFileSync(manifestPath)),
    };
  }

  const hash = createHash("sha256");
  for (const relPath of sortedRelPaths) {
    const srcFile = fileMap.get(relPath);
    if (!srcFile) {
      continue;
    }
    hash.update(relPath);
    hash.update("\0");
    hash.update(readFileSync(srcFile));
    hash.update("\0");
  }

  return {
    version: manifest.version,
    digest: hash.digest("hex"),
  };
}

function queryGitRemoteHead(source: string, timeoutMs: number): string | null {
  try {
    const output = execFileSync("git", ["ls-remote", source.trim(), "HEAD"], {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    const firstLine = output.trim().split(/\r?\n/)[0] ?? "";
    const match = firstLine.match(/^([0-9a-f]{40})\s+/i);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function remoteSyncCachePath(cwd: string): string {
  return join(resolve(cwd), ".hooman", "packs-remote-heads.json");
}

function readRemoteSyncCache(
  cwd: string,
): Record<string, RemoteSyncCacheEntry> {
  const path = remoteSyncCachePath(cwd);
  if (!existsSync(path)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, RemoteSyncCacheEntry>;
    }
  } catch {
    // ignore corrupt cache
  }
  return {};
}

function writeRemoteSyncCache(
  cwd: string,
  cache: Record<string, RemoteSyncCacheEntry>,
): void {
  const path = remoteSyncCachePath(cwd);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
}

function inspectPackEntry(
  entry: PackLockEntry,
  resolvedCwd: string,
  gitTimeoutMs: number,
  remoteCache: Record<string, RemoteSyncCacheEntry>,
): PackFreshnessItem {
  if (isRemoteGitSource(entry.source)) {
    const latestHead = queryGitRemoteHead(entry.source, gitTimeoutMs);
    if (!latestHead) {
      return {
        id: entry.name,
        version: entry.version,
        source: entry.source,
        status: "unknown",
        currentHash: entry.digest,
        reason: "Unable to query remote Git HEAD within timeout.",
      };
    }

    const cached = remoteCache[entry.name];
    const currentHash =
      cached && cached.digest === entry.digest
        ? cached.remoteHead
        : entry.digest;
    const isUpToDate = currentHash === latestHead;

    return {
      id: entry.name,
      version: entry.version,
      source: entry.source,
      status: isUpToDate ? "up_to_date" : "update_available",
      currentHash,
      latestHash: latestHead,
    };
  }

  const localRoot = resolve(resolvedCwd, entry.source);
  if (!existsSync(localRoot)) {
    return {
      id: entry.name,
      version: entry.version,
      source: entry.source,
      status: "unknown",
      currentHash: entry.digest,
      reason: `Local pack source path not found: ${localRoot}`,
    };
  }

  try {
    const latest = computeLocalPackSourceDigest(localRoot);
    const isUpToDate =
      latest.digest === entry.digest && latest.version === entry.version;
    return {
      id: entry.name,
      version: entry.version,
      latestVersion: latest.version,
      source: entry.source,
      status: isUpToDate ? "up_to_date" : "update_available",
      currentHash: entry.digest,
      latestHash: latest.digest,
    };
  } catch (err) {
    return {
      id: entry.name,
      version: entry.version,
      source: entry.source,
      status: "unknown",
      currentHash: entry.digest,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Reads `.hooman/packs.lock.json` and checks each installed pack's source
 * (local manifest/file hash or remote Git HEAD via `git ls-remote` with a safe
 * short timeout) to detect stale policies, hooks, or review lessons.
 */
export function checkPackFreshness(
  options: CheckPackFreshnessOptions,
): PackFreshnessItem[] {
  const resolvedCwd = resolve(options.cwd);
  const gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const lock = readPacksLock(resolvedCwd);
  const remoteCache = readRemoteSyncCache(resolvedCwd);

  return Object.values(lock.packs)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) =>
      inspectPackEntry(entry, resolvedCwd, gitTimeoutMs, remoteCache),
    );
}

/**
 * Checks freshness of all installed packs and, when `apply: true`,
 * automatically re-installs stale packs via `installPack` so teams never run
 * outdated policies, hooks, or review lessons due to human forgetfulness.
 */
export function autoSyncInstalledPacks(
  options: AutoSyncInstalledPacksOptions,
): AutoSyncInstalledPacksResult {
  const resolvedCwd = resolve(options.cwd);
  const apply = options.apply === true;
  const gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const checked = checkPackFreshness({ cwd: resolvedCwd, gitTimeoutMs });

  if (!apply) {
    return {
      applied: false,
      checked,
      updated: [],
      failed: [],
    };
  }

  const updated: AutoSyncPackAction[] = [];
  const failed: AutoSyncPackAction[] = [];
  const remoteCache = readRemoteSyncCache(resolvedCwd);
  let remoteCacheDirty = false;

  for (const item of checked) {
    if (item.status !== "update_available") {
      continue;
    }

    const sourceArg = isRemoteGitSource(item.source)
      ? item.source
      : resolve(resolvedCwd, item.source);

    try {
      const installed = installPack(sourceArg, resolvedCwd);
      if (isRemoteGitSource(item.source) && item.latestHash) {
        remoteCache[installed.name] = {
          remoteHead: item.latestHash,
          digest: installed.digest,
          syncedAt: new Date().toISOString(),
        };
        remoteCacheDirty = true;
      }
      updated.push({
        id: installed.name,
        source: item.source,
        previousVersion: item.version,
        newVersion: installed.version,
        ...(item.currentHash ? { previousHash: item.currentHash } : {}),
        newHash: installed.digest,
        status: "updated",
      });
    } catch (err) {
      failed.push({
        id: item.id,
        source: item.source,
        previousVersion: item.version,
        newVersion: item.version,
        ...(item.currentHash ? { previousHash: item.currentHash } : {}),
        newHash: item.currentHash ?? "",
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (remoteCacheDirty) {
    writeRemoteSyncCache(resolvedCwd, remoteCache);
  }

  return {
    applied: true,
    checked,
    updated,
    failed,
  };
}
