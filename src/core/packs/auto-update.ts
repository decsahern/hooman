import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  collectSafePackDirFiles,
  installPack,
  readPacksLock,
  resolveSafePackAssetPath,
  type InstallPackOptions,
} from "./installer.js";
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

export type AutoSyncInstalledPacksOptions = InstallPackOptions & {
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

  const fileMap = new Map<string, string>();

  const addDirAsset = (
    srcRel: string | undefined,
    fieldName: string,
    destSubdir: string,
  ) => {
    if (!srcRel) {
      return;
    }
    const srcDir = resolveSafePackAssetPath(packRoot, srcRel, fieldName);
    if (!existsSync(srcDir)) {
      return;
    }
    for (const srcFile of collectSafePackDirFiles(srcDir, packRoot)) {
      const relInSubdir = relative(srcDir, srcFile).replaceAll("\\", "/");
      fileMap.set(`.hooman/${destSubdir}/${relInSubdir}`, srcFile);
    }
  };

  const addFileAsset = (
    srcRel: string | undefined,
    fieldName: string,
    destName: string,
  ) => {
    if (!srcRel) {
      return;
    }
    const srcFile = resolveSafePackAssetPath(packRoot, srcRel, fieldName);
    if (!existsSync(srcFile)) {
      return;
    }
    fileMap.set(`.hooman/${destName}`, srcFile);
  };

  addDirAsset(manifest.skillsDir, "skillsDir", "skills");
  addDirAsset(manifest.agentsDir, "agentsDir", "agents");
  addDirAsset(manifest.workflowsDir, "workflowsDir", "workflows");
  addDirAsset(manifest.profilesDir, "profilesDir", "profiles");
  addFileAsset(manifest.policyFile, "policyFile", "policy.json");
  addFileAsset(manifest.hooksFile, "hooksFile", "hooks.json");
  addFileAsset(
    manifest.workspaceTemplate,
    "workspaceTemplate",
    "workspace.json",
  );
  addFileAsset(manifest.mcpTemplate, "mcpTemplate", "mcp.template.json");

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
  const filePath = remoteSyncCachePath(cwd);
  if (!existsSync(filePath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, RemoteSyncCacheEntry>;
  } catch {
    return {};
  }
}

function writeRemoteSyncCache(
  cwd: string,
  cache: Record<string, RemoteSyncCacheEntry>,
): void {
  const filePath = remoteSyncCachePath(cwd);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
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
        reason: "Unable to reach remote Git repository within timeout.",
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
 * automatically re-installs stale packs via `installPack`.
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
      const installed = installPack(sourceArg, resolvedCwd, {
        overwrite: options.overwrite,
        merge: options.merge,
      });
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
