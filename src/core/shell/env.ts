import { sanitizeChildEnv } from "../governance/secrets.js";

/**
 * Constructs the environment passed to locally spawned shell child processes.
 *
 * By default, strips provider API keys, tokens, passwords, secrets, and
 * `HOOMAN_*` variables via `sanitizeChildEnv` while preserving standard OS
 * variables (`PATH`, `HOME`, `USERPROFILE`, `SYSTEMROOT`, `COMSPEC`, etc.).
 *
 * Set `HOOMAN_ALLOW_CHILD_SECRETS=1` to opt out and pass `process.env` as-is.
 */
export function buildShellChildEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const allow = env.HOOMAN_ALLOW_CHILD_SECRETS?.trim().toLowerCase();
  if (allow === "1" || allow === "true") {
    return { ...env };
  }
  return sanitizeChildEnv(env);
}
