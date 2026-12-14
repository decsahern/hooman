import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import matter from "gray-matter";
import { APP_FOLDER } from "../../core/utils/paths.js";
import {
  DaemonProfileSchema,
  type ChannelPolicy,
  type DaemonProfile,
} from "./schema.js";

export function localProfilesPath(cwd: string = process.cwd()): string {
  return join(cwd, APP_FOLDER, "profiles");
}

export type LoadDaemonProfilesOptions = {
  onInvalidProfile?: (filePath: string, error: unknown) => void;
};

/**
 * Discovers and validates `.hooman/profiles/*.json` (and `.yaml`/`.yml`)
 * daemon profile definitions sorted deterministically by filename.
 */
export function loadDaemonProfiles(
  dir?: string,
  options?: LoadDaemonProfilesOptions,
): DaemonProfile[] {
  const profilesDir = dir ?? localProfilesPath();
  if (!existsSync(profilesDir)) {
    return [];
  }
  const files = readdirSync(profilesDir)
    .filter((file) => /\.(?:json|ya?ml)$/i.test(file))
    .sort((a, b) => a.localeCompare(b));

  const seenIds = new Set<string>();
  const profiles: DaemonProfile[] = [];
  for (const file of files) {
    const filePath = join(profilesDir, file);
    try {
      const raw = readFileSync(filePath, "utf8");
      const data: unknown = file.toLowerCase().endsWith(".json")
        ? JSON.parse(raw)
        : matter(raw.trimStart().startsWith("---") ? raw : `---\n${raw}\n---\n`)
            .data;
      const parsed = DaemonProfileSchema.safeParse(data);
      if (!parsed.success) {
        options?.onInvalidProfile?.(filePath, parsed.error);
        continue;
      }
      if (seenIds.has(parsed.data.id)) {
        options?.onInvalidProfile?.(
          filePath,
          new Error(`Duplicate daemon profile id "${parsed.data.id}".`),
        );
        continue;
      }
      seenIds.add(parsed.data.id);
      profiles.push(parsed.data);
    } catch (error) {
      options?.onInvalidProfile?.(filePath, error);
      continue;
    }
  }
  return profiles;
}

export type ChannelGateResult =
  | { allowed: true }
  | { allowed: false; reason: string; redirectMessage?: string };

/**
 * Evaluates a profile's `channelPolicy` against an inbound channel/DM event:
 * 1. Explicit `blockedChannels` always take precedence and deny immediately.
 * 2. Direct messages require `allowDms: true` (default `false` — public-channel governance).
 * 3. Non-DM channels (or DMs when `allowDms` is false) must match `allowedChannels`
 *    whenever `allowedChannels` is non-empty or `failClosed` is true.
 */
export function evaluateChannelPolicy(
  policy: ChannelPolicy | undefined,
  context: { channelId?: string; isDm?: boolean },
): ChannelGateResult {
  if (!policy) {
    return { allowed: true };
  }

  const channel = context.channelId?.trim() ?? "";
  const blocked = policy.blockedChannels ?? [];
  if (channel && blocked.includes(channel)) {
    return {
      allowed: false,
      reason: `Channel "${channel}" is blocked by profile channelPolicy.`,
      ...(policy.redirectMessage
        ? { redirectMessage: policy.redirectMessage }
        : {}),
    };
  }

  const allowDms = policy.allowDms ?? policy.allowDm ?? false;
  if (context.isDm) {
    if (!allowDms) {
      return {
        allowed: false,
        reason:
          "Direct messages are disabled for this profile (public-channel policy).",
        ...(policy.redirectMessage
          ? { redirectMessage: policy.redirectMessage }
          : {}),
      };
    }
    return { allowed: true };
  }

  const allowed = policy.allowedChannels ?? [];
  if (policy.failClosed) {
    if (!channel || !allowed.includes(channel)) {
      return {
        allowed: false,
        reason: `Channel "${channel || "(none)"}" is not in allowedChannels (fail-closed policy).`,
        ...(policy.redirectMessage
          ? { redirectMessage: policy.redirectMessage }
          : {}),
      };
    }
  } else if (allowed.length > 0) {
    if (!channel || !allowed.includes(channel)) {
      return {
        allowed: false,
        reason: `Channel "${channel || "(none)"}" is not in allowedChannels.`,
        ...(policy.redirectMessage
          ? { redirectMessage: policy.redirectMessage }
          : {}),
      };
    }
  }

  return { allowed: true };
}

export function routeProfileForChannel(
  profiles: readonly DaemonProfile[],
  channelId?: string,
  options?: { isDm?: boolean; defaultProfileId?: string },
): DaemonProfile | null {
  if (profiles.length === 0) {
    return null;
  }

  const channel = channelId?.trim() ?? "";
  if (channel) {
    const explicitMatch = profiles.find((profile) => {
      const policy = profile.channelPolicy;
      if (policy?.blockedChannels?.includes(channel)) {
        return false;
      }
      return policy?.allowedChannels?.includes(channel) ?? false;
    });
    if (explicitMatch) {
      return explicitMatch;
    }
  }

  if (options?.isDm) {
    const dmMatch = profiles.find((profile) => {
      const policy = profile.channelPolicy;
      if (channel && policy?.blockedChannels?.includes(channel)) {
        return false;
      }
      return (policy?.allowDms ?? policy?.allowDm) === true;
    });
    if (dmMatch) {
      return dmMatch;
    }
  }

  if (options?.defaultProfileId) {
    const defaultMatch = profiles.find(
      (profile) => profile.id === options.defaultProfileId,
    );
    if (defaultMatch) {
      return defaultMatch;
    }
  }

  if (!options?.isDm) {
    const unrestricted = profiles.find((profile) => {
      const policy = profile.channelPolicy;
      if (channel && policy?.blockedChannels?.includes(channel)) {
        return false;
      }
      if (policy?.failClosed) {
        return false;
      }
      return (policy?.allowedChannels?.length ?? 0) === 0;
    });
    if (unrestricted) {
      return unrestricted;
    }
  }

  return profiles[0] ?? null;
}
