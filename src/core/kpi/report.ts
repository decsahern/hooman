import type { ExecutionLedger } from "../governance/ledger.js";
import type {
  KpiDeltaRow,
  KpiDirection,
  TurnaroundScorecard,
} from "./schema.js";
import type { KpiStore } from "./store.js";

export type ActiveJobSummaryItem = {
  id?: string;
  name: string;
  schedule?: string;
  status?: string;
  lastRunAt?: string;
  runsCount?: number;
  summary?: string;
};

export type ActiveJobsSummaryInput = string | readonly ActiveJobSummaryItem[];

export type GenerateTurnaroundReportOptions = {
  kpiStore: KpiStore;
  orgName: string;
  ledgerDb?: string | ExecutionLedger;
  periodDays?: number;
  hourlyRateUsd?: number;
  activeJobsSummary?: ActiveJobsSummaryInput;
  now?: Date;
};

export type TurnaroundReportResult = {
  scorecard: TurnaroundScorecard;
  markdown: string;
};

const USD_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const NUMBER_FORMATTER = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

const INTEGER_FORMATTER = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function formatMetricValue(value: number, unit: string): string {
  switch (unit) {
    case "usd":
      return USD_FORMATTER.format(value);
    case "pct":
      return `${NUMBER_FORMATTER.format(value)}%`;
    case "ratio":
      return `${value.toFixed(2)}x`;
    case "minutes":
      return `${NUMBER_FORMATTER.format(value)} min`;
    case "hours":
      return `${NUMBER_FORMATTER.format(value)} hrs`;
    case "count":
      return NUMBER_FORMATTER.format(value);
    default:
      return `${NUMBER_FORMATTER.format(value)} ${unit}`;
  }
}

function formatSignedDelta(row: KpiDeltaRow): string {
  if (row.delta === null) {
    return "—";
  }
  const sign = row.delta > 0 ? "+" : row.delta < 0 ? "-" : "";
  const absFormatted = formatMetricValue(Math.abs(row.delta), row.unit);
  const absDisplay =
    row.unit === "pct"
      ? `${NUMBER_FORMATTER.format(Math.abs(row.delta))} pp`
      : absFormatted;

  if (row.pctChange !== null) {
    const pctSign = row.pctChange > 0 ? "+" : "";
    return `${sign}${absDisplay} (${pctSign}${row.pctChange.toFixed(1)}%)`;
  }
  return `${sign}${absDisplay}`;
}

function formatDirection(direction: KpiDirection): string {
  return direction === "higher_is_better" ? "↑ Higher" : "↓ Lower";
}

function formatStatus(row: KpiDeltaRow): string {
  if (row.improved) {
    return "▲ Improved";
  }
  if (row.regressed) {
    return "▼ Regressed";
  }
  if (row.delta === 0) {
    return "— Unchanged";
  }
  if (row.source === "execution_ledger") {
    return "• Live (no baseline)";
  }
  return "• Baseline pending";
}

function renderActiveJobsSection(
  activeJobsSummary: ActiveJobsSummaryInput | undefined,
): string[] {
  if (!activeJobsSummary) {
    return [];
  }

  if (typeof activeJobsSummary === "string") {
    const trimmed = activeJobsSummary.trim();
    if (!trimmed) {
      return [];
    }
    return ["## Active Autonomous Jobs", "", trimmed, ""];
  }

  if (activeJobsSummary.length === 0) {
    return [];
  }

  const lines: string[] = [
    "## Active Autonomous Jobs",
    "",
    "| Job | Schedule | Status | Runs | Last Run | Notes |",
    "| --- | --- | --- | ---: | --- | --- |",
  ];

  for (const job of activeJobsSummary) {
    const label = job.id ? `${job.name} (\`${job.id}\`)` : job.name;
    lines.push(
      `| ${escapeCell(label)} | ${escapeCell(job.schedule ?? "—")} | ${escapeCell(job.status ?? "active")} | ${job.runsCount !== undefined ? INTEGER_FORMATTER.format(job.runsCount) : "—"} | ${escapeCell(job.lastRunAt ?? "—")} | ${escapeCell(job.summary ?? "—")} |`,
    );
  }

  lines.push("");
  return lines;
}

/**
 * Computes the current turnaround scorecard and formats a board/LP-ready
 * Markdown Value-Creation & Margin Turnaround Report.
 */
export function generateTurnaroundReport(
  options: GenerateTurnaroundReportOptions,
): TurnaroundReportResult {
  const scorecard = options.kpiStore.computeScorecard({
    orgName: options.orgName,
    ledgerDb: options.ledgerDb,
    periodDays: options.periodDays,
    hourlyRateUsd: options.hourlyRateUsd,
    now: options.now,
  });

  const { aiRoi, totals, levers } = scorecard;
  const roiDisplay =
    aiRoi.roiMultiple !== null
      ? `${aiRoi.roiMultiple.toFixed(2)}x`
      : "N/A (no AI spend recorded)";

  const lines: string[] = [
    `# Value-Creation & Margin Turnaround Report — ${scorecard.orgName}`,
    "",
    `> **Generated:** ${scorecard.generatedAt} | **Window:** Trailing ${scorecard.periodDays} days | **Blended Labor Rate:** ${USD_FORMATTER.format(scorecard.hourlyRateUsd)}/hr`,
    "",
    "## Executive Summary",
    "",
    "| Headline Metric | Value |",
    "| --- | ---: |",
    `| Reporting Period | Last ${scorecard.periodDays} days |`,
    `| Total AI Spend (${scorecard.periodDays}d) | ${USD_FORMATTER.format(aiRoi.aiSpendUsd)} |`,
    `| Estimated Margin Impact (${scorecard.periodDays}d) | ${USD_FORMATTER.format(aiRoi.estimatedMarginImpactUsd)} |`,
    `| Team Hours Saved (${scorecard.periodDays}d) | ${NUMBER_FORMATTER.format(aiRoi.hoursSaved)} hrs (${USD_FORMATTER.format(aiRoi.hoursSavedValueUsd)} implied value) |`,
    `| AI ROI Multiple | **${roiDisplay}** |`,
    `| KPIs Tracked | ${INTEGER_FORMATTER.format(totals.trackedCount)} |`,
    `| KPIs Improved | ▲ ${INTEGER_FORMATTER.format(totals.improvedCount)} |`,
    `| KPIs Regressed | ▼ ${INTEGER_FORMATTER.format(totals.regressedCount)} |`,
    `| KPIs Unchanged / Baseline Pending | ${INTEGER_FORMATTER.format(totals.unchangedCount)} |`,
    "",
    "### Turnaround Lever Overview",
    "",
    "| Lever | Tracked | Improved | Regressed | Unchanged |",
    "| --- | ---: | ---: | ---: | ---: |",
  ];

  for (const lever of levers) {
    lines.push(
      `| ${escapeCell(lever.label)} | ${lever.trackedCount} | ▲ ${lever.improvedCount} | ▼ ${lever.regressedCount} | ${lever.unchangedCount} |`,
    );
  }
  lines.push("");

  if (aiRoi.ledger.available) {
    const l = aiRoi.ledger;
    lines.push(
      "### Live AI Execution Ledger Telemetry",
      "",
      `| Spend (${l.periodDays}d) | Turns | Tool Calls | Policy/Hook Denials | Budget Halts | Input Tokens | Output Tokens |`,
      "| ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      `| ${USD_FORMATTER.format(l.totalSpendUsd)} | ${INTEGER_FORMATTER.format(l.turnCount)} | ${INTEGER_FORMATTER.format(l.toolCallCount)} | ${INTEGER_FORMATTER.format(l.denialCount)} | ${INTEGER_FORMATTER.format(l.budgetHaltCount)} | ${INTEGER_FORMATTER.format(l.inputTokens)} | ${INTEGER_FORMATTER.format(l.outputTokens)} |`,
      "",
    );
  }

  lines.push("## Lever-by-Lever Performance", "");

  levers.forEach((lever, index) => {
    lines.push(
      `### ${index + 1}. ${lever.label} (${lever.improvedCount} improved, ${lever.regressedCount} regressed / ${lever.trackedCount} tracked)`,
      "",
    );

    if (lever.metrics.length === 0) {
      lines.push("_No metrics recorded for this lever yet._", "");
      return;
    }

    lines.push(
      "| Metric | Target | Baseline | Current | Delta | Status |",
      "| --- | --- | ---: | ---: | ---: | --- |",
    );

    for (const row of lever.metrics) {
      const baselineDisplay =
        row.baselineValue !== null
          ? formatMetricValue(row.baselineValue, row.unit)
          : "—";
      const currentDisplay = formatMetricValue(row.currentValue, row.unit);
      lines.push(
        `| ${escapeCell(row.label)} (\`${escapeCell(row.metricKey)}\`) | ${formatDirection(row.direction)} | ${baselineDisplay} | ${currentDisplay} | ${formatSignedDelta(row)} | ${formatStatus(row)} |`,
      );
    }

    lines.push("");
  });

  lines.push(...renderActiveJobsSection(options.activeJobsSummary));

  return {
    scorecard,
    markdown: lines.join("\n").trimEnd() + "\n",
  };
}
