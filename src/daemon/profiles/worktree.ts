import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { stderr } from "node:process";
import { promisify } from "node:util";
import { APP_FOLDER } from "../../core/utils/paths.js";
import { PROFILE_ID_PATTERN } from "./schema.js";

const execFileAsync = promisify(execFile);

const inFlightWorktrees = new Map<string, Promise<string>>();

export type EnsureProfileWorktreeOptions = {
  /** Optional base git ref when creating a fresh worktree (defaults to `HEAD`). */
  baseRef?: string;
  /** Optional diagnostic logger; defaults to stderr so stdout/Ink is never polluted. */
  onError?: (message: string) => void;
};

async function runGit(
  cwd: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", [...args], {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
}

function assertSafeProfileId(profileId: string): string {
  const clean = profileId.trim();
  if (
    !clean ||
    !PROFILE_ID_PATTERN.test(clean) ||
    clean === "." ||
    clean === ".."
  ) {
    throw new Error(
      `Invalid profileId "${profileId}" for worktree isolation: only [a-zA-Z0-9._-] is permitted.`,
    );
  }
  return clean;
}

export function profileWorktreePath(
  repoCwd: string,
  profileId: string,
): string {
  const cleanId = assertSafeProfileId(profileId);
  const root = resolve(repoCwd, APP_FOLDER, "worktrees");
  const target = resolve(root, cleanId);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || rel.includes(`..${sep}`)) {
    throw new Error(
      `Resolved worktree path escaped root for profile "${profileId}".`,
    );
  }
  return target;
}

async function isValidGitWorktree(dir: string): Promise<boolean> {
  if (!existsSync(dir) || !existsSync(join(dir, ".git"))) {
    return false;
  }
  try {
    const out = await runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
    return out.stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function createOrReuseWorktree(
  repoCwd: string,
  cleanId: string,
  worktreePath: string,
  options?: EnsureProfileWorktreeOptions,
): Promise<string> {
  const resolvedRepo = resolve(repoCwd);

  if (await isValidGitWorktree(worktreePath)) {
    return worktreePath;
  }

  try {
    const insideRepo = await runGit(resolvedRepo, [
      "rev-parse",
      "--is-inside-work-tree",
    ]);
    if (insideRepo.stdout.trim() !== "true") {
      throw new Error(`"${resolvedRepo}" is not inside a git working tree.`);
    }

    if (existsSync(worktreePath)) {
      rmSync(worktreePath, { recursive: true, force: true });
    }
    await runGit(resolvedRepo, ["worktree", "prune"]).catch(() => undefined);

    mkdirSync(dirname(worktreePath), { recursive: true });

    const branchName = `hooman/profile-${cleanId}`;
    const baseRef = options?.baseRef?.trim() || "HEAD";

    let branchExists = false;
    try {
      await runGit(resolvedRepo, [
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${branchName}`,
      ]);
      branchExists = true;
    } catch {
      branchExists = false;
    }

    if (branchExists) {
      try {
        await runGit(resolvedRepo, [
          "worktree",
          "add",
          worktreePath,
          branchName,
        ]);
      } catch {
        // Branch may already be checked out in another worktree; detach cleanly at baseRef.
        await runGit(resolvedRepo, [
          "worktree",
          "add",
          "--detach",
          worktreePath,
          baseRef,
        ]);
      }
    } else {
      await runGit(resolvedRepo, [
        "worktree",
        "add",
        "-b",
        branchName,
        worktreePath,
        baseRef,
      ]);
    }

    return worktreePath;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const refusal = `Refusing to run worktree-isolated profile "${cleanId}" in main working tree; git worktree setup failed at "${worktreePath}": ${detail}`;
    if (options?.onError) {
      options.onError(refusal);
    } else {
      stderr.write(`[daemon:worktree] ${refusal}\n`);
    }
    throw new Error(refusal, { cause: error });
  }
}

/**
 * Creates or reuses an isolated git worktree at `<repoCwd>/.hooman/worktrees/<profileId>`.
 *
 * Fail-closed guarantee: if git worktree creation fails, logs a diagnostic and throws
 * an explicit refusal error so a `worktree`-isolated profile never silently mutates
 * the primary working tree.
 */
export async function ensureProfileWorktree(
  repoCwd: string,
  profileId: string,
  options?: EnsureProfileWorktreeOptions,
): Promise<string> {
  const cleanId = assertSafeProfileId(profileId);
  const worktreePath = profileWorktreePath(repoCwd, cleanId);
  const existing = inFlightWorktrees.get(worktreePath);
  if (existing) {
    return existing;
  }

  const task = createOrReuseWorktree(
    repoCwd,
    cleanId,
    worktreePath,
    options,
  ).finally(() => {
    inFlightWorktrees.delete(worktreePath);
  });
  inFlightWorktrees.set(worktreePath, task);
  return task;
}
