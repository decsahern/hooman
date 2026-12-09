import {
  AfterInvocationEvent,
  AfterToolCallEvent,
  BeforeInvocationEvent,
  HookOrder,
  type Plugin,
} from "@strands-agents/sdk";
import { BudgetCircuitBreaker } from "./budgets.js";
import { ExecutionLedger, type LedgerEventType } from "./ledger.js";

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
};

/**
 * Live governance & audit plugin wired into every Hooman agent:
 * - Enforces daily `BudgetCircuitBreaker` before every invocation (`HOOMAN_DAILY_BUDGET_USD` or option)
 * - Records `turn_start`, `tool_call` (tool name + decision only, never secrets), and token `usage`
 */
export function createGovernancePlugin(
  options: GovernancePluginOptions = {},
): Plugin {
  return {
    name: "hooman:governance",
    initAgent(agent): void {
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
          const capUsd = resolveDailyBudgetUsd(options.dailyBudgetUsd);

          if (capUsd !== undefined) {
            const ledger = new ExecutionLedger(options.dbPath);
            try {
              const breaker = new BudgetCircuitBreaker(ledger);
              const check = breaker.checkDailyBudget({
                capUsd,
                profileId,
                actor,
              });
              if (check.status === "exceeded") {
                ledger.record({
                  sessionId,
                  profileId,
                  actor,
                  eventType: "budget_halt",
                  decision: check.message,
                });
                throw new Error(check.message);
              }
            } finally {
              ledger.close();
            }
          }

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
        AfterInvocationEvent,
        (event) => {
          const sessionId = readStringAppState(event.agent, "sessionId");
          const actor = readStringAppState(event.agent, "userId");
          const profileId =
            options.profileId ??
            readStringAppState(event.agent, "hooman.profileId");
          const usage = (
            event as unknown as {
              result?: {
                metrics?: {
                  accumulatedUsage?: {
                    inputTokens?: number;
                    outputTokens?: number;
                  };
                };
              };
            }
          ).result?.metrics?.accumulatedUsage;
          if (
            usage &&
            ((usage.inputTokens ?? 0) > 0 || (usage.outputTokens ?? 0) > 0)
          ) {
            recordGovernanceEvent(
              {
                sessionId,
                profileId,
                actor,
                eventType: "usage",
                inputTokens: usage.inputTokens ?? 0,
                outputTokens: usage.outputTokens ?? 0,
              },
              options.dbPath,
            );
          }
        },
        { order: HookOrder.SDK_LAST },
      );
    },
  };
}
