import {
  BeforeToolCallEvent,
  HookOrder,
  InterventionActions,
  InterventionHandler,
  type LocalAgent,
  type OnError,
} from "@strands-agents/sdk";
import {
  readStringAppState,
  recordGovernanceEvent,
} from "../governance/plugin.js";
import { evaluatePolicy } from "./evaluator.js";
import { loadEffectivePolicy, type LoadPolicyOptions } from "./loader.js";
import type { EffectivePolicy } from "./schema.js";

const POLICY_REQUIRE_APPROVAL_KEY = "hooman.policyRequireApproval";
const APPROVAL_INTERVENTION_ATTACHED_KEY =
  "hooman.approvalInterventionAttached";
const TOOL_APPROVAL_HANDLER_NAME = "hooman:tool-approval";

type AppStateLike = {
  get<T = unknown>(key: string): T;
  set(key: string, value: unknown): void;
};

type AgentLike = {
  appState: AppStateLike;
  _interventionRegistry?: {
    handlers?: readonly { name?: string }[];
  };
};

/**
 * Marks an agent instance as having an interactive `HoomanToolApprovalIntervention`
 * attached so policy `require_approval` decisions know a downstream approval handler
 * will consume the flag and prompt the user.
 */
export function markApprovalInterventionAttached(agent: AgentLike): void {
  agent.appState.set(APPROVAL_INTERVENTION_ATTACHED_KEY, true);
}

/**
 * True only when a `HoomanToolApprovalIntervention` (`hooman:tool-approval`) is
 * registered downstream of `hooman:policy` on a live Strands `Agent`, or has
 * explicitly marked itself attached on `agent.appState`.
 */
export function hasDownstreamApprovalIntervention(
  agent: AgentLike,
  policyHandlerName = "hooman:policy",
): boolean {
  const handlers = agent._interventionRegistry?.handlers;
  if (Array.isArray(handlers)) {
    const policyIdx = handlers.findIndex((h) => h?.name === policyHandlerName);
    const approvalIdx = handlers.findIndex(
      (h) => h?.name === TOOL_APPROVAL_HANDLER_NAME,
    );
    if (approvalIdx === -1) {
      return false;
    }
    return policyIdx === -1 || approvalIdx > policyIdx;
  }
  return (
    agent.appState.get<boolean>(APPROVAL_INTERVENTION_ATTACHED_KEY) === true
  );
}

/**
 * Records that the given toolUseId was flagged as `require_approval` by the
 * policy engine so downstream `HoomanToolApprovalIntervention` forces a prompt
 * even when `--yolo` or an allowlist rule would otherwise auto-approve.
 */
export function markPolicyRequiresApproval(
  agent: AgentLike,
  toolUseId: string,
  reason: string,
): void {
  const existing = agent.appState.get<Record<string, string> | undefined>(
    POLICY_REQUIRE_APPROVAL_KEY,
  );
  agent.appState.set(POLICY_REQUIRE_APPROVAL_KEY, {
    ...(existing ?? {}),
    [toolUseId]: reason,
  });
}

/**
 * Reads and consumes a pending policy `require_approval` flag for `toolUseId`.
 */
export function consumePolicyRequiresApproval(
  agent: AgentLike,
  toolUseId: string,
): string | null {
  const existing = agent.appState.get<Record<string, string> | undefined>(
    POLICY_REQUIRE_APPROVAL_KEY,
  );
  if (!existing || !(toolUseId in existing)) {
    return null;
  }
  const reason = existing[toolUseId] ?? null;
  const next = { ...existing };
  delete next[toolUseId];
  agent.appState.set(POLICY_REQUIRE_APPROVAL_KEY, next);
  return reason;
}

export type HoomanPolicyInterventionOptions = {
  /** Override policy resolution (useful for testing or daemon profile overrides). */
  resolvePolicy?: () => EffectivePolicy;
  loadOptions?: LoadPolicyOptions;
};

/**
 * Non-bypassable policy intervention evaluated BEFORE tool approvals.
 * Neither `--yolo` nor `allowlist.json` can override a policy `deny` or
 * `requireApproval` match, and `requireApproval` fails closed when no
 * downstream `HoomanToolApprovalIntervention` is attached.
 */
export class HoomanPolicyIntervention extends InterventionHandler {
  public readonly name = "hooman:policy";
  /** Fail closed: any unexpected error during policy evaluation blocks the call. */
  public override readonly onError: OnError = "deny";
  private readonly resolvePolicy: () => EffectivePolicy;

  public constructor(options: HoomanPolicyInterventionOptions = {}) {
    super();
    this.resolvePolicy =
      options.resolvePolicy ?? (() => loadEffectivePolicy(options.loadOptions));
  }

  /**
   * Defense-in-depth post-intervention check: if a `require_approval` flag was
   * set for a tool call and was not consumed by `HoomanToolApprovalIntervention`
   * before tool execution (`HookOrder.SDK_LAST` > `HookOrder.INTERVENTION_INPUT`),
   * cancel the tool call immediately so it can never fail open.
   */
  public observeAgent(agent: LocalAgent): void {
    agent.addHook(
      BeforeToolCallEvent,
      (event) => {
        if (event.cancel) {
          consumePolicyRequiresApproval(event.agent, event.toolUse.toolUseId);
          return;
        }
        const unconsumedReason = consumePolicyRequiresApproval(
          event.agent,
          event.toolUse.toolUseId,
        );
        if (unconsumedReason) {
          const denyReason = `${unconsumedReason} (blocked: policy approval was not consumed by an approval handler)`;
          recordGovernanceEvent({
            sessionId: readStringAppState(event.agent, "sessionId"),
            actor: readStringAppState(event.agent, "userId"),
            profileId: readStringAppState(event.agent, "hooman.profileId"),
            eventType: "policy_deny",
            toolName: event.toolUse.name,
            decision: denyReason,
          });
          event.cancel = `DENIED: ${denyReason}`;
        }
      },
      { order: HookOrder.SDK_LAST },
    );
  }

  public override beforeToolCall(
    event: BeforeToolCallEvent,
  ):
    | ReturnType<typeof InterventionActions.proceed>
    | ReturnType<typeof InterventionActions.deny> {
    const policy = this.resolvePolicy();
    const result = evaluatePolicy(
      event.toolUse.name,
      event.toolUse.input,
      policy,
    );

    if (result.decision === "deny") {
      recordGovernanceEvent({
        sessionId: readStringAppState(event.agent, "sessionId"),
        actor: readStringAppState(event.agent, "userId"),
        profileId: readStringAppState(event.agent, "hooman.profileId"),
        eventType: "policy_deny",
        toolName: event.toolUse.name,
        decision: result.reason,
      });
      return InterventionActions.deny(result.reason);
    }

    if (result.decision === "require_approval") {
      if (
        !hasDownstreamApprovalIntervention(
          event.agent as unknown as AgentLike,
          this.name,
        )
      ) {
        const denyReason = `${result.reason} (blocked: no HoomanToolApprovalIntervention attached to prompt for approval)`;
        recordGovernanceEvent({
          sessionId: readStringAppState(event.agent, "sessionId"),
          actor: readStringAppState(event.agent, "userId"),
          profileId: readStringAppState(event.agent, "hooman.profileId"),
          eventType: "policy_deny",
          toolName: event.toolUse.name,
          decision: denyReason,
        });
        return InterventionActions.deny(denyReason);
      }
      markPolicyRequiresApproval(
        event.agent,
        event.toolUse.toolUseId,
        result.reason,
      );
    }

    return InterventionActions.proceed();
  }
}

export function createPolicyIntervention(
  options?: HoomanPolicyInterventionOptions,
): HoomanPolicyIntervention {
  return new HoomanPolicyIntervention(options);
}
