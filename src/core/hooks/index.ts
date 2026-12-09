export {
  HOOK_EVENT_NAMES,
  HookEntrySchema,
  HooksFileSchema,
  emptyHooks,
  type HookEventName,
  type HookEntry,
  type HooksFile,
  type EffectiveHooks,
} from "./schema.js";
export { isProjectHooksTrusted, trustProjectHooks } from "./trust.js";
export { loadEffectiveHooks, type LoadHooksOptions } from "./loader.js";
export {
  runHookCommand,
  type HookPayload,
  type HookRunResult,
} from "./runner.js";
export {
  HoomanPreToolHooksIntervention,
  HoomanStopGateIntervention,
  createHooksInterventions,
  matchingHooks,
  resetStopHookAttempts,
  STOP_HOOK_ATTEMPTS_KEY,
  type HoomanHooksInterventionOptions,
} from "./intervention.js";
export { createHooksPlugin, type CreateHooksPluginOptions } from "./plugin.js";
export {
  HOOMAN_MANAGED_HOOK_MARKER,
  SUPPORTED_GIT_HOOKS,
  resolveGitRepoDirs,
  installGitHooks,
  getGitHooksStatus,
  scanStagedDiffForSecrets,
  runPrePushChecks,
  type GitHookName,
  type GitRepoDirs,
  type InstallGitHooksOptions,
  type GitHookInstallAction,
  type GitHookInstallEntry,
  type InstallGitHooksResult,
  type GitHookStatusEntry,
  type GitHooksStatusResult,
  type StagedSecretFinding,
  type StagedSecretScanResult,
  type PrePushCheckResult,
} from "./git-hooks.js";
