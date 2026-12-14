import {
  AfterToolCallEvent,
  AgentResultEvent,
  BeforeInvocationEvent,
  HookOrder,
  type Plugin,
} from "@strands-agents/sdk";
import { subscribeSubagentUsage } from "../subagents/usage.js";
import {
  computeUsageCostUsd,
  resolveLlmMetadata,
  type ResolvedLlmMetadata,
} from "../utils/metadata.js";
import { toAdditiveUsage } from "../utils/usage.js";
import { BudgetCircuitBreaker } from "./budgets.js";
import { ExecutionLedger, type LedgerEventType } from "./ledger.js";

export const GOVERNANCE_LEDGER_PATH_KEY = "hooman.governanceLedgerPath";
export const GOVERNANCE_DAILY_BUDGET_KEY = "hooman.governanceDailyBudgetUsd";

export function readStringAppState(
  agent: { appState: { get(key: string): unknown } },
  key: string,
): string | undefined {
  const value = agent.appState.get(key);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function isLedgerEnabled(): boolean {
  const flag = process.env.HOOMAN_LEDGER?.trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off") {
    return false;
  }
  return true;
}

export function resolveDailyBudgetUsd(override?: number): number | undefined {
  if (typeof override === "number" && override > 0) {
    return override;
  }
  const raw = process.env.HOOMAN_DAILY_BUDGET_USD?.trim();
  if (!raw) {
    return undefined;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Checks daily spend against `HOOMAN_DAILY_BUDGET_USD` (or `dailyBudgetUsd`),
 * recording a `budget_halt` event and throwing when the daily cap is exceeded.
 * Spend is aggregated across all sessions/actors on the ledger (scoped to
 * `profileId` when set) so opening a new session cannot reset the daily cap.
 */
export function assertDailyBudgetAvailable(
  options: {
    dbPath?: string;
    dailyBudgetUsd?: number;
    profileId?: string;
    sessionId?: string;
    actor?: string;
  } = {},
): void {
  if (!isLedgerEnabled()) {
    return;
  }
  const capUsd = resolveDailyBudgetUsd(options.dailyBudgetUsd);
  if (capUsd === undefined) {
    return;
  }
  const ledger = new ExecutionLedger(options.dbPath);
  try {
    const breaker = new BudgetCircuitBreaker(ledger);
    const check = breaker.checkDailyBudget({
      capUsd,
      profileId: options.profileId,
    });
    if (check.status === "exceeded") {
      ledger.record({
        sessionId: options.sessionId,
        profileId: options.profileId,
        actor: options.actor,
        eventType: "budget_halt",
        decision: check.message,
      });
      throw new Error(check.message);
    }
  } finally {
    ledger.close();
  }
}

/**
 * Best-effort non-throwing ledger recorder shared by policy, hooks, and runtime plugins.
 */
export function recordGovernanceEvent(
  input: {
    sessionId?: string;
    profileId?: string;
    actor?: string;
    eventType: LedgerEventType;
    toolName?: string;
    decision?: string;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    metadata?: Record<string, unknown>;
  },
  dbPath?: string,
): void {
  if (!isLedgerEnabled()) {
    return;
  }
  let ledger: ExecutionLedger | null = null;
  try {
    ledger = new ExecutionLedger(dbPath);
    ledger.record(input);
  } catch {
    // Ledger writes must never crash an active turn.
  } finally {
    try {
      ledger?.close();
    } catch {
      // ignore
    }
  }
}

export type GovernancePluginOptions = {
  dbPath?: string;
  dailyBudgetUsd?: number;
  profileId?: string;
  /**
   * Resolves pricing metadata for the active model so token usage is converted
   * to real USD spend via `computeUsageCostUsd`. When omitted, falls back to
   * inspecting `agent.model`'s configured `modelId` against `resolveLlmMetadata`.
   */
  resolveMetadata?: () =>
    Promise<ResolvedLlmMetadata | null> | ResolvedLlmMetadata | null;
};

function extractAgentModelId(model: unknown): string | undefined {
  if (!model || typeof model !== "object") {
    return undefined;
  }
  const candidate = model as {
    modelId?: unknown;
    getConfig?: () => { modelId?: unknown } | undefined;
  };
  if (typeof candidate.modelId === "string" && candidate.modelId.trim()) {
    return candidate.modelId.trim();
  }
  try {
    const fromCfg = candidate.getConfig?.()?.modelId;
    if (typeof fromCfg === "string" && fromCfg.trim()) {
      return fromCfg.trim();
    }
  } catch {
    // ignore
  }
  return undefined;
}

async function resolveTurnMetadata(
  agent: { model?: unknown },
  resolver?: GovernancePluginOptions["resolveMetadata"],
): Promise<ResolvedLlmMetadata | null> {
  if (resolver) {
    try {
      const resolved = await resolver();
      if (resolved) {
        return resolved;
      }
    } catch {
      // fall through to modelId lookup
    }
  }
  const modelId = extractAgentModelId(agent.model);
  if (!modelId) {
    return null;
  }
  return resolveLlmMetadata(undefined, modelId).catch(() => null);
}

/**
 * Live governance & audit plugin wired into every Hooman agent:
 * - Enforces daily `BudgetCircuitBreaker` before every invocation (`HOOMAN_DAILY_BUDGET_USD` or option)
 * - Records `turn_start`, `tool_call` (tool name + decision only, never secrets), and real USD `usage`
 */
export function createGovernancePlugin(
  options: GovernancePluginOptions = {},
): Plugin {
  return {
    name: "hooman:governance",
    initAgent(agent): void {
      if (options.dbPath) {
        agent.appState.set(GOVERNANCE_LEDGER_PATH_KEY, options.dbPath);
      }
      if (options.dailyBudgetUsd !== undefined) {
        agent.appState.set(GOVERNANCE_DAILY_BUDGET_KEY, options.dailyBudgetUsd);
      }

      subscribeSubagentUsage(agent, (report) => {
        if (!isLedgerEnabled()) {
          return;
        }
        const input = report.usage.inputTokens ?? 0;
        const cacheRead = report.usage.cacheReadInputTokens ?? 0;
        const cacheWrite = report.usage.cacheWriteInputTokens ?? 0;
        const output = report.usage.outputTokens ?? 0;
        if (input <= 0 && cacheRead <= 0 && cacheWrite <= 0 && output <= 0) {
          return;
        }
        const sessionId = readStringAppState(agent, "sessionId");
        const actor = readStringAppState(agent, "userId");
        const profileId =
          options.profileId ?? readStringAppState(agent, "hooman.profileId");
        const costUsd = report.metadata?.costs
          ? computeUsageCostUsd(report.usage, report.metadata.costs)
          : 0;
        recordGovernanceEvent(
          {
            sessionId,
            profileId,
            actor,
            eventType: "usage",
            inputTokens: input + cacheRead + cacheWrite,
            outputTokens: output,
            costUsd,
            metadata: {
              subagentKind: report.kind,
              ...(report.modelName
                ? { model: report.modelName }
                : report.metadata?.name
                  ? { model: report.metadata.name }
                  : {}),
              ...(cacheRead > 0 ? { cacheReadInputTokens: cacheRead } : {}),
              ...(cacheWrite > 0 ? { cacheWriteInputTokens: cacheWrite } : {}),
            },
          },
          options.dbPath,
        );
      });

      agent.addHook(
        BeforeInvocationEvent,
        (event) => {
          if (!isLedgerEnabled()) {
            return;
          }
          const sessionId = readStringAppState(event.agent, "sessionId");
          const actor = readStringAppState(event.agent, "userId");
          const profileId =
            options.profileId ??
            readStringAppState(event.agent, "hooman.profileId");

          assertDailyBudgetAvailable({
            dbPath: options.dbPath,
            dailyBudgetUsd: options.dailyBudgetUsd,
            profileId,
            sessionId,
            actor,
          });

          recordGovernanceEvent(
            {
              sessionId,
              profileId,
              actor,
              eventType: "turn_start",
            },
            options.dbPath,
          );
        },
        { order: HookOrder.SDK_FIRST },
      );

      agent.addHook(
        AfterToolCallEvent,
        (event) => {
          const sessionId = readStringAppState(event.agent, "sessionId");
          const actor = readStringAppState(event.agent, "userId");
          const profileId =
            options.profileId ??
            readStringAppState(event.agent, "hooman.profileId");
          recordGovernanceEvent(
            {
              sessionId,
              profileId,
              actor,
              eventType: "tool_call",
              toolName: event.toolUse.name,
              decision: "executed",
            },
            options.dbPath,
          );
        },
        { order: HookOrder.SDK_LAST },
      );

      agent.addHook(
        AgentResultEvent,
        async (event) => {
          if (!isLedgerEnabled()) {
            return;
          }
          const sessionId = readStringAppState(event.agent, "sessionId");
          const actor = readStringAppState(event.agent, "userId");
          const profileId =
            options.profileId ??
            readStringAppState(event.agent, "hooman.profileId");
          const rawUsage = event.result.metrics?.accumulatedUsage;
          if (!rawUsage) {
            return;
          }
          const additive = toAdditiveUsage(
            rawUsage,
            (event.agent as { model?: object }).model,
          );
          const input = additive.inputTokens ?? 0;
          const cacheRead = additive.cacheReadInputTokens ?? 0;
          const cacheWrite = additive.cacheWriteInputTokens ?? 0;
          const output = additive.outputTokens ?? 0;
          if (input <= 0 && cacheRead <= 0 && cacheWrite <= 0 && output <= 0) {
            return;
          }

          const metadata = await resolveTurnMetadata(
            event.agent as { model?: unknown },
            options.resolveMetadata,
          );
          const costUsd = metadata?.costs
            ? computeUsageCostUsd(additive, metadata.costs)
            : 0;
          const extraMeta: Record<string, unknown> = {
            ...(metadata?.name ? { model: metadata.name } : {}),
            ...(cacheRead > 0 ? { cacheReadInputTokens: cacheRead } : {}),
            ...(cacheWrite > 0 ? { cacheWriteInputTokens: cacheWrite } : {}),
          };

          recordGovernanceEvent(
            {
              sessionId,
              profileId,
              actor,
              eventType: "usage",
              inputTokens: input + cacheRead + cacheWrite,
              outputTokens: output,
              costUsd,
              ...(Object.keys(extraMeta).length > 0
                ? { metadata: extraMeta }
                : {}),
            },
            options.dbPath,
          );
        },
        { order: HookOrder.SDK_LAST },
      );
    },
  };
}
