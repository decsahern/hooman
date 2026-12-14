import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  HOOK_EVENT_NAMES,
  HooksFileSchema,
  type HookEntry,
  type HooksFile,
} from "../hooks/schema.js";
import { mergePolicies } from "../policy/loader.js";
import {
  PolicyFileSchema,
  type PolicyFile,
  type PolicyRule,
} from "../policy/schema.js";
import { scanToolInputForSecrets } from "../policy/secret-scan.js";
import { isResolvedPathInsideDir } from "../utils/normalize-user-path.js";
import { localPacksLockPath } from "../utils/paths.js";
import {
  PackManifestSchema,
  type PackLockEntry,
  type PackManifest,
  type PacksLockFile,
} from "./schema.js";

export type InstallPackOptions = {
  /** Overwrite pre-existing `.hooman/policy.json` or `.hooman/hooks.json` files. */
  overwrite?: boolean;
  /** Additively merge pack policy/hooks rules into existing `.hooman/policy.json` or `.hooman/hooks.json`. */
  merge?: boolean;
};

function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function isStrictSubpath(candidate: string, parentDir: string): boolean {
  const resolvedCandidate = resolve(candidate);
  const resolvedParent = resolve(parentDir);
  if (resolvedCandidate === resolvedParent) {
    return false;
  }
  return isResolvedPathInsideDir(resolvedCandidate, resolvedParent);
}

/**
 * Resolves a manifest-declared relative asset path inside `packRoot`, rejecting
 * absolute paths, `..` traversal outside `packRoot`, root-self references (`.`),
 * and symbolic links escaping `packRoot`.
 */
export function resolveSafePackAssetPath(
  packRoot: string,
  assetRel: string,
  fieldName: string,
): string {
  const trimmed = assetRel.trim();
  if (
    !trimmed ||
    isAbsolute(trimmed) ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith("\\\\")
  ) {
    throw new Error(
      `Invalid pack manifest "${fieldName}" path "${assetRel}": must be a relative path inside the pack root.`,
    );
  }
  const resolvedRoot = resolve(packRoot);
  const candidate = resolve(resolvedRoot, trimmed);
  if (!isStrictSubpath(candidate, resolvedRoot)) {
    throw new Error(
      `Invalid pack manifest "${fieldName}" path "${assetRel}": path traversal outside pack root is forbidden.`,
    );
  }
  if (existsSync(candidate)) {
    const lst = lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      throw new Error(
        `Invalid pack manifest "${fieldName}" path "${assetRel}": symbolic links are not permitted in packs.`,
      );
    }
    const realRoot = realpathSync(resolvedRoot);
    const realCandidate = realpathSync(candidate);
    if (!isStrictSubpath(realCandidate, realRoot)) {
      throw new Error(
        `Invalid pack manifest "${fieldName}" path "${assetRel}": resolved target escapes pack root.`,
      );
    }
  }
  return candidate;
}

export function collectSafePackDirFiles(
  srcDir: string,
  packRoot: string,
): string[] {
  const realRoot = realpathSync(resolve(packRoot));
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const lst = lstatSync(full);
      if (lst.isSymbolicLink()) {
        throw new Error(
          `Pack directory contains symbolic link "${relative(packRoot, full)}"; symbolic links are forbidden.`,
        );
      }
      const realFull = realpathSync(full);
      if (!isStrictSubpath(realFull, realRoot)) {
        throw new Error(
          `Pack file "${relative(packRoot, full)}" escapes pack root.`,
        );
      }
      if (lst.isDirectory()) {
        walk(full);
      } else if (lst.isFile()) {
        out.push(full);
      }
    }
  };
  if (existsSync(srcDir)) {
    walk(srcDir);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function computeFilesDigest(
  files: readonly string[],
  baseDir: string,
): string {
  const hash = createHash("sha256");
  for (const f of files) {
    hash.update(relative(baseDir, f).replaceAll("\\", "/"));
    hash.update("\0");
    hash.update(readFileSync(f));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Computes the destination-relative SHA-256 digest of a pack's unmerged source
 * files directly from `packRoot`, independent of any target workspace merges.
 */
export function computePackSourceDigest(packRoot: string): {
  manifest: PackManifest;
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
    if (lstatSync(srcFile).isDirectory()) {
      throw new Error(
        `Invalid pack manifest "${fieldName}" path "${srcRel}": expected a file, found a directory.`,
      );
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
      manifest,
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
  return { manifest, digest: hash.digest("hex") };
}

function assertSafeTargetPath(targetRoot: string, destPath: string): void {
  const resolvedRoot = resolve(targetRoot);
  const resolvedDest = resolve(destPath);
  const rel = relative(resolvedRoot, resolvedDest);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(
      `Destination path "${destPath}" escapes target root "${targetRoot}".`,
    );
  }
  const realRoot = existsSync(resolvedRoot)
    ? realpathSync(resolvedRoot)
    : resolvedRoot;
  let cursor = resolvedRoot;
  for (const segment of rel.split(/[\\/]+/).filter(Boolean)) {
    cursor = join(cursor, segment);
    if (!existsSync(cursor)) {
      break;
    }
    if (lstatSync(cursor).isSymbolicLink()) {
      throw new Error(
        `Refusing to write through symbolic link "${cursor}" inside target workspace.`,
      );
    }
    if (existsSync(resolvedRoot)) {
      const realCursor = realpathSync(cursor);
      if (!isStrictSubpath(realCursor, realRoot)) {
        throw new Error(
          `Destination path "${cursor}" resolves outside "${targetRoot}".`,
        );
      }
    }
  }
}

function validateMcpTemplateHasNoHardcodedSecrets(raw: string): void {
  // Require placeholders (${ENV_VAR}) rather than literal credentials in pack templates.
  if (
    scanToolInputForSecrets("pack_mcp_template", raw) !== null ||
    /\b(?:AKIA[0-9A-Z]{16}|sk-ant-[A-Za-z0-9_-]{20,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}|[sr]k_live_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/.test(
      raw,
    )
  ) {
    throw new Error(
      "Pack mcpTemplate contains what looks like a hardcoded credential. Use ${ENV_VAR} placeholders instead.",
    );
  }
}

function dedupePolicyRules(rules: readonly PolicyRule[]): PolicyRule[] {
  const seen = new Set<string>();
  const out: PolicyRule[] = [];
  for (const rule of rules) {
    const key = JSON.stringify([
      rule.tool,
      rule.pattern ?? "*",
      rule.reason ?? "",
    ]);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(rule);
    }
  }
  return out;
}

function mergePolicyJsonStrings(
  existingRaw: string,
  incomingRaw: string,
): string {
  const existingParsed = PolicyFileSchema.parse(JSON.parse(existingRaw));
  const incomingParsed = PolicyFileSchema.parse(JSON.parse(incomingRaw));
  const effective = mergePolicies([existingParsed, incomingParsed]);
  const mergedFile: PolicyFile = {
    ...(effective.deny.length > 0
      ? { deny: dedupePolicyRules(effective.deny) }
      : {}),
    ...(effective.requireApproval.length > 0
      ? { requireApproval: dedupePolicyRules(effective.requireApproval) }
      : {}),
    ...(existingParsed.secretScan !== undefined ||
    incomingParsed.secretScan !== undefined
      ? {
          secretScan: {
            enabled: effective.secretScan.enabled,
            blockOnMatch: effective.secretScan.blockOnMatch,
            ...(effective.secretScan.customPatterns.length > 0
              ? { customPatterns: effective.secretScan.customPatterns }
              : {}),
          },
        }
      : {}),
  };
  return `${JSON.stringify(mergedFile, null, 2)}\n`;
}

function mergeHooksJsonStrings(
  existingRaw: string,
  incomingRaw: string,
): string {
  const existingParsed = HooksFileSchema.parse(JSON.parse(existingRaw));
  const incomingParsed = HooksFileSchema.parse(JSON.parse(incomingRaw));
  const merged: HooksFile = {};
  for (const eventName of HOOK_EVENT_NAMES) {
    const combined: HookEntry[] = [
      ...(existingParsed[eventName] ?? []),
      ...(incomingParsed[eventName] ?? []),
    ];
    if (combined.length === 0) {
      continue;
    }
    const seen = new Set<string>();
    const deduped: HookEntry[] = [];
    for (const entry of combined) {
      const key = JSON.stringify([
        entry.id ?? "",
        entry.matcher ?? "*",
        entry.command,
        entry.failClosed ?? false,
      ]);
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(entry);
      }
    }
    merged[eventName] = deduped;
  }
  return `${JSON.stringify(merged, null, 2)}\n`;
}

export function readPacksLock(targetDir: string): PacksLockFile {
  const lockPath = localPacksLockPath(targetDir);
  if (!existsSync(lockPath)) {
    return { version: 1, packs: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as PacksLockFile;
    if (parsed && parsed.version === 1 && parsed.packs) {
      return parsed;
    }
  } catch {
    // ignore corrupt lockfile
  }
  return { version: 1, packs: {} };
}

function writePacksLock(targetDir: string, lock: PacksLockFile): void {
  const lockPath = localPacksLockPath(targetDir);
  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
}

function isRemoteGitSource(source: string): boolean {
  return /^(?:https?:\/\/|git@|ssh:\/\/)/.test(source.trim());
}

function verifySingleLockEntry(
  entry: PackLockEntry,
  resolvedTarget: string,
): PackVerifyResult {
  const hoomanDir = join(resolvedTarget, ".hooman");
  for (const rel of entry.installedFiles) {
    if (isAbsolute(rel)) {
      return {
        name: entry.name,
        ok: false,
        reason: `Invalid absolute path "${rel}" in lockfile`,
      };
    }
    const abs = resolve(resolvedTarget, rel);
    if (!isStrictSubpath(abs, hoomanDir)) {
      return {
        name: entry.name,
        ok: false,
        reason: `Invalid path "${rel}" outside .hooman/ in lockfile`,
      };
    }
    try {
      assertSafeTargetPath(hoomanDir, abs);
    } catch (err) {
      return {
        name: entry.name,
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }
  const abs = entry.installedFiles.map((rel) => resolve(resolvedTarget, rel));
  const missing = abs.filter((f) => !existsSync(f));
  if (missing.length > 0) {
    return {
      name: entry.name,
      ok: false,
      reason: `Missing ${missing.length} file(s)`,
    };
  }
  if (entry.installedFiles.length > 0) {
    const actual = computeFilesDigest(abs, resolvedTarget);
    if (actual !== entry.digest) {
      return {
        name: entry.name,
        ok: false,
        reason: "Checksum mismatch (modified locally)",
      };
    }
  }
  return { name: entry.name, ok: true };
}

/**
 * Installs an auditable, versioned Organization/Starter Pack (`hooman-pack.json`)
 * from a local directory or git URL into `<targetDir>/.hooman/` and records its
 * scoped SHA-256 digest in `.hooman/packs.lock.json`.
 */
export function installPack(
  source: string,
  targetDir: string,
  options: InstallPackOptions = {},
): PackLockEntry {
  const resolvedTarget = resolve(targetDir);
  let packRoot = source;
  let tempClone: string | null = null;

  if (isRemoteGitSource(source)) {
    tempClone = mkdtempSync(join(tmpdir(), "hooman-pack-"));
    execFileSync(
      "git",
      [
        "clone",
        "--depth",
        "1",
        "--config",
        "protocol.file.allow=never",
        "--",
        source.trim(),
        tempClone,
      ],
      {
        stdio: "pipe",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
    packRoot = tempClone;
  } else {
    packRoot = resolve(source);
  }

  try {
    const manifestPath = join(packRoot, "hooman-pack.json");
    if (!existsSync(manifestPath)) {
      throw new Error(`Missing hooman-pack.json in "${source}".`);
    }
    const { manifest, digest: sourceDigest } =
      computePackSourceDigest(packRoot);

    const hoomanDir = join(resolvedTarget, ".hooman");
    if (existsSync(hoomanDir) && lstatSync(hoomanDir).isSymbolicLink()) {
      throw new Error(
        `Refusing to install pack into symbolic link "${hoomanDir}".`,
      );
    }
    const lock = readPacksLock(resolvedTarget);
    const priorEntry = lock.packs[manifest.name];
    const priorEntryClean =
      priorEntry !== undefined &&
      verifySingleLockEntry(priorEntry, resolvedTarget).ok;

    // 1. Pre-validate all manifest paths and file payloads BEFORE mutating targetDir.
    type PlannedDirCopy = {
      srcFile: string;
      destFile: string;
      relTarget: string;
    };
    type PlannedFileWrite = {
      destFile: string;
      relTarget: string;
      content: string;
      wasMerged: boolean;
    };

    const plannedDirCopies: PlannedDirCopy[] = [];
    const plannedFileWrites: PlannedFileWrite[] = [];

    const planDirAsset = (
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
      const destDir = join(hoomanDir, destSubdir);
      for (const srcFile of collectSafePackDirFiles(srcDir, packRoot)) {
        const relInSubdir = relative(srcDir, srcFile).replaceAll("\\", "/");
        const destFile = resolve(destDir, relInSubdir);
        if (!isStrictSubpath(destFile, destDir)) {
          throw new Error(
            `Invalid pack file destination "${relInSubdir}" outside .hooman/${destSubdir}.`,
          );
        }
        assertSafeTargetPath(hoomanDir, destFile);
        plannedDirCopies.push({
          srcFile,
          destFile,
          relTarget: relative(resolvedTarget, destFile).replaceAll("\\", "/"),
        });
      }
    };

    const planFileAsset = (
      srcRel: string | undefined,
      fieldName: string,
      destName: string,
      opts?: {
        protectExisting?: "policy" | "hooks";
        validate?: (raw: string) => void;
      },
    ) => {
      if (!srcRel) {
        return;
      }
      const srcFile = resolveSafePackAssetPath(packRoot, srcRel, fieldName);
      if (!existsSync(srcFile)) {
        return;
      }
      if (lstatSync(srcFile).isDirectory()) {
        throw new Error(
          `Invalid pack manifest "${fieldName}" path "${srcRel}": expected a file, found a directory.`,
        );
      }
      const raw = readFileSync(srcFile, "utf8");
      opts?.validate?.(raw);

      const destFile = join(hoomanDir, destName);
      assertSafeTargetPath(hoomanDir, destFile);
      const relTarget = relative(resolvedTarget, destFile).replaceAll(
        "\\",
        "/",
      );
      let finalContent = raw;
      let wasMerged = false;

      if (opts?.protectExisting && existsSync(destFile)) {
        const wasMergedPreviously = Boolean(
          priorEntry?.mergedFiles?.includes(relTarget),
        );
        const ownedAndUnmodified =
          priorEntryClean &&
          !wasMergedPreviously &&
          Boolean(priorEntry?.installedFiles.includes(relTarget));
        if (!ownedAndUnmodified) {
          if (options.merge === true) {
            const existingRaw = readFileSync(destFile, "utf8");
            finalContent =
              opts.protectExisting === "policy"
                ? mergePolicyJsonStrings(existingRaw, raw)
                : mergeHooksJsonStrings(existingRaw, raw);
            wasMerged = true;
          } else if (options.overwrite !== true) {
            throw new Error(
              `Refusing to clobber existing .hooman/${destName}; pass { merge: true } (--merge) or { overwrite: true } (--overwrite).`,
            );
          }
        }
      }

      plannedFileWrites.push({
        destFile,
        relTarget,
        content: finalContent,
        wasMerged,
      });
    };

    planDirAsset(manifest.skillsDir, "skillsDir", "skills");
    planDirAsset(manifest.agentsDir, "agentsDir", "agents");
    planDirAsset(manifest.workflowsDir, "workflowsDir", "workflows");
    planDirAsset(manifest.profilesDir, "profilesDir", "profiles");
    planFileAsset(manifest.mcpTemplate, "mcpTemplate", "mcp.template.json", {
      validate: validateMcpTemplateHasNoHardcodedSecrets,
    });
    planFileAsset(manifest.policyFile, "policyFile", "policy.json", {
      protectExisting: "policy",
      validate: (raw) => {
        PolicyFileSchema.parse(JSON.parse(raw));
      },
    });
    planFileAsset(manifest.hooksFile, "hooksFile", "hooks.json", {
      protectExisting: "hooks",
      validate: (raw) => {
        HooksFileSchema.parse(JSON.parse(raw));
      },
    });
    planFileAsset(
      manifest.workspaceTemplate,
      "workspaceTemplate",
      "workspace.json",
    );

    // 2. Apply validated file operations and track ONLY this pack's own installed files.
    mkdirSync(hoomanDir, { recursive: true });
    const installedFiles: string[] = [];

    const mergedFiles: string[] = [];

    for (const op of plannedDirCopies) {
      mkdirSync(dirname(op.destFile), { recursive: true });
      copyFileSync(op.srcFile, op.destFile);
      installedFiles.push(op.relTarget);
    }

    for (const op of plannedFileWrites) {
      mkdirSync(dirname(op.destFile), { recursive: true });
      writeFileSync(op.destFile, op.content, "utf8");
      installedFiles.push(op.relTarget);
      if (op.wasMerged) {
        mergedFiles.push(op.relTarget);
      }
    }

    const uniqueInstalled = [...new Set(installedFiles)].sort((a, b) =>
      a.localeCompare(b),
    );
    const uniqueMerged = [...new Set(mergedFiles)].sort((a, b) =>
      a.localeCompare(b),
    );
    const absoluteFiles = uniqueInstalled.map((rel) =>
      join(resolvedTarget, rel),
    );
    const digest =
      absoluteFiles.length > 0
        ? computeFilesDigest(absoluteFiles, resolvedTarget)
        : sha256Buffer(readFileSync(manifestPath));

    const entry: PackLockEntry = {
      name: manifest.name,
      version: manifest.version,
      source,
      digest,
      sourceDigest,
      installedFiles: uniqueInstalled,
      ...(uniqueMerged.length > 0 ? { mergedFiles: uniqueMerged } : {}),
      installedAt: new Date().toISOString(),
    };

    lock.packs[manifest.name] = entry;
    writePacksLock(resolvedTarget, lock);
    return entry;
  } finally {
    if (tempClone && existsSync(tempClone)) {
      rmSync(tempClone, { recursive: true, force: true });
    }
  }
}

export function listInstalledPacks(targetDir: string): PackLockEntry[] {
  const lock = readPacksLock(resolve(targetDir));
  return Object.values(lock.packs);
}

export type PackVerifyResult = {
  name: string;
  ok: boolean;
  reason?: string;
};

export function verifyInstalledPacks(targetDir: string): PackVerifyResult[] {
  const resolved = resolve(targetDir);
  const lock = readPacksLock(resolved);
  return Object.values(lock.packs).map((entry) =>
    verifySingleLockEntry(entry, resolved),
  );
}
