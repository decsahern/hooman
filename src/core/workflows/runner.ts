import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import handlebars from "handlebars";
import { HoomanToolApprovalIntervention } from "../approvals/intervention.js";
import type { Config } from "../config.js";
import { recordGovernanceEvent } from "../governance/index.js";
import { sanitizeChildEnv } from "../governance/secrets.js";
import { bootstrap } from "../index.js";
import { flushAgentMemory, runWithAgentMemoryScope } from "../memory/index.js";
import {
  evaluatePolicy,
  loadEffectivePolicy,
  type EffectivePolicy,
} from "../policy/index.js";
import { createRuntimeConfig } from "../runtime-config.js";
import type { SessionMode } from "../state/session-mode.js";
import { createSubagentRegistry } from "../subagents/index.js";
import { getCwd, runWithCwd } from "../utils/cwd-context.js";
import { localAgentsPath } from "../utils/paths.js";
import type {
  ApprovalDecisionInput,
  DecideApprovalOptions,
} from "./approvals.js";
import type {
  ApprovalItem,
  ParallelTask,
  WorkflowArtifactRecord,
  WorkflowDefinition,
  WorkflowRunStatus,
  WorkflowStepResult,
} from "./schema.js";
import { WorkflowStore, workflowsDbPath } from "./store.js";

const { compile: compileHandlebars } = handlebars;

const EXTRA_SENSITIVE_ENV_PATTERN =
  /^(?:HOOMAN_.*|.*(?:_API_KEY|_SECRET|_TOKEN|_PASSWORD|_PRIVATE_KEY).*)$/i;

const DEFAULT_PARALLEL_CONCURRENCY = 3;

export type WorkflowStepContextSnapshot = {
  output: string;
  path?: string;
  artifactId?: string;
  status?: string;
};

export type WorkflowInterpolationContext = {
  vars?: Record<string, string>;
  steps?: Record<string, WorkflowStepContextSnapshot>;
};

export type WorkflowRunResult = {
  runId: string;
  workflowId: string;
  name: string;
  status: WorkflowRunStatus;
  ok: boolean;
  pendingApprovalId?: string;
  error?: string;
  steps: WorkflowStepResult[];
  artifacts: WorkflowArtifactRecord[];
};

export type WorkflowExecutorDeps = {
  cwd?: string;
  workflowId?: string;
  runId?: string;
  actor?: string;
  vars?: Record<string, string>;
  store?: WorkflowStore;
  dbPath?: string;
  ledgerDbPath?: string;
  policy?: EffectivePolicy;
  env?: NodeJS.ProcessEnv;
  envAllowlist?: readonly string[];
  shellTimeoutMs?: number;
  yolo?: boolean;
  config?: Config;
  bootstrapFn?: typeof bootstrap;
  runAgent?: (prompt: string, mode?: string) => Promise<string>;
  runParallel?: (tasks: ParallelTask[]) => Promise<string>;
  askApproval?: (prompt: string) => Promise<boolean>;
};

export type ResumeWorkflowDeps = Omit<
  WorkflowExecutorDeps,
  "workflowId" | "runId"
>;

/**
 * Strips sensitive secrets (`HOOMAN_*`, `*_API_KEY*`, `*_SECRET*`, `*_TOKEN*`,
 * `*_PASSWORD*`, `*_PRIVATE_KEY*`) from workflow `shell` step child environments.
 */
export function sanitizeWorkflowShellEnv(
  env: NodeJS.ProcessEnv = process.env,
  allowlist: readonly string[] = [],
): Record<string, string> {
  const allowFlag = env.HOOMAN_ALLOW_CHILD_SECRETS?.trim().toLowerCase();
  if (allowFlag === "1" || allowFlag === "true") {
    const passthrough: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) {
      if (v !== undefined) {
        passthrough[k] = v;
      }
    }
    return passthrough;
  }

  const allowed = new Set(allowlist.map((key) => key.trim().toUpperCase()));
  const baseClean = sanitizeChildEnv(env, allowlist);
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseClean)) {
    if (
      EXTRA_SENSITIVE_ENV_PATTERN.test(key) &&
      !allowed.has(key.toUpperCase())
    ) {
      continue;
    }
    filtered[key] = value;
  }
  return filtered;
}

function buildNormalizedMaps(context: WorkflowInterpolationContext): {
  flatVars: Record<string, string>;
  userVars: Record<string, string>;
  stepsMap: Record<string, WorkflowStepContextSnapshot>;
} {
  const flatVars: Record<string, string> = { ...(context.vars ?? {}) };
  const userVars: Record<string, string> = {};
  const stepsMap: Record<string, WorkflowStepContextSnapshot> = {};

  if (context.steps) {
    for (const [stepId, snap] of Object.entries(context.steps)) {
      stepsMap[stepId] = { ...snap };
    }
  }

  for (const [rawKey, value] of Object.entries(flatVars)) {
    const stepMatch = /^steps?\.(.+)\.(output|path|artifactId|status)$/.exec(
      rawKey,
    );
    if (stepMatch) {
      const stepId = stepMatch[1];
      const field = stepMatch[2] as keyof WorkflowStepContextSnapshot;
      if (stepId) {
        const existing = stepsMap[stepId] ?? { output: "" };
        existing[field] = value;
        stepsMap[stepId] = existing;
      }
      continue;
    }
    if (rawKey.startsWith("var.")) {
      userVars[rawKey.slice(4)] = value;
    } else if (rawKey.startsWith("vars.")) {
      userVars[rawKey.slice(5)] = value;
    } else {
      userVars[rawKey] = value;
    }
  }

  return { flatVars, userVars, stepsMap };
}

/**
 * Resolves all three declarative workflow template syntaxes in a single logical
 * pass (preventing double-interpolation of step outputs):
 *   1. `${step.<id>.output}` (plus `.path`, `.artifactId`, `.status`, and `${steps.<id>.*}`)
 *   2. `${var.<key>}` / `${vars.<key>}` and `${<key>}`
 *   3. Handlebars `{{steps.<id>.output}}` / `{{vars.<key>}}` (compiled with `noEscape: true`)
 */
export function interpolateWorkflowTemplate(
  template: string,
  context: WorkflowInterpolationContext,
): string {
  if (!template.includes("${") && !template.includes("{{")) {
    return template;
  }

  const { flatVars, userVars, stepsMap } = buildNormalizedMaps(context);

  const lookupExpression = (rawExpr: string): string => {
    const expr = rawExpr.trim();
    if (!expr) {
      return "";
    }
    if (expr in flatVars) {
      return flatVars[expr] ?? "";
    }
    const stepMatch = /^steps?\.(.+)\.(output|path|artifactId|status)$/.exec(
      expr,
    );
    if (stepMatch) {
      const stepId = stepMatch[1];
      const field = stepMatch[2] as keyof WorkflowStepContextSnapshot;
      if (!stepId) {
        return "";
      }
      return stepsMap[stepId]?.[field] ?? "";
    }
    if (expr.startsWith("var.")) {
      const key = expr.slice(4);
      return userVars[key] ?? flatVars[key] ?? "";
    }
    if (expr.startsWith("vars.")) {
      const key = expr.slice(5);
      return userVars[key] ?? flatVars[key] ?? "";
    }
    return userVars[expr] ?? flatVars[expr] ?? "";
  };

  const nonce = randomUUID().replace(/-/g, "");
  const maskedValues: string[] = [];

  const masked = template.replace(
    /\$\{\s*([a-zA-Z0-9_.-]+)\s*\}/g,
    (_match, expr: string) => {
      const idx = maskedValues.push(lookupExpression(expr)) - 1;
      return `__HOOMAN_TPL_${nonce}_${idx}__`;
    },
  );

  let afterHandlebars = masked;
  if (masked.includes("{{")) {
    const hbsContext: Record<string, unknown> = {
      ...userVars,
      vars: userVars,
      var: userVars,
      steps: stepsMap,
      step: stepsMap,
    };
    try {
      const compiled = compileHandlebars(masked, { noEscape: true });
      afterHandlebars = compiled(hbsContext);
    } catch {
      afterHandlebars = masked.replace(
        /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
        (_match, expr: string) => lookupExpression(expr),
      );
    }
  }

  if (maskedValues.length === 0) {
    return afterHandlebars;
  }

  const tokenRegex = new RegExp(`__HOOMAN_TPL_${nonce}_(\\d+)__`, "g");
  return afterHandlebars.replace(tokenRegex, (_match, rawIdx: string) => {
    const idx = Number.parseInt(rawIdx, 10);
    return maskedValues[idx] ?? "";
  });
}

function evaluateWhenCondition(
  whenExpr: string,
  ctx: WorkflowInterpolationContext,
): boolean {
  const rendered = interpolateWorkflowTemplate(whenExpr, ctx)
    .trim()
    .toLowerCase();
  return Boolean(
    rendered &&
    rendered !== "false" &&
    rendered !== "0" &&
    rendered !== "no" &&
    rendered !== "null" &&
    rendered !== "undefined",
  );
}

function runShellCommand(
  command: string,
  cwd: string,
  env: Record<string, string>,
  timeoutMs?: number,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let out = "";
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, timeoutMs);
      timer.unref?.();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (timer) {
        clearTimeout(timer);
      }
      resolve({ code: 1, output: err.message });
    });
    child.on("close", (code) => {
      if (timer) {
        clearTimeout(timer);
      }
      if (timedOut) {
        resolve({
          code: 124,
          output:
            `${out.trim()}\nCommand timed out after ${timeoutMs}ms.`.trim(),
        });
        return;
      }
      resolve({ code: code ?? 1, output: out.trim() });
    });
  });
}

function extractAgentResultText(response: unknown): string {
  if (typeof response === "string") {
    return response.trim();
  }
  if (!response || typeof response !== "object") {
    return "";
  }
  const candidate = response as {
    lastMessage?: { content?: unknown[] };
    message?: { content?: unknown[] };
  };
  const blocks = candidate.lastMessage?.content ?? candidate.message?.content;
  if (!Array.isArray(blocks)) {
    return "";
  }
  return blocks
    .map((block) => {
      if (!block || typeof block !== "object") {
        return "";
      }
      const text = (block as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("")
    .trim();
}

export type DefaultAgentExecutorOptions = {
  cwd: string;
  actor?: string;
  yolo?: boolean;
  config?: Config;
  bootstrapFn?: typeof bootstrap;
  askApproval?: (prompt: string) => Promise<boolean>;
};

/**
 * Creates a real Strands `bootstrap()`-backed agent executor honoring session
 * `mode` (`"report-only"`, `"review"`, `"ask"`, `"agent"`, etc.) and cleanly
 * disconnecting MCP transports in `finally`.
 */
export function createDefaultAgentExecutor(
  options: DefaultAgentExecutorOptions,
): (prompt: string, mode?: string) => Promise<string> {
  const bootstrapImpl = options.bootstrapFn ?? bootstrap;

  return async (prompt: string, mode?: string): Promise<string> => {
    const resolvedMode = (mode?.trim() || "agent") as SessionMode;
    const config = options.config ?? createRuntimeConfig(options.cwd);
    const approvalIntervention = new HoomanToolApprovalIntervention({
      ask: async (request) => {
        if (options.askApproval) {
          const allowed = await options.askApproval(
            `Tool "${request.toolName}" requires approval:\n${request.inputPreview}`,
          );
          return allowed ? "allow" : "reject";
        }
        return {
          decision: "reject",
          reason: `Tool "${request.toolName}" requires approval, and no interactive approver is attached to this workflow run.`,
        };
      },
    });

    const {
      agent,
      mcp: { manager },
    } = await runWithCwd(options.cwd, () =>
      bootstrapImpl(
        "default",
        {
          userId: options.actor ?? "workflow",
          sessionId: randomUUID(),
          yolo: Boolean(options.yolo),
          mode: resolvedMode,
          interventions: [approvalIntervention],
          acp: { cwd: options.cwd },
        },
        false,
        config,
      ),
    );

    try {
      const response = await runWithCwd(options.cwd, () =>
        runWithAgentMemoryScope(agent, () => agent.invoke(prompt)),
      );
      return extractAgentResultText(response);
    } finally {
      try {
        await flushAgentMemory(agent);
      } catch {
        // best-effort memory flush
      }
      try {
        await manager.disconnect();
      } catch {
        // best-effort MCP disconnect
      }
    }
  };
}

/**
 * Creates a real bounded-concurrency parallel specialist executor backed by
 * `SubagentRegistry` + Strands `bootstrap()` (or a caller-supplied `runAgent`).
 */
export function createDefaultParallelExecutor(
  options: DefaultAgentExecutorOptions & {
    runAgent?: (prompt: string, mode?: string) => Promise<string>;
    maxConcurrency?: number;
  },
): (tasks: ParallelTask[]) => Promise<string> {
  const agentRunner = options.runAgent ?? createDefaultAgentExecutor(options);

  return async (tasks: ParallelTask[]): Promise<string> => {
    const config = options.config ?? createRuntimeConfig(options.cwd);
    const registry = createSubagentRegistry(config, {
      projectAgentsDir: localAgentsPath(options.cwd),
    });

    const concurrency = Math.min(
      Math.max(1, options.maxConcurrency ?? DEFAULT_PARALLEL_CONCURRENCY),
      tasks.length,
    );

    const results: Array<{
      index: number;
      kind: string;
      ok: boolean;
      output: string;
    }> = new Array(tasks.length);

    let cursor = 0;
    const worker = async () => {
      while (cursor < tasks.length) {
        const index = cursor++;
        const task = tasks[index];
        if (!task) {
          continue;
        }
        const kindDef = registry.byId.get(task.kind);
        const taskMode = kindDef && !kindDef.readOnly ? "agent" : "ask";
        const taskPrompt = kindDef
          ? [
              `You are acting as specialist subagent "${kindDef.name}" (${kindDef.id}).`,
              kindDef.instructions,
              "---",
              task.query,
            ].join("\n\n")
          : `[Specialist: ${task.kind}]\n\n${task.query}`;

        try {
          const out = await agentRunner(taskPrompt, taskMode);
          results[index] = {
            index,
            kind: task.kind,
            ok: true,
            output: out,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          results[index] = {
            index,
            kind: task.kind,
            ok: false,
            output: msg,
          };
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const allFailed = results.every((entry) => !entry.ok);
    const formatted = results
      .map(
        (entry) =>
          `### Task ${entry.index + 1} (${entry.kind}) — ${entry.ok ? "ok" : "failed"}\n\n${entry.output}`,
      )
      .join("\n\n---\n\n");

    if (allFailed && results.length > 0) {
      throw new Error(`All parallel workflow tasks failed:\n${formatted}`);
    }
    return formatted;
  };
}

function buildStepsSnapshotFromResults(
  stepResults: readonly WorkflowStepResult[],
): Record<string, WorkflowStepContextSnapshot> {
  const map: Record<string, WorkflowStepContextSnapshot> = {};
  for (const res of stepResults) {
    map[res.id] = {
      output: res.output,
      ...(res.artifactPath ? { path: res.artifactPath } : {}),
      ...(res.artifactId ? { artifactId: res.artifactId } : {}),
      status: res.status,
    };
  }
  return map;
}

type ExecuteStepsParams = {
  store: WorkflowStore;
  runId: string;
  workflowId: string;
  workflow: WorkflowDefinition;
  startIndex: number;
  vars: Record<string, string>;
  deps: WorkflowExecutorDeps;
  effectiveCwd: string;
  effectiveActor: string;
  approvedShellStepIndices?: ReadonlySet<number>;
};

async function executeWorkflowSteps(
  params: ExecuteStepsParams,
): Promise<WorkflowRunResult> {
  const {
    store,
    runId,
    workflowId,
    workflow,
    startIndex,
    vars,
    deps,
    effectiveCwd,
    effectiveActor,
    approvedShellStepIndices,
  } = params;

  const agentExecutor =
    deps.runAgent ??
    createDefaultAgentExecutor({
      cwd: effectiveCwd,
      actor: effectiveActor,
      yolo: deps.yolo,
      config: deps.config,
      bootstrapFn: deps.bootstrapFn,
      askApproval: deps.askApproval,
    });

  for (
    let stepIndex = startIndex;
    stepIndex < workflow.steps.length;
    stepIndex++
  ) {
    const step = workflow.steps[stepIndex];
    if (!step) {
      continue;
    }

    store.updateRun(runId, {
      status: "running",
      currentStepIndex: stepIndex,
      vars,
    });

    const currentStepsMap = buildStepsSnapshotFromResults(
      store.getStepResults(runId),
    );
    const interpCtx: WorkflowInterpolationContext = {
      vars,
      steps: currentStepsMap,
    };

    if (step.when && !evaluateWhenCondition(step.when, interpCtx)) {
      store.upsertStepResult(runId, stepIndex, {
        id: step.id,
        type: step.type,
        status: "skipped",
        output: `Skipped (when=${step.when})`,
      });
      continue;
    }

    if (step.type === "shell") {
      const command = interpolateWorkflowTemplate(step.command, interpCtx);
      const effectivePolicy =
        deps.policy ?? loadEffectivePolicy({ cwd: effectiveCwd });
      const decision = evaluatePolicy("shell", { command }, effectivePolicy);

      if (decision.decision === "deny") {
        const denyOutput = `Blocked by policy: ${decision.reason}`;
        recordGovernanceEvent(
          {
            sessionId: runId,
            actor: effectiveActor,
            eventType: "policy_deny",
            toolName: "shell",
            decision: decision.reason,
            metadata: {
              workflowId,
              workflowName: workflow.name,
              stepId: step.id,
            },
          },
          deps.ledgerDbPath,
        );
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "shell",
          status: "failed",
          output: denyOutput,
        });
        const now = new Date().toISOString();
        store.updateRun(runId, {
          status: "failed",
          currentStepIndex: stepIndex,
          pendingApprovalId: null,
          vars,
          error: denyOutput,
          updatedAt: now,
          completedAt: now,
        });
        return {
          runId,
          workflowId,
          name: workflow.name,
          status: "failed",
          ok: false,
          error: denyOutput,
          steps: store.getStepResults(runId),
          artifacts: store.listArtifacts({ runId }),
        };
      }

      if (
        decision.decision === "require_approval" &&
        !approvedShellStepIndices?.has(stepIndex)
      ) {
        const approvalPrompt = `${decision.reason}\nCommand: ${command}`;
        if (deps.askApproval) {
          const allowed = await deps.askApproval(approvalPrompt);
          recordGovernanceEvent(
            {
              sessionId: runId,
              actor: effectiveActor,
              eventType: "approval",
              toolName: "shell",
              decision: allowed ? "approved" : "rejected",
              metadata: {
                workflowId,
                workflowName: workflow.name,
                stepId: step.id,
              },
            },
            deps.ledgerDbPath,
          );
          if (!allowed) {
            const rejectOutput = `Shell step "${step.id}" approval rejected: ${decision.reason}`;
            store.upsertStepResult(runId, stepIndex, {
              id: step.id,
              type: "shell",
              status: "rejected",
              output: rejectOutput,
            });
            const now = new Date().toISOString();
            store.updateRun(runId, {
              status: "rejected",
              currentStepIndex: stepIndex,
              pendingApprovalId: null,
              vars,
              error: rejectOutput,
              updatedAt: now,
              completedAt: now,
            });
            return {
              runId,
              workflowId,
              name: workflow.name,
              status: "rejected",
              ok: false,
              error: rejectOutput,
              steps: store.getStepResults(runId),
              artifacts: store.listArtifacts({ runId }),
            };
          }
        } else {
          const approval = store.approvals.enqueue({
            source: "workflow",
            runId,
            stepId: step.id,
            toolName: "shell",
            title: `Shell approval: ${workflow.name} / ${step.id}`,
            prompt: approvalPrompt,
            payload: {
              workflowId,
              workflowName: workflow.name,
              stepId: step.id,
              stepIndex,
              stepType: "shell",
              command,
              reason: decision.reason,
            },
          });
          recordGovernanceEvent(
            {
              sessionId: runId,
              actor: effectiveActor,
              eventType: "approval",
              toolName: "shell",
              decision: `pending:${approval.id}`,
              metadata: {
                approvalId: approval.id,
                workflowId,
                workflowName: workflow.name,
                stepId: step.id,
              },
            },
            deps.ledgerDbPath,
          );
          store.upsertStepResult(runId, stepIndex, {
            id: step.id,
            type: "shell",
            status: "awaiting_approval",
            approvalId: approval.id,
            output: `Awaiting approval (${approval.id}): ${decision.reason}`,
          });
          store.updateRun(runId, {
            status: "awaiting_approval",
            currentStepIndex: stepIndex,
            pendingApprovalId: approval.id,
            vars,
          });
          return {
            runId,
            workflowId,
            name: workflow.name,
            status: "awaiting_approval",
            ok: false,
            pendingApprovalId: approval.id,
            steps: store.getStepResults(runId),
            artifacts: store.listArtifacts({ runId }),
          };
        }
      }

      const childEnv = sanitizeWorkflowShellEnv(
        deps.env ?? process.env,
        deps.envAllowlist,
      );
      const res = await runShellCommand(
        command,
        effectiveCwd,
        childEnv,
        deps.shellTimeoutMs,
      );
      const ok = res.code === 0;
      vars[`step.${step.id}.output`] = res.output;

      recordGovernanceEvent(
        {
          sessionId: runId,
          actor: effectiveActor,
          eventType: "tool_call",
          toolName: "shell",
          decision: ok ? "executed" : `failed(exit=${res.code})`,
          metadata: {
            workflowId,
            workflowName: workflow.name,
            stepId: step.id,
            exitCode: res.code,
          },
        },
        deps.ledgerDbPath,
      );

      store.upsertStepResult(runId, stepIndex, {
        id: step.id,
        type: "shell",
        status: ok ? "ok" : "failed",
        output: res.output,
      });

      if (!ok && !step.continueOnError) {
        const errMsg =
          res.output || `Shell step "${step.id}" exited with code ${res.code}.`;
        const now = new Date().toISOString();
        store.updateRun(runId, {
          status: "failed",
          currentStepIndex: stepIndex,
          pendingApprovalId: null,
          vars,
          error: errMsg,
          updatedAt: now,
          completedAt: now,
        });
        return {
          runId,
          workflowId,
          name: workflow.name,
          status: "failed",
          ok: false,
          error: errMsg,
          steps: store.getStepResults(runId),
          artifacts: store.listArtifacts({ runId }),
        };
      }
      continue;
    }

    if (step.type === "agent") {
      const renderedPrompt = interpolateWorkflowTemplate(
        step.prompt,
        interpCtx,
      );
      try {
        const out = await agentExecutor(renderedPrompt, step.mode);
        vars[`step.${step.id}.output`] = out;
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "agent",
          status: "ok",
          output: out,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "agent",
          status: "failed",
          output: msg,
        });
        if (!step.continueOnError) {
          const now = new Date().toISOString();
          store.updateRun(runId, {
            status: "failed",
            currentStepIndex: stepIndex,
            pendingApprovalId: null,
            vars,
            error: msg,
            updatedAt: now,
            completedAt: now,
          });
          return {
            runId,
            workflowId,
            name: workflow.name,
            status: "failed",
            ok: false,
            error: msg,
            steps: store.getStepResults(runId),
            artifacts: store.listArtifacts({ runId }),
          };
        }
      }
      continue;
    }

    if (step.type === "parallel") {
      const renderedTasks: ParallelTask[] = step.tasks.map((task) => ({
        kind: task.kind,
        query: interpolateWorkflowTemplate(task.query, interpCtx),
        ...(task.model ? { model: task.model } : {}),
      }));

      const parallelExecutor =
        deps.runParallel ??
        createDefaultParallelExecutor({
          cwd: effectiveCwd,
          actor: effectiveActor,
          yolo: deps.yolo,
          config: deps.config,
          bootstrapFn: deps.bootstrapFn,
          askApproval: deps.askApproval,
          runAgent: deps.runAgent,
          maxConcurrency: step.maxConcurrency,
        });

      try {
        const out = await parallelExecutor(renderedTasks);
        vars[`step.${step.id}.output`] = out;
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "parallel",
          status: "ok",
          output: out,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "parallel",
          status: "failed",
          output: msg,
        });
        if (!step.continueOnError) {
          const now = new Date().toISOString();
          store.updateRun(runId, {
            status: "failed",
            currentStepIndex: stepIndex,
            pendingApprovalId: null,
            vars,
            error: msg,
            updatedAt: now,
            completedAt: now,
          });
          return {
            runId,
            workflowId,
            name: workflow.name,
            status: "failed",
            ok: false,
            error: msg,
            steps: store.getStepResults(runId),
            artifacts: store.listArtifacts({ runId }),
          };
        }
      }
      continue;
    }

    if (step.type === "approval") {
      const renderedPrompt = interpolateWorkflowTemplate(
        step.prompt,
        interpCtx,
      );
      const renderedTitle = step.title
        ? interpolateWorkflowTemplate(step.title, interpCtx)
        : `Workflow approval: ${workflow.name} / ${step.id}`;

      if (deps.askApproval) {
        const approved = await deps.askApproval(renderedPrompt);
        recordGovernanceEvent(
          {
            sessionId: runId,
            actor: effectiveActor,
            eventType: "approval",
            toolName: `workflow:${step.id}`,
            decision: approved ? "approved" : "rejected",
            metadata: {
              workflowId,
              workflowName: workflow.name,
              stepId: step.id,
            },
          },
          deps.ledgerDbPath,
        );
        if (!approved) {
          const rejectMsg = "Human approval rejected.";
          store.upsertStepResult(runId, stepIndex, {
            id: step.id,
            type: "approval",
            status: "rejected",
            output: rejectMsg,
          });
          const now = new Date().toISOString();
          store.updateRun(runId, {
            status: "rejected",
            currentStepIndex: stepIndex,
            pendingApprovalId: null,
            vars,
            error: rejectMsg,
            updatedAt: now,
            completedAt: now,
          });
          return {
            runId,
            workflowId,
            name: workflow.name,
            status: "rejected",
            ok: false,
            error: rejectMsg,
            steps: store.getStepResults(runId),
            artifacts: store.listArtifacts({ runId }),
          };
        }

        vars[`step.${step.id}.output`] = "Approved.";
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "approval",
          status: "ok",
          output: "Approved.",
        });
        continue;
      }

      const approval = store.approvals.enqueue({
        source: "workflow",
        runId,
        stepId: step.id,
        toolName: "workflow:approval",
        title: renderedTitle,
        prompt: renderedPrompt,
        payload: {
          workflowId,
          workflowName: workflow.name,
          stepId: step.id,
          stepIndex,
          stepType: "approval",
        },
      });

      recordGovernanceEvent(
        {
          sessionId: runId,
          actor: effectiveActor,
          eventType: "approval",
          toolName: `workflow:${step.id}`,
          decision: `pending:${approval.id}`,
          metadata: {
            approvalId: approval.id,
            workflowId,
            workflowName: workflow.name,
            stepId: step.id,
          },
        },
        deps.ledgerDbPath,
      );

      store.upsertStepResult(runId, stepIndex, {
        id: step.id,
        type: "approval",
        status: "awaiting_approval",
        approvalId: approval.id,
        output: `Awaiting approval (${approval.id}): ${renderedPrompt}`,
      });
      store.updateRun(runId, {
        status: "awaiting_approval",
        currentStepIndex: stepIndex,
        pendingApprovalId: approval.id,
        vars,
      });

      return {
        runId,
        workflowId,
        name: workflow.name,
        status: "awaiting_approval",
        ok: false,
        pendingApprovalId: approval.id,
        steps: store.getStepResults(runId),
        artifacts: store.listArtifacts({ runId }),
      };
    }

    if (step.type === "artifact") {
      const renderedTitle = interpolateWorkflowTemplate(step.title, interpCtx);
      const renderedContent = interpolateWorkflowTemplate(
        step.content,
        interpCtx,
      );
      try {
        const saved = store.saveArtifact({
          runId,
          stepId: step.id,
          workflowName: workflow.name,
          type: step.artifactType,
          title: renderedTitle,
          content: renderedContent,
          actor: effectiveActor,
          tags: step.tags ?? [],
        });
        const outputValue = saved.filePath ?? saved.id;
        vars[`step.${step.id}.output`] = outputValue;
        vars[`step.${step.id}.artifactId`] = saved.id;
        if (saved.filePath) {
          vars[`step.${step.id}.path`] = saved.filePath;
        }
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "artifact",
          status: "ok",
          output: outputValue,
          artifactId: saved.id,
          ...(saved.filePath ? { artifactPath: saved.filePath } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        store.upsertStepResult(runId, stepIndex, {
          id: step.id,
          type: "artifact",
          status: "failed",
          output: msg,
        });
        if (!step.continueOnError) {
          const now = new Date().toISOString();
          store.updateRun(runId, {
            status: "failed",
            currentStepIndex: stepIndex,
            pendingApprovalId: null,
            vars,
            error: msg,
            updatedAt: now,
            completedAt: now,
          });
          return {
            runId,
            workflowId,
            name: workflow.name,
            status: "failed",
            ok: false,
            error: msg,
            steps: store.getStepResults(runId),
            artifacts: store.listArtifacts({ runId }),
          };
        }
      }
    }
  }

  const now = new Date().toISOString();
  store.updateRun(runId, {
    status: "completed",
    currentStepIndex: workflow.steps.length,
    pendingApprovalId: null,
    vars,
    error: null,
    updatedAt: now,
    completedAt: now,
  });

  return {
    runId,
    workflowId,
    name: workflow.name,
    status: "completed",
    ok: true,
    steps: store.getStepResults(runId),
    artifacts: store.listArtifacts({ runId }),
  };
}

/**
 * Executes a declarative workflow with durable SQLite run/step checkpointing,
 * policy-governed shell steps, real Strands `bootstrap()` agent/parallel steps,
 * durable artifacts, and cross-process pausable `ApprovalInbox` checkpoints.
 */
export async function runWorkflow(
  workflow: WorkflowDefinition,
  deps: WorkflowExecutorDeps = {},
): Promise<WorkflowRunResult> {
  const effectiveCwd = deps.cwd ?? getCwd();
  const effectiveActor = deps.actor?.trim() || `workflow:${workflow.name}`;
  const ownsStore = !deps.store;
  const store =
    deps.store ??
    new WorkflowStore({
      dbPath: deps.dbPath ?? workflowsDbPath(effectiveCwd),
      cwd: effectiveCwd,
      ...(deps.ledgerDbPath ? { ledgerDbPath: deps.ledgerDbPath } : {}),
    });

  try {
    const vars: Record<string, string> = {
      ...(workflow.vars ?? {}),
      ...(deps.vars ?? {}),
    };
    const workflowId = deps.workflowId?.trim() || workflow.name;
    const run = store.createRun({
      ...(deps.runId ? { id: deps.runId } : {}),
      workflowId,
      definition: workflow,
      cwd: effectiveCwd,
      actor: effectiveActor,
      vars,
      status: "running",
      currentStepIndex: 0,
    });

    return await executeWorkflowSteps({
      store,
      runId: run.id,
      workflowId,
      workflow,
      startIndex: 0,
      vars,
      deps,
      effectiveCwd,
      effectiveActor,
    });
  } finally {
    if (ownsStore) {
      store.close();
    }
  }
}

/**
 * Deterministically resumes a paused `awaiting_approval` workflow run from
 * SQLite once its `ApprovalInbox` decision (`approved` or `rejected`) has been
 * recorded — even in a separate OS process or fresh `WorkflowStore` instance.
 */
export async function resumeWorkflowRun(
  runId: string,
  deps: ResumeWorkflowDeps = {},
): Promise<WorkflowRunResult> {
  const fallbackCwd = deps.cwd ?? getCwd();
  const ownsStore = !deps.store;
  const store =
    deps.store ??
    new WorkflowStore({
      dbPath: deps.dbPath ?? workflowsDbPath(fallbackCwd),
      cwd: fallbackCwd,
      ...(deps.ledgerDbPath ? { ledgerDbPath: deps.ledgerDbPath } : {}),
    });

  try {
    const details = store.getRunWithSteps(runId);
    if (!details) {
      throw new Error(`Workflow run "${runId}" not found.`);
    }

    const { run, steps: existingSteps } = details;
    if (
      run.status === "completed" ||
      run.status === "failed" ||
      run.status === "rejected"
    ) {
      return {
        runId: run.id,
        workflowId: run.workflowId,
        name: run.workflowName,
        status: run.status,
        ok: run.status === "completed",
        ...(run.error ? { error: run.error } : {}),
        steps: existingSteps,
        artifacts: store.listArtifacts({ runId: run.id }),
      };
    }

    const pausedStep = run.definition.steps[run.currentStepIndex];
    const approval = run.pendingApprovalId
      ? store.approvals.get(run.pendingApprovalId)
      : pausedStep
        ? store.approvals.findByRunAndStep(run.id, pausedStep.id)
        : null;

    if (run.status === "awaiting_approval") {
      if (!approval || approval.status === "pending") {
        return {
          runId: run.id,
          workflowId: run.workflowId,
          name: run.workflowName,
          status: "awaiting_approval",
          ok: false,
          ...(approval?.id
            ? { pendingApprovalId: approval.id }
            : run.pendingApprovalId
              ? { pendingApprovalId: run.pendingApprovalId }
              : {}),
          steps: existingSteps,
          artifacts: store.listArtifacts({ runId: run.id }),
        };
      }

      if (approval.status === "rejected") {
        const actorPart = approval.decidedBy ? ` by ${approval.decidedBy}` : "";
        const notePart = approval.decisionNote
          ? `: ${approval.decisionNote}`
          : "";
        const rejectMsg = `Approval rejected${actorPart}${notePart}`;

        if (pausedStep) {
          store.upsertStepResult(run.id, run.currentStepIndex, {
            id: pausedStep.id,
            type: pausedStep.type,
            status: "rejected",
            approvalId: approval.id,
            output: rejectMsg,
          });
        }
        const now = approval.decidedAt ?? new Date().toISOString();
        store.updateRun(run.id, {
          status: "rejected",
          pendingApprovalId: approval.id,
          error: rejectMsg,
          updatedAt: now,
          completedAt: now,
        });
        return {
          runId: run.id,
          workflowId: run.workflowId,
          name: run.workflowName,
          status: "rejected",
          ok: false,
          error: rejectMsg,
          steps: store.getStepResults(run.id),
          artifacts: store.listArtifacts({ runId: run.id }),
        };
      }
    }

    const effectiveCwd = deps.cwd ?? run.cwd;
    const effectiveActor =
      deps.actor?.trim() || run.actor || `workflow:${run.workflowName}`;
    const vars: Record<string, string> = {
      ...run.vars,
      ...(deps.vars ?? {}),
    };

    let nextStartIndex = run.currentStepIndex;
    const approvedShellStepIndices = new Set<number>();

    if (approval && approval.status === "approved" && pausedStep) {
      if (pausedStep.type === "approval") {
        const actorPart = approval.decidedBy ? ` by ${approval.decidedBy}` : "";
        const notePart = approval.decisionNote
          ? `: ${approval.decisionNote}`
          : "";
        const approvedOutput = `Approved${actorPart}${notePart}.`;
        vars[`step.${pausedStep.id}.output`] = approvedOutput;
        store.upsertStepResult(run.id, run.currentStepIndex, {
          id: pausedStep.id,
          type: "approval",
          status: "ok",
          approvalId: approval.id,
          output: approvedOutput,
        });
        nextStartIndex = run.currentStepIndex + 1;
      } else if (pausedStep.type === "shell") {
        approvedShellStepIndices.add(run.currentStepIndex);
        nextStartIndex = run.currentStepIndex;
      }
    }

    store.updateRun(run.id, {
      status: "running",
      currentStepIndex: nextStartIndex,
      pendingApprovalId: null,
      vars,
      error: null,
    });

    return await executeWorkflowSteps({
      store,
      runId: run.id,
      workflowId: run.workflowId,
      workflow: run.definition,
      startIndex: nextStartIndex,
      vars,
      deps,
      effectiveCwd,
      effectiveActor,
      approvedShellStepIndices,
    });
  } finally {
    if (ownsStore) {
      store.close();
    }
  }
}

/**
 * Convenience helper for Slack `@river`, Control Plane `/api/approvals/decide`,
 * and CLI `--resume`: records an approval decision in `ApprovalInbox` and
 * immediately resumes (or finalizes rejection of) the linked workflow run.
 */
export async function decideApprovalAndResume(
  approvalId: string,
  decision: ApprovalDecisionInput,
  options: DecideApprovalOptions & ResumeWorkflowDeps = {},
): Promise<{
  approval: ApprovalItem | null;
  run: WorkflowRunResult | null;
}> {
  const fallbackCwd = options.cwd ?? getCwd();
  const ownsStore = !options.store;
  const store =
    options.store ??
    new WorkflowStore({
      dbPath: options.dbPath ?? workflowsDbPath(fallbackCwd),
      cwd: fallbackCwd,
      ...(options.ledgerDbPath ? { ledgerDbPath: options.ledgerDbPath } : {}),
    });

  try {
    const decided = store.approvals.decide(approvalId, decision, {
      decidedBy: options.decidedBy,
      decisionNote: options.decisionNote,
      note: options.note,
      decidedAt: options.decidedAt,
    });
    if (!decided) {
      return { approval: null, run: null };
    }
    if (!decided.runId) {
      return { approval: decided, run: null };
    }
    const run = await resumeWorkflowRun(decided.runId, {
      ...options,
      store,
    });
    return { approval: decided, run };
  } finally {
    if (ownsStore) {
      store.close();
    }
  }
}
