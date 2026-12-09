import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LlmProvider } from "../core/models/types.js";
import { initOrgWorkspace } from "../core/org-init/bootstrap.js";
import { loadPeopleDirectory } from "../core/org/directory.js";
import {
  DEFAULT_PREFETCH_MODEL_BY_PROVIDER,
  providerRequiresCredentials,
  type PrefetchProviderId,
} from "../core/utils/models-prefetch.js";
import { ONBOARDING_PROVIDER_LABELS } from "../core/utils/onboarding-config.js";
import {
  configJsonPath,
  localOrgPath,
  localPolicyJsonPath,
  localProfilesPath,
} from "../core/utils/paths.js";

export type CockpitSetupStatusOptions = {
  cwd?: string;
  configPath?: string;
};

export type CockpitSetupStatus = {
  configured: boolean;
  hasWorkspace: boolean;
  hasModel: boolean;
  provider?: string;
  modelId?: string;
  orgName?: string;
  dailyBudgetUsd?: number;
  isManagedGateway?: boolean;
  baseUrl?: string;
  routing?: {
    fast?: string;
    balanced?: string;
    deep?: string;
  };
};

export type SaveCockpitSetupInput = {
  cwd?: string;
  configPath?: string;
  companyName: string;
  provider: string;
  apiKey?: string;
  modelId?: string;
  fastModelId?: string;
  deepModelId?: string;
  baseUrl?: string;
  dailyBudgetUsd?: number;
};

export type SaveCockpitSetupResult = {
  ok: true;
  status: CockpitSetupStatus;
  createdFiles: string[];
};

const VALID_PROVIDERS = new Set<string>(Object.values(LlmProvider));

const PROVIDERS_SUPPORTING_API_KEY = new Set<string>([
  LlmProvider.Anthropic,
  LlmProvider.Azure,
  LlmProvider.Bedrock,
  LlmProvider.Google,
  LlmProvider.Groq,
  LlmProvider.Minimax,
  LlmProvider.Moonshot,
  LlmProvider.OpenAI,
  LlmProvider.OpenRouter,
  LlmProvider.Xai,
]);

const PROVIDERS_SUPPORTING_BASE_URL = new Set<string>([
  LlmProvider.Anthropic,
  LlmProvider.Azure,
  LlmProvider.Groq,
  LlmProvider.Minimax,
  LlmProvider.Moonshot,
  LlmProvider.Ollama,
  LlmProvider.OpenAI,
  LlmProvider.OpenRouter,
  LlmProvider.Xai,
]);

const PROVIDER_ENV_KEYS: Partial<
  Record<PrefetchProviderId, readonly string[]>
> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  azure: ["AZURE_API_KEY", "AZURE_OPENAI_API_KEY"],
  google: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  minimax: ["MINIMAX_API_KEY"],
  moonshot: ["MOONSHOT_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  xai: ["XAI_API_KEY"],
};

type RawProviderEntry = {
  name?: unknown;
  provider?: unknown;
  options?: unknown;
};

type RawLlmEntry = {
  name?: unknown;
  provider?: unknown;
  options?: unknown;
  metadata?: unknown;
  default?: unknown;
};

type RawConfig = Record<string, unknown> & {
  name?: unknown;
  providers?: unknown;
  llms?: unknown;
  routing?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function detectOrgMetadata(cwd: string): {
  orgName?: string;
  dailyBudgetUsd?: number;
} {
  let orgName: string | undefined;
  let dailyBudgetUsd: number | undefined;

  const opsLeadPath = join(localProfilesPath(cwd), "ops-lead.json");
  const opsLead = readJsonFile(opsLeadPath);
  if (opsLead) {
    if (typeof opsLead.name === "string" && opsLead.name.trim()) {
      const trimmed = opsLead.name.trim();
      orgName = trimmed.endsWith(" Ops Assistant")
        ? trimmed.slice(0, -" Ops Assistant".length).trim() || undefined
        : trimmed;
    }
    if (
      typeof opsLead.dailyBudgetUsd === "number" &&
      Number.isFinite(opsLead.dailyBudgetUsd) &&
      opsLead.dailyBudgetUsd > 0
    ) {
      dailyBudgetUsd = opsLead.dailyBudgetUsd;
    }
  }

  if (!orgName) {
    const directory = loadPeopleDirectory(localOrgPath(cwd));
    const owner =
      directory.members.find(
        (m) => m.id === "owner" || m.role.toLowerCase() === "owner",
      ) ?? directory.members[0];
    if (owner?.name) {
      const trimmed = owner.name.trim();
      orgName = trimmed.endsWith(" Owner")
        ? trimmed.slice(0, -" Owner".length).trim() || undefined
        : trimmed;
    }
  }

  return {
    ...(orgName ? { orgName } : {}),
    ...(dailyBudgetUsd !== undefined ? { dailyBudgetUsd } : {}),
  };
}

function hasEnvCredentials(provider: PrefetchProviderId): boolean {
  const keys = PROVIDER_ENV_KEYS[provider];
  if (!keys) {
    return false;
  }
  return keys.some((key) => Boolean(process.env[key]?.trim()));
}

function inspectConfigModel(configPath: string): {
  hasModel: boolean;
  provider?: string;
  modelId?: string;
  isManagedGateway?: boolean;
  baseUrl?: string;
  routing?: { fast?: string; balanced?: string; deep?: string };
} {
  const raw = readJsonFile(configPath) as RawConfig | null;
  if (!raw) {
    return { hasModel: false };
  }

  const rawProviders = Array.isArray(raw.providers)
    ? (raw.providers.filter(isRecord) as RawProviderEntry[])
    : [];
  const rawLlms = Array.isArray(raw.llms)
    ? (raw.llms.filter(isRecord) as RawLlmEntry[])
    : [];

  if (rawLlms.length === 0) {
    return { hasModel: false };
  }

  const activeLlm =
    rawLlms.find((entry) => entry.default === true) ?? rawLlms[0];
  if (!activeLlm) {
    return { hasModel: false };
  }

  const llmOptions = isRecord(activeLlm.options) ? activeLlm.options : null;
  const modelId =
    typeof llmOptions?.model === "string" && llmOptions.model.trim()
      ? llmOptions.model.trim()
      : undefined;

  const providerRef =
    typeof activeLlm.provider === "string" ? activeLlm.provider : undefined;
  const matchedProvider = providerRef
    ? rawProviders.find((p) => p.name === providerRef)
    : undefined;

  const providerId =
    typeof matchedProvider?.provider === "string"
      ? matchedProvider.provider
      : providerRef;

  if (!modelId || !providerId) {
    return { hasModel: false };
  }

  const providerOptions = isRecord(matchedProvider?.options)
    ? matchedProvider.options
    : {};

  const baseUrl =
    typeof providerOptions.baseURL === "string" && providerOptions.baseURL.trim()
      ? providerOptions.baseURL.trim()
      : undefined;
  const isLiteLlmPreset = matchedProvider?.name === "LiteLLM Gateway";
  const isManagedGateway =
    isLiteLlmPreset ||
    (providerId === LlmProvider.OpenRouter && Boolean(baseUrl));

  let hasModel = true;
  if (
    VALID_PROVIDERS.has(providerId) &&
    providerRequiresCredentials(providerId as PrefetchProviderId)
  ) {
    const hasApiKey =
      typeof providerOptions.apiKey === "string" &&
      providerOptions.apiKey.trim().length > 0;
    const hasBaseUrl = Boolean(baseUrl);
    hasModel =
      hasApiKey ||
      hasBaseUrl ||
      hasEnvCredentials(providerId as PrefetchProviderId);
  }

  const rawRouting = isRecord(raw.routing) ? raw.routing : undefined;
  const routing = rawRouting
    ? {
        ...(typeof rawRouting.fast === "string" && rawRouting.fast.trim()
          ? { fast: rawRouting.fast.trim() }
          : {}),
        ...(typeof rawRouting.balanced === "string" && rawRouting.balanced.trim()
          ? { balanced: rawRouting.balanced.trim() }
          : {}),
        ...(typeof rawRouting.deep === "string" && rawRouting.deep.trim()
          ? { deep: rawRouting.deep.trim() }
          : {}),
      }
    : undefined;

  return {
    hasModel,
    provider: isLiteLlmPreset ? "litellm" : providerId,
    modelId,
    ...(isManagedGateway ? { isManagedGateway: true } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(routing && Object.keys(routing).length > 0 ? { routing } : {}),
  };
}

/**
 * Inspects workspace and user config state for the Cockpit first-run wizard.
 * Never returns API keys or provider secrets.
 */
export function getCockpitSetupStatus(
  options: CockpitSetupStatusOptions = {},
): CockpitSetupStatus {
  const cwd = options.cwd ?? process.cwd();
  const configPath = options.configPath ?? configJsonPath();

  const hasWorkspace =
    existsSync(localPolicyJsonPath(cwd)) ||
    existsSync(join(localOrgPath(cwd), "people.json"));

  const modelInfo = inspectConfigModel(configPath);
  const orgMeta = detectOrgMetadata(cwd);

  return {
    configured: hasWorkspace && modelInfo.hasModel,
    hasWorkspace,
    hasModel: modelInfo.hasModel,
    ...(modelInfo.provider ? { provider: modelInfo.provider } : {}),
    ...(modelInfo.modelId ? { modelId: modelInfo.modelId } : {}),
    ...(modelInfo.isManagedGateway ? { isManagedGateway: true } : {}),
    ...(modelInfo.baseUrl ? { baseUrl: modelInfo.baseUrl } : {}),
    ...(modelInfo.routing ? { routing: modelInfo.routing } : {}),
    ...(orgMeta.orgName ? { orgName: orgMeta.orgName } : {}),
    ...(orgMeta.dailyBudgetUsd !== undefined
      ? { dailyBudgetUsd: orgMeta.dailyBudgetUsd }
      : {}),
  };
}

function defaultBaseConfig(): Record<string, unknown> {
  return {
    name: "Hooman",
    providers: [],
    llms: [],
    search: {
      enabled: true,
      provider: "duckduckgo",
      brave: {},
      duckduckgo: {},
      exa: {},
      firecrawl: {},
      litellm: {},
      serper: {},
      tavily: {},
    },
    prompts: {
      behaviour: true,
      communication: true,
      execution: true,
      guardrails: true,
    },
    tools: {
      todo: { enabled: true },
      fetch: { enabled: true },
      filesystem: { enabled: true },
      shell: { enabled: true },
      sleep: { enabled: true },
      browser: { enabled: false },
      subagents: { enabled: true },
    },
    compaction: {
      ratio: 0.75,
      keep: 5,
    },
    reasoning: "collapsed",
  };
}

function uniqueLlmName(base: string, existingNames: Set<string>): string {
  if (!existingNames.has(base)) {
    return base;
  }
  let counter = 2;
  while (existingNames.has(`${base} (${counter})`)) {
    counter += 1;
  }
  return `${base} (${counter})`;
}

function updateOrgMetadataFiles(
  cwd: string,
  companyName: string,
  dailyBudgetUsd?: number,
): void {
  const opsLeadPath = join(localProfilesPath(cwd), "ops-lead.json");
  const opsLead = readJsonFile(opsLeadPath);
  if (opsLead) {
    const nextOpsLead: Record<string, unknown> = {
      ...opsLead,
      name: `${companyName} Ops Assistant`,
    };
    if (dailyBudgetUsd !== undefined) {
      nextOpsLead.dailyBudgetUsd = dailyBudgetUsd;
    }
    writeFileSync(
      opsLeadPath,
      `${JSON.stringify(nextOpsLead, null, 2)}\n`,
      "utf8",
    );
  }

  const peoplePath = join(localOrgPath(cwd), "people.json");
  const peopleJson = readJsonFile(peoplePath);
  if (peopleJson && Array.isArray(peopleJson.members)) {
    let changed = false;
    const members = peopleJson.members.map((member) => {
      if (
        isRecord(member) &&
        member.id === "owner" &&
        typeof member.name === "string" &&
        member.name.endsWith(" Owner")
      ) {
        const expected = `${companyName} Owner`;
        if (member.name !== expected) {
          changed = true;
          return { ...member, name: expected };
        }
      }
      return member;
    });
    if (changed) {
      writeFileSync(
        peoplePath,
        `${JSON.stringify({ ...peopleJson, members }, null, 2)}\n`,
        "utf8",
      );
    }
  }
}

/**
 * Initializes `.hooman/` workspace files (if missing) and updates
 * `~/.hooman/config.json` (preserving all existing fields and adding/updating
 * the selected provider + default LLM entry) so CEOs never need a terminal.
 */
export function saveCockpitSetup(
  input: SaveCockpitSetupInput,
): SaveCockpitSetupResult {
  const cwd = input.cwd ?? process.cwd();
  const configPath = input.configPath ?? configJsonPath();

  const companyName = input.companyName.trim();
  if (!companyName) {
    throw new Error("companyName is required.");
  }

  const normalizedProvider = input.provider.trim().toLowerCase();
  const isLiteLlmPreset = normalizedProvider === "litellm";
  if (!isLiteLlmPreset && !VALID_PROVIDERS.has(normalizedProvider)) {
    throw new Error(`Unsupported provider "${input.provider}".`);
  }
  const providerId: PrefetchProviderId = isLiteLlmPreset
    ? LlmProvider.OpenRouter
    : (normalizedProvider as PrefetchProviderId);

  const trimmedApiKey = input.apiKey?.trim() || undefined;
  const trimmedBaseUrl =
    input.baseUrl?.trim() ||
    (isLiteLlmPreset ? "http://localhost:4000/v1" : undefined);
  const resolvedModelId =
    input.modelId?.trim() ||
    (isLiteLlmPreset ? "balanced" : DEFAULT_PREFETCH_MODEL_BY_PROVIDER[providerId]);
  const fastModelId =
    input.fastModelId?.trim() || (isLiteLlmPreset ? "fast" : undefined);
  const deepModelId =
    input.deepModelId?.trim() || (isLiteLlmPreset ? "deep" : undefined);

  let resolvedDailyBudget: number | undefined;
  if (input.dailyBudgetUsd !== undefined) {
    if (
      typeof input.dailyBudgetUsd !== "number" ||
      !Number.isFinite(input.dailyBudgetUsd) ||
      input.dailyBudgetUsd <= 0
    ) {
      throw new Error("dailyBudgetUsd must be a positive number.");
    }
    resolvedDailyBudget = input.dailyBudgetUsd;
  }

  // Load existing config (preserving all existing keys, providers, and LLMs)
  const existingConfig = readJsonFile(configPath);
  const nextConfig: Record<string, unknown> = existingConfig
    ? structuredClone(existingConfig)
    : defaultBaseConfig();

  if (typeof nextConfig.name !== "string" || !nextConfig.name.trim()) {
    nextConfig.name = "Hooman";
  }

  const providers: Record<string, unknown>[] = Array.isArray(
    nextConfig.providers,
  )
    ? nextConfig.providers.filter(isRecord).map((p) => ({ ...p }))
    : [];
  const llms: Record<string, unknown>[] = Array.isArray(nextConfig.llms)
    ? nextConfig.llms.filter(isRecord).map((l) => ({ ...l }))
    : [];

  const displayName = isLiteLlmPreset
    ? "LiteLLM Gateway"
    : (ONBOARDING_PROVIDER_LABELS[providerId] ?? providerId);
  const existingProviderIndex = isLiteLlmPreset
    ? providers.findIndex((p) => p.name === "LiteLLM Gateway")
    : providers.findIndex(
        (p) =>
          (p.provider === providerId || p.name === displayName) &&
          p.name !== "LiteLLM Gateway",
      );
  const existingProvider =
    existingProviderIndex >= 0 ? providers[existingProviderIndex] : undefined;
  const existingProviderOptions = isRecord(existingProvider?.options)
    ? { ...existingProvider.options }
    : {};

  const existingApiKey =
    typeof existingProviderOptions.apiKey === "string" &&
    existingProviderOptions.apiKey.trim()
      ? existingProviderOptions.apiKey.trim()
      : undefined;

  if (
    providerRequiresCredentials(providerId) &&
    !trimmedApiKey &&
    !existingApiKey &&
    !trimmedBaseUrl &&
    !hasEnvCredentials(providerId)
  ) {
    throw new Error(`API key is required for ${displayName}.`);
  }

  const nextProviderOptions: Record<string, unknown> = {
    ...existingProviderOptions,
  };
  if (
    providerId === LlmProvider.Mlx &&
    !("promptCache" in nextProviderOptions)
  ) {
    nextProviderOptions.promptCache = {};
  }
  if (providerId === LlmProvider.Bedrock) {
    if (typeof nextProviderOptions.region !== "string") {
      nextProviderOptions.region = "us-west-2";
    }
  }
  if (trimmedApiKey && PROVIDERS_SUPPORTING_API_KEY.has(providerId)) {
    nextProviderOptions.apiKey = trimmedApiKey;
  }
  if (trimmedBaseUrl && PROVIDERS_SUPPORTING_BASE_URL.has(providerId)) {
    nextProviderOptions.baseURL = trimmedBaseUrl;
  }

  const providerName =
    typeof existingProvider?.name === "string" && existingProvider.name.trim()
      ? existingProvider.name
      : displayName;

  const updatedProviderEntry = {
    name: providerName,
    provider: providerId,
    options: nextProviderOptions,
  };

  if (existingProviderIndex >= 0) {
    providers[existingProviderIndex] = updatedProviderEntry;
  } else {
    providers.push(updatedProviderEntry);
  }

  // Mark all existing LLMs as non-default, then update or append the selected model(s).
  const nextLlms: Record<string, unknown>[] = llms.map((entry) => ({
    ...entry,
    default: false,
  }));

  function upsertModelEntry(targetModelId: string, setDefault: boolean): string {
    const idx = nextLlms.findIndex((entry) => {
      const opts = isRecord(entry.options) ? entry.options : null;
      return entry.provider === providerName && opts?.model === targetModelId;
    });
    if (idx >= 0) {
      const existingEntry = nextLlms[idx]!;
      nextLlms[idx] = {
        ...existingEntry,
        default: setDefault,
      };
      return typeof existingEntry.name === "string" && existingEntry.name.trim()
        ? existingEntry.name
        : `${providerName} (${targetModelId})`;
    }
    const existingNames = new Set<string>(
      nextLlms
        .map((l) => (typeof l.name === "string" ? l.name : ""))
        .filter(Boolean),
    );
    const llmName = uniqueLlmName(
      `${providerName} (${targetModelId})`,
      existingNames,
    );
    const llmOptions: Record<string, unknown> = {
      model: targetModelId,
    };
    if (providerId === LlmProvider.LlamaCpp || providerId === LlmProvider.Mlx) {
      llmOptions.context = targetModelId.toLowerCase().includes("qwen")
        ? 262144
        : 131072;
    }
    nextLlms.push({
      name: llmName,
      provider: providerName,
      options: llmOptions,
      metadata: { name: targetModelId },
      default: setDefault,
    });
    return llmName;
  }

  const balancedLlmName = upsertModelEntry(resolvedModelId, true);
  const fastLlmName =
    fastModelId && fastModelId !== resolvedModelId
      ? upsertModelEntry(fastModelId, false)
      : fastModelId
        ? balancedLlmName
        : undefined;
  const deepLlmName =
    deepModelId && deepModelId !== resolvedModelId
      ? upsertModelEntry(deepModelId, false)
      : deepModelId
        ? balancedLlmName
        : undefined;

  if (fastLlmName || deepLlmName || isLiteLlmPreset) {
    const prevRouting = isRecord(nextConfig.routing) ? nextConfig.routing : {};
    nextConfig.routing = {
      ...prevRouting,
      balanced: balancedLlmName,
      ...(fastLlmName ? { fast: fastLlmName, extraction: fastLlmName } : {}),
      ...(deepLlmName ? { deep: deepLlmName } : {}),
    };
  }

  nextConfig.providers = providers;
  nextConfig.llms = nextLlms;

  // Initialize workspace (.hooman/) safely without overwriting existing files
  const initResult = initOrgWorkspace({
    targetDir: cwd,
    orgName: companyName,
    preset: "full",
    overwrite: false,
  });
  updateOrgMetadataFiles(cwd, companyName, resolvedDailyBudget);

  // Persist config.json
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");

  return {
    ok: true,
    status: getCockpitSetupStatus({ cwd, configPath }),
    createdFiles: initResult.createdFiles,
  };
}
