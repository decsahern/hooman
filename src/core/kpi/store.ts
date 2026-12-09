import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ExecutionLedger } from "../governance/ledger.js";
import { getCwd } from "../utils/cwd-context.js";
import { APP_FOLDER } from "../utils/paths.js";
import {
  getStandardKpi,
  KPI_LEVER_LABELS,
  KPI_LEVERS,
  KpiPointInputSchema,
  STANDARD_SAAS_KPIS,
  type KpiDeltaRow,
  type KpiDirection,
  type KpiLever,
  type KpiPoint,
  type KpiPointInput,
  type LedgerTelemetrySummary,
  type LeverSummary,
  type TurnaroundScorecard,
} from "./schema.js";

const DEFAULT_PERIOD_DAYS = 30;
const DEFAULT_HOURLY_RATE_USD = 75;
const LEDGER_QUERY_LIMIT = 1_000_000;

const STANDARD_KEY_ORDER = new Map<string, number>(
  Object.keys(STANDARD_SAAS_KPIS).map((key, index) => [key, index]),
);

/**
 * Default local SQLite path for workspace KPI tracking: `<cwd>/.hooman/kpi.sqlite`.
 */
export function kpiDbPath(cwd: string = getCwd()): string {
  return join(cwd, APP_FOLDER, "kpi.sqlite");
}

type RawKpiRow = {
  id: string;
  metric_key: string;
  lever: KpiLever;
  label: string;
  unit: string;
  direction: KpiDirection;
  value: number;
  is_baseline: number;
  source: string;
  recorded_at: string;
  notes: string | null;
};

function mapKpiRow(row: RawKpiRow): KpiPoint {
  return {
    id: row.id,
    metricKey: row.metric_key,
    lever: row.lever,
    label: row.label,
    unit: row.unit,
    direction: row.direction,
    value: row.value,
    isBaseline: row.is_baseline === 1,
    source: row.source,
    recordedAt: row.recorded_at,
    ...(row.notes ? { notes: row.notes } : {}),
  };
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function humanizeMetricKey(metricKey: string): string {
  return metricKey
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function evaluateDirection(
  delta: number | null,
  direction: KpiDirection,
): { improved: boolean; regressed: boolean } {
  if (delta === null || delta === 0) {
    return { improved: false, regressed: false };
  }
  if (direction === "higher_is_better") {
    return { improved: delta > 0, regressed: delta < 0 };
  }
  return { improved: delta < 0, regressed: delta > 0 };
}

function computeDeltaMetrics(
  baselineValue: number | null,
  currentValue: number,
  direction: KpiDirection,
): {
  delta: number | null;
  pctChange: number | null;
  improved: boolean;
  regressed: boolean;
} {
  if (baselineValue === null) {
    return {
      delta: null,
      pctChange: null,
      improved: false,
      regressed: false,
    };
  }
  const delta = roundTo(currentValue - baselineValue, 6);
  const pctChange =
    baselineValue !== 0
      ? roundTo(
          ((currentValue - baselineValue) / Math.abs(baselineValue)) * 100,
          2,
        )
      : null;
  const { improved, regressed } = evaluateDirection(delta, direction);
  return { delta, pctChange, improved, regressed };
}

function emptyLedgerSummary(
  periodDays: number,
  sinceIso: string,
): LedgerTelemetrySummary {
  return {
    available: false,
    periodDays,
    sinceIso,
    totalSpendUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    turnCount: 0,
    toolCallCount: 0,
    policyDenyCount: 0,
    hookBlockCount: 0,
    budgetHaltCount: 0,
    denialCount: 0,
    eventCount: 0,
  };
}

function readLedgerTelemetry(
  ledgerDb: string | ExecutionLedger | undefined,
  periodDays: number,
  sinceIso: string,
): LedgerTelemetrySummary {
  if (!ledgerDb) {
    return emptyLedgerSummary(periodDays, sinceIso);
  }

  let ledger: ExecutionLedger;
  let shouldClose = false;

  if (typeof ledgerDb === "string") {
    if (ledgerDb !== ":memory:" && !existsSync(ledgerDb)) {
      return emptyLedgerSummary(periodDays, sinceIso);
    }
    ledger = new ExecutionLedger(ledgerDb);
    shouldClose = true;
  } else {
    ledger = ledgerDb;
  }

  try {
    const events = ledger.query({ sinceIso, limit: LEDGER_QUERY_LIMIT });
    let totalSpendUsd = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let turnCount = 0;
    let toolCallCount = 0;
    let policyDenyCount = 0;
    let hookBlockCount = 0;
    let budgetHaltCount = 0;

    for (const event of events) {
      totalSpendUsd += event.costUsd;
      inputTokens += event.inputTokens;
      outputTokens += event.outputTokens;
      switch (event.eventType) {
        case "turn_start":
          turnCount += 1;
          break;
        case "tool_call":
          toolCallCount += 1;
          break;
        case "policy_deny":
          policyDenyCount += 1;
          break;
        case "hook_block":
          hookBlockCount += 1;
          break;
        case "budget_halt":
          budgetHaltCount += 1;
          break;
        default:
          break;
      }
    }

    return {
      available: true,
      periodDays,
      sinceIso,
      totalSpendUsd: roundTo(Math.max(0, totalSpendUsd), 6),
      inputTokens,
      outputTokens,
      turnCount,
      toolCallCount,
      policyDenyCount,
      hookBlockCount,
      budgetHaltCount,
      denialCount: policyDenyCount + hookBlockCount,
      eventCount: events.length,
    };
  } finally {
    if (shouldClose) {
      ledger.close();
    }
  }
}

export type ComputeScorecardOptions = {
  orgName?: string;
  ledgerDb?: string | ExecutionLedger;
  periodDays?: number;
  hourlyRateUsd?: number;
  now?: Date;
};

/**
 * Local-first SQLite KPI & value-creation scorecard store backed by Node 24 `node:sqlite`.
 */
export class KpiStore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  public constructor(dbPath: string = kpiDbPath()) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kpi_points (
        id TEXT PRIMARY KEY,
        metric_key TEXT NOT NULL,
        lever TEXT NOT NULL,
        label TEXT NOT NULL,
        unit TEXT NOT NULL,
        direction TEXT NOT NULL,
        value REAL NOT NULL,
        is_baseline INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'manual',
        recorded_at TEXT NOT NULL,
        notes TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_kpi_metric_recorded
        ON kpi_points(metric_key, recorded_at);
      CREATE INDEX IF NOT EXISTS idx_kpi_lever_recorded
        ON kpi_points(lever, recorded_at);
    `);
  }

  public close(): void {
    this.db.close();
  }

  public recordMetric(input: KpiPointInput): KpiPoint {
    const parsed = KpiPointInputSchema.parse(input);
    const std = getStandardKpi(parsed.metricKey);

    const lever = parsed.lever ?? std?.lever;
    if (!lever) {
      throw new Error(
        `Unknown metric key "${parsed.metricKey}": lever is required for custom metrics.`,
      );
    }

    const label =
      parsed.label ?? std?.label ?? humanizeMetricKey(parsed.metricKey);
    const unit = parsed.unit ?? std?.unit ?? "count";
    const direction = parsed.direction ?? std?.direction ?? "higher_is_better";
    const isBaseline = parsed.isBaseline ?? false;
    const source = parsed.source ?? (isBaseline ? "baseline" : "manual");
    const recordedAt = parsed.recordedAt ?? new Date().toISOString();
    const id = randomUUID();

    this.db
      .prepare(
        `INSERT INTO kpi_points (
           id, metric_key, lever, label, unit, direction,
           value, is_baseline, source, recorded_at, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        parsed.metricKey,
        lever,
        label,
        unit,
        direction,
        parsed.value,
        isBaseline ? 1 : 0,
        source,
        recordedAt,
        parsed.notes ?? null,
      );

    return {
      id,
      metricKey: parsed.metricKey,
      lever,
      label,
      unit,
      direction,
      value: parsed.value,
      isBaseline,
      source,
      recordedAt,
      ...(parsed.notes ? { notes: parsed.notes } : {}),
    };
  }

  public recordBaseline(metrics: readonly KpiPointInput[]): KpiPoint[] {
    if (metrics.length === 0) {
      return [];
    }

    const inserted: KpiPoint[] = [];
    this.db.exec("BEGIN");
    try {
      for (const metric of metrics) {
        inserted.push(
          this.recordMetric({
            ...metric,
            isBaseline: true,
            source: metric.source ?? "baseline",
          }),
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return inserted;
  }

  public getHistory(metricKey: string, limit = 100): KpiPoint[] {
    const safeLimit = Math.max(1, Math.floor(limit));
    const rows = this.db
      .prepare(
        `SELECT *
           FROM kpi_points
          WHERE metric_key = ?
          ORDER BY recorded_at DESC, rowid DESC
          LIMIT ?`,
      )
      .all(metricKey, safeLimit) as RawKpiRow[];

    return rows.map(mapKpiRow);
  }

  public listTrackedMetricKeys(): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT metric_key FROM kpi_points ORDER BY metric_key ASC`,
      )
      .all() as Array<{ metric_key: string }>;
    return rows.map((row) => row.metric_key);
  }

  public computeScorecard(
    options: ComputeScorecardOptions = {},
  ): TurnaroundScorecard {
    const now = options.now ?? new Date();
    const generatedAt = now.toISOString();
    const orgName = options.orgName?.trim() || "Organization";
    const periodDays = Math.max(
      1,
      Math.floor(options.periodDays ?? DEFAULT_PERIOD_DAYS),
    );
    const hourlyRateUsd =
      options.hourlyRateUsd !== undefined && options.hourlyRateUsd > 0
        ? options.hourlyRateUsd
        : DEFAULT_HOURLY_RATE_USD;
    const sinceIso = new Date(
      now.getTime() - periodDays * 86_400_000,
    ).toISOString();

    const rows = this.db
      .prepare(
        `SELECT *
           FROM kpi_points
          ORDER BY recorded_at ASC, rowid ASC`,
      )
      .all() as RawKpiRow[];

    const byMetric = new Map<string, KpiPoint[]>();
    for (const raw of rows) {
      const point = mapKpiRow(raw);
      const list = byMetric.get(point.metricKey);
      if (list) {
        list.push(point);
      } else {
        byMetric.set(point.metricKey, [point]);
      }
    }

    const deltaRows = new Map<string, KpiDeltaRow>();
    for (const [metricKey, points] of byMetric.entries()) {
      const latest = points[points.length - 1];
      if (!latest) {
        continue;
      }

      let baseline: KpiPoint | null = null;
      for (let i = points.length - 1; i >= 0; i -= 1) {
        const candidate = points[i];
        if (candidate?.isBaseline) {
          baseline = candidate;
          break;
        }
      }
      if (!baseline && points.length >= 2) {
        baseline = points[0] ?? null;
      }

      const baselineValue = baseline ? baseline.value : null;
      const baselineRecordedAt = baseline ? baseline.recordedAt : null;
      const { delta, pctChange, improved, regressed } = computeDeltaMetrics(
        baselineValue,
        latest.value,
        latest.direction,
      );

      deltaRows.set(metricKey, {
        metricKey,
        lever: latest.lever,
        label: latest.label,
        unit: latest.unit,
        direction: latest.direction,
        baselineValue,
        baselineRecordedAt,
        currentValue: latest.value,
        currentRecordedAt: latest.recordedAt,
        delta,
        pctChange,
        improved,
        regressed,
        source: latest.source,
        sampleCount: points.length,
        ...(latest.notes ? { notes: latest.notes } : {}),
      });
    }

    const ledger = readLedgerTelemetry(options.ledgerDb, periodDays, sinceIso);
    if (ledger.available) {
      const spendDef = STANDARD_SAAS_KPIS.ai_spend_30d_usd;
      const existingSpend = deltaRows.get(spendDef.metricKey);
      const baselineValue = existingSpend ? existingSpend.baselineValue : null;
      const baselineRecordedAt = existingSpend
        ? existingSpend.baselineRecordedAt
        : null;
      const { delta, pctChange, improved, regressed } = computeDeltaMetrics(
        baselineValue,
        ledger.totalSpendUsd,
        existingSpend?.direction ?? spendDef.direction,
      );

      deltaRows.set(spendDef.metricKey, {
        metricKey: spendDef.metricKey,
        lever: existingSpend?.lever ?? spendDef.lever,
        label: existingSpend?.label ?? spendDef.label,
        unit: existingSpend?.unit ?? spendDef.unit,
        direction: existingSpend?.direction ?? spendDef.direction,
        baselineValue,
        baselineRecordedAt,
        currentValue: ledger.totalSpendUsd,
        currentRecordedAt: generatedAt,
        delta,
        pctChange,
        improved,
        regressed,
        source: "execution_ledger",
        sampleCount: (existingSpend?.sampleCount ?? 0) + ledger.eventCount,
        ...(existingSpend?.notes ? { notes: existingSpend.notes } : {}),
      });
    }

    const byLever = new Map<KpiLever, KpiDeltaRow[]>();
    for (const lever of KPI_LEVERS) {
      byLever.set(lever, []);
    }
    for (const row of deltaRows.values()) {
      const bucket = byLever.get(row.lever);
      if (bucket) {
        bucket.push(row);
      }
    }

    const levers: LeverSummary[] = KPI_LEVERS.map((lever) => {
      const metrics = (byLever.get(lever) ?? []).sort((a, b) => {
        const orderA = STANDARD_KEY_ORDER.get(a.metricKey);
        const orderB = STANDARD_KEY_ORDER.get(b.metricKey);
        if (orderA !== undefined && orderB !== undefined) {
          return orderA - orderB;
        }
        if (orderA !== undefined) {
          return -1;
        }
        if (orderB !== undefined) {
          return 1;
        }
        return a.metricKey.localeCompare(b.metricKey);
      });

      let improvedCount = 0;
      let regressedCount = 0;
      let unchangedCount = 0;
      for (const metric of metrics) {
        if (metric.improved) {
          improvedCount += 1;
        } else if (metric.regressed) {
          regressedCount += 1;
        } else {
          unchangedCount += 1;
        }
      }

      return {
        lever,
        label: KPI_LEVER_LABELS[lever],
        metrics,
        trackedCount: metrics.length,
        improvedCount,
        regressedCount,
        unchangedCount,
      };
    });

    const totals = levers.reduce(
      (acc, lever) => {
        acc.trackedCount += lever.trackedCount;
        acc.improvedCount += lever.improvedCount;
        acc.regressedCount += lever.regressedCount;
        acc.unchangedCount += lever.unchangedCount;
        return acc;
      },
      {
        trackedCount: 0,
        improvedCount: 0,
        regressedCount: 0,
        unchangedCount: 0,
      },
    );

    const spendRow = deltaRows.get("ai_spend_30d_usd");
    const hoursRow = deltaRows.get("hours_saved_30d");
    const marginRow = deltaRows.get("estimated_margin_impact_usd");

    const aiSpendUsd = roundTo(
      Math.max(
        0,
        ledger.available ? ledger.totalSpendUsd : (spendRow?.currentValue ?? 0),
      ),
      6,
    );
    const hoursSaved = roundTo(Math.max(0, hoursRow?.currentValue ?? 0), 2);
    const hoursSavedValueUsd = roundTo(hoursSaved * hourlyRateUsd, 2);
    const estimatedMarginImpactUsd = roundTo(
      marginRow !== undefined ? marginRow.currentValue : hoursSavedValueUsd,
      2,
    );
    const roiMultiple =
      aiSpendUsd > 0 ? roundTo(estimatedMarginImpactUsd / aiSpendUsd, 2) : null;

    return {
      orgName,
      generatedAt,
      periodDays,
      hourlyRateUsd,
      levers,
      totals,
      aiRoi: {
        aiSpendUsd,
        hoursSaved,
        hoursSavedValueUsd,
        estimatedMarginImpactUsd,
        roiMultiple,
        ledger,
      },
    };
  }
}
