import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import matter from "gray-matter";
import { getCwd } from "../utils/cwd-context.js";
import { APP_FOLDER, basePath } from "../utils/paths.js";
import {
  resolveWorkflowScheduleCron,
  WorkflowDefinitionSchema,
  type WorkflowDefinition,
} from "./schema.js";

export type WorkflowScope = "project" | "user";

export type LoadedWorkflow = {
  id: string;
  filePath: string;
  scope: WorkflowScope;
  scheduleCron?: string;
  definition: WorkflowDefinition;
};

export type LoadWorkflowsOptions = {
  /** Workspace root directory (defaults to `getCwd()`). */
  cwd?: string;
  /** Explicit single directory override (skips default project + user discovery). */
  dir?: string;
  /** Override user workflows directory (defaults to `~/.hooman/workflows`). */
  userDir?: string;
  /** Include user-level `~/.hooman/workflows` (default `true`). */
  includeUser?: boolean;
};

export const localWorkflowsPath = (cwd: string = getCwd()): string =>
  join(cwd, APP_FOLDER, "workflows");

export const userWorkflowsPath = (): string => join(basePath(), "workflows");

const WORKFLOW_FILE_PATTERN = /\.(?:ya?ml|json)$/i;

function parseRawYaml(raw: string): unknown {
  const trimmed = raw.trimStart();
  let wrapped: string;
  if (trimmed.startsWith("---")) {
    const afterOpening = trimmed.slice(3);
    wrapped = /\r?\n---(?:\r?\n|$)/.test(afterOpening)
      ? trimmed
      : `${trimmed}\n---\n`;
  } else {
    wrapped = `---\n${raw}\n---\n`;
  }
  return matter(wrapped).data;
}

/**
 * Parses and validates a YAML or JSON workflow string against `WorkflowDefinitionSchema`.
 * Throws a descriptive Error when syntax or schema validation fails.
 */
export function parseWorkflowContent(
  raw: string,
  format: "yaml" | "json" = "yaml",
): WorkflowDefinition {
  const data: unknown =
    format === "json" ? (JSON.parse(raw) as unknown) : parseRawYaml(raw);
  return WorkflowDefinitionSchema.parse(data);
}

/**
 * Safely parses a workflow `.yaml`, `.yml`, or `.json` file, returning `null`
 * if the file is unreadable or fails schema validation.
 */
export function parseWorkflowFile(filePath: string): WorkflowDefinition | null {
  try {
    const raw = readFileSync(filePath, "utf8");
    const format = filePath.toLowerCase().endsWith(".json") ? "json" : "yaml";
    const data: unknown =
      format === "json" ? (JSON.parse(raw) as unknown) : parseRawYaml(raw);
    const parsed = WorkflowDefinitionSchema.safeParse(data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Loads and validates a single workflow file, throwing if missing or invalid.
 */
export function loadWorkflowFile(
  filePath: string,
  scope: WorkflowScope = "project",
): LoadedWorkflow {
  const resolved = resolve(filePath);
  const raw = readFileSync(resolved, "utf8");
  const format = resolved.toLowerCase().endsWith(".json") ? "json" : "yaml";
  const definition = parseWorkflowContent(raw, format);
  const id = basename(resolved).replace(WORKFLOW_FILE_PATTERN, "");
  const scheduleCron = resolveWorkflowScheduleCron(definition);
  return {
    id,
    filePath: resolved,
    scope,
    ...(scheduleCron ? { scheduleCron } : {}),
    definition,
  };
}

function loadWorkflowsFromSingleDir(
  dir: string,
  scope: WorkflowScope,
): LoadedWorkflow[] {
  if (!dir || !existsSync(dir)) {
    return [];
  }
  let entries: string[];
  try {
    entries = readdirSync(dir)
      .filter((file) => WORKFLOW_FILE_PATTERN.test(file))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }

  const out: LoadedWorkflow[] = [];
  for (const file of entries) {
    const filePath = resolve(dir, file);
    try {
      if (!statSync(filePath).isFile()) {
        continue;
      }
    } catch {
      continue;
    }
    const definition = parseWorkflowFile(filePath);
    if (!definition) {
      continue;
    }
    const id = basename(file).replace(WORKFLOW_FILE_PATTERN, "");
    const scheduleCron = resolveWorkflowScheduleCron(definition);
    out.push({
      id,
      filePath,
      scope,
      ...(scheduleCron ? { scheduleCron } : {}),
      definition,
    });
  }
  return out;
}

/**
 * Discovers declarative workflows from `.hooman/workflows/*.{yaml,yml,json}`
 * and `~/.hooman/workflows/*.{yaml,yml,json}` (with project-local workflows
 * taking precedence over user-level workflows sharing an `id` or `name`).
 */
export function loadWorkflows(
  dirOrOptions?: string | LoadWorkflowsOptions,
): LoadedWorkflow[] {
  if (typeof dirOrOptions === "string") {
    return loadWorkflowsFromSingleDir(dirOrOptions, "project");
  }
  if (dirOrOptions?.dir) {
    return loadWorkflowsFromSingleDir(dirOrOptions.dir, "project");
  }

  const cwd = dirOrOptions?.cwd ?? getCwd();
  const projectDir = localWorkflowsPath(cwd);
  const includeUser = dirOrOptions?.includeUser !== false;
  const userDir = dirOrOptions?.userDir ?? userWorkflowsPath();

  const mergedById = new Map<string, LoadedWorkflow>();
  const nameToId = new Map<string, string>();

  const upsert = (item: LoadedWorkflow) => {
    const idKey = item.id.toLowerCase();
    const nameKey = item.definition.name.toLowerCase();
    const prevIdForName = nameToId.get(nameKey);
    if (prevIdForName && prevIdForName !== idKey) {
      mergedById.delete(prevIdForName);
    }
    mergedById.set(idKey, item);
    nameToId.set(nameKey, idKey);
  };

  if (includeUser && resolve(userDir) !== resolve(projectDir)) {
    for (const wf of loadWorkflowsFromSingleDir(userDir, "user")) {
      upsert(wf);
    }
  }
  for (const wf of loadWorkflowsFromSingleDir(projectDir, "project")) {
    upsert(wf);
  }

  return [...mergedById.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Finds a workflow by file stem `id`, `definition.name`, or direct file path.
 */
export function findWorkflow(
  nameOrIdOrPath: string,
  dirOrOptions?: string | LoadWorkflowsOptions,
): LoadedWorkflow | null {
  const trimmed = nameOrIdOrPath.trim();
  if (!trimmed) {
    return null;
  }

  if (WORKFLOW_FILE_PATTERN.test(trimmed)) {
    const baseDir =
      typeof dirOrOptions === "string"
        ? dirOrOptions
        : (dirOrOptions?.dir ?? dirOrOptions?.cwd ?? getCwd());
    const candidatePath = resolve(baseDir, trimmed);
    if (existsSync(candidatePath)) {
      const def = parseWorkflowFile(candidatePath);
      if (def) {
        const id = basename(candidatePath).replace(WORKFLOW_FILE_PATTERN, "");
        const scheduleCron = resolveWorkflowScheduleCron(def);
        return {
          id,
          filePath: candidatePath,
          scope: "project",
          ...(scheduleCron ? { scheduleCron } : {}),
          definition: def,
        };
      }
    }
  }

  const target = trimmed.toLowerCase();
  return (
    loadWorkflows(dirOrOptions).find(
      (item) =>
        item.id.toLowerCase() === target ||
        item.definition.name.toLowerCase() === target,
    ) ?? null
  );
}
