import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { JSONValue, LocalAgent } from "@strands-agents/sdk";
import {
  AgentSkills,
  type Skill,
  type SkillSource,
} from "@strands-agents/sdk/vended-plugins/skills";
import { getCwd } from "../utils/cwd-context.js";
import { localSkillsPath, skillsPath } from "../utils/paths.js";

export const AGENT_SKILLS_STATE_KEY = "hooman.agentSkills";

export const DEFAULT_PROJECT_SKILL_PATHS = [
  ".cursor/skills",
  ".claude/skills",
  ".agents/skills",
  ".hooman/skills",
] as const;

const agentSkillsPlugins = new WeakMap<LocalAgent, AgentSkills>();

export function builtInSkillsPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "./built-in");
}

export type SkillSourceOptions = {
  cwd?: string;
  projectSkillPaths?: readonly string[];
};

export function createAgentSkillSources(
  options: SkillSourceOptions = {},
): SkillSource[] {
  const cwd = options.cwd ?? getCwd();
  const seen = new Set<string>();
  const sources: SkillSource[] = [];

  const pushIfExists = (candidate: string) => {
    const resolved = resolve(candidate);
    if (seen.has(resolved) || !existsSync(resolved)) {
      return;
    }
    seen.add(resolved);
    sources.push(resolved);
  };

  pushIfExists(builtInSkillsPath());
  pushIfExists(skillsPath());

  const projectDirs = options.projectSkillPaths ?? DEFAULT_PROJECT_SKILL_PATHS;
  for (const relOrAbs of projectDirs) {
    const trimmed = relOrAbs.trim();
    if (!trimmed) {
      continue;
    }
    const target = isAbsolute(trimmed) ? trimmed : join(cwd, trimmed);
    pushIfExists(target);
  }

  // Always ensure `.hooman/skills` has highest precedence if present unless already pushed last.
  const hoomanLocal = resolve(localSkillsPath(cwd));
  if (existsSync(hoomanLocal)) {
    const existingIdx = sources.indexOf(hoomanLocal);
    if (existingIdx !== -1 && existingIdx !== sources.length - 1) {
      sources.splice(existingIdx, 1);
      sources.push(hoomanLocal);
    } else if (existingIdx === -1) {
      sources.push(hoomanLocal);
      seen.add(hoomanLocal);
    }
  }

  return sources;
}

/**
 * Resolved on-disk skill directories currently active for the workspace/user,
 * used by filesystem read guards so companion files inside `~/.hooman/skills`
 * or gitignored `.cursor/skills` / `.hooman/skills` remain readable.
 */
export function skillReadRootDirs(options: SkillSourceOptions = {}): string[] {
  return createAgentSkillSources(options).filter(
    (source): source is string => typeof source === "string",
  );
}

export function createAgentSkillsPlugin(
  options: SkillSourceOptions = {},
): AgentSkills {
  return new AgentSkills({
    skills: createAgentSkillSources(options),
    stateKey: AGENT_SKILLS_STATE_KEY,
  });
}

/** Remembers which {@link AgentSkills} plugin an agent was built with. */
export function registerAgentSkillsPlugin(
  agent: LocalAgent,
  plugin: AgentSkills,
): void {
  agentSkillsPlugins.set(agent, plugin);
}

/**
 * Skills loaded for `agent` (bundled, `~/.hooman/skills`, and multi-directory
 * project skills such as `.cursor/skills`, `.claude/skills`, `.agents/skills`,
 * `.hooman/skills`; later sources override earlier ones by name).
 */
export async function getAgentSkills(
  agent: LocalAgent,
): Promise<readonly Skill[]> {
  return (await agentSkillsPlugins.get(agent)?.getAvailableSkills(agent)) ?? [];
}

export function clearAgentSkillsPromptInjectionState(agent: LocalAgent): void {
  const value = agent.appState.get(AGENT_SKILLS_STATE_KEY);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return;
  }

  const next = { ...value } as Record<string, JSONValue>;
  if (!Object.prototype.hasOwnProperty.call(next, "lastInjectedXml")) {
    return;
  }

  delete next.lastInjectedXml;
  agent.appState.set(AGENT_SKILLS_STATE_KEY, next);
}
