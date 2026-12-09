import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ExecutionLedger } from "../src/core/governance/ledger.js";
import {
  generateTurnaroundReport,
  KPI_LEVERS,
  kpiDbPath,
  KpiStore,
  STANDARD_SAAS_KPIS,
  TurnaroundScorecardSchema,
} from "../src/core/kpi/index.js";

describe("Value-Creation & Margin Turnaround Scorecard (src/core/kpi)", () => {
  it("resolves default workspace KPI database path under .hooman/kpi.sqlite", () => {
    const resolved = kpiDbPath("/workspace/acme-saas");
    expect(resolved).toBe(
      join("/workspace/acme-saas", ".hooman", "kpi.sqlite"),
    );
  });

  it("records Day 1 baseline + Day 30 metrics across all 5 levers with correct directional math", () => {
    const store = new KpiStore(":memory:");
    try {
      const day1 = "2026-01-01T09:00:00.000Z";
      const day30 = "2026-01-31T09:00:00.000Z";

      const baselinePoints = store.recordBaseline([
        // Revenue & Churn
        { metricKey: "mrr_usd", value: 100_000, recordedAt: day1 },
        { metricKey: "net_revenue_retention_pct", value: 96, recordedAt: day1 },
        {
          metricKey: "failed_payment_recovery_pct",
          value: 28,
          recordedAt: day1,
        },
        { metricKey: "monthly_churn_pct", value: 5.5, recordedAt: day1 },
        // Acquisition
        { metricKey: "organic_clicks_30d", value: 18_000, recordedAt: day1 },
        { metricKey: "blended_roas", value: 2.1, recordedAt: day1 },
        { metricKey: "cpa_usd", value: 120, recordedAt: day1 },
        { metricKey: "signup_conversion_pct", value: 3.2, recordedAt: day1 },
        // Support
        { metricKey: "ticket_volume_30d", value: 2_400, recordedAt: day1 },
        { metricKey: "ai_ticket_deflection_pct", value: 0, recordedAt: day1 },
        { metricKey: "cost_per_ticket_usd", value: 12.5, recordedAt: day1 },
        { metricKey: "first_response_minutes", value: 48, recordedAt: day1 },
        // Engineering
        { metricKey: "prs_merged_per_week", value: 14, recordedAt: day1 },
        { metricKey: "ci_pass_rate_pct", value: 94, recordedAt: day1 },
        { metricKey: "sentry_errors_7d", value: 310, recordedAt: day1 },
        // AI ROI
        { metricKey: "ai_spend_30d_usd", value: 1_200, recordedAt: day1 },
        { metricKey: "hours_saved_30d", value: 0, recordedAt: day1 },
        {
          metricKey: "estimated_margin_impact_usd",
          value: 0,
          recordedAt: day1,
        },
      ]);

      expect(baselinePoints).toHaveLength(
        Object.keys(STANDARD_SAAS_KPIS).length,
      );
      expect(baselinePoints.every((point) => point.isBaseline)).toBe(true);

      // Day 30 observations: mix of improvements, regressions, and unchanged
      store.recordMetric({
        metricKey: "mrr_usd",
        value: 118_000,
        recordedAt: day30,
        source: "billing_sync",
      });
      store.recordMetric({
        metricKey: "net_revenue_retention_pct",
        value: 104.5,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "failed_payment_recovery_pct",
        value: 52,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "monthly_churn_pct",
        value: 3.3,
        recordedAt: day30,
      });

      store.recordMetric({
        metricKey: "organic_clicks_30d",
        value: 24_300,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "blended_roas",
        value: 2.1, // unchanged
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "cpa_usd",
        value: 138, // regressed (lower_is_better increased)
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "signup_conversion_pct",
        value: 4.1,
        recordedAt: day30,
      });

      store.recordMetric({
        metricKey: "ticket_volume_30d",
        value: 1_680,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "ai_ticket_deflection_pct",
        value: 46, // baseline was 0 -> pctChange null, improved true
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "cost_per_ticket_usd",
        value: 5.0,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "first_response_minutes",
        value: 9,
        recordedAt: day30,
      });

      store.recordMetric({
        metricKey: "prs_merged_per_week",
        value: 28,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "ci_pass_rate_pct",
        value: 91, // regressed (higher_is_better decreased)
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "sentry_errors_7d",
        value: 85,
        recordedAt: day30,
      });

      store.recordMetric({
        metricKey: "ai_spend_30d_usd",
        value: 800,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "hours_saved_30d",
        value: 210,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "estimated_margin_impact_usd",
        value: 28_000,
        recordedAt: day30,
      });

      // Custom organization metric
      store.recordMetric({
        metricKey: "enterprise_nps",
        lever: "support",
        label: "Enterprise NPS",
        unit: "score",
        direction: "higher_is_better",
        value: 41,
        isBaseline: true,
        recordedAt: day1,
      });
      store.recordMetric({
        metricKey: "enterprise_nps",
        lever: "support",
        label: "Enterprise NPS",
        unit: "score",
        direction: "higher_is_better",
        value: 58,
        recordedAt: day30,
      });

      // Custom metric without lever throws a clear error
      expect(() =>
        store.recordMetric({
          metricKey: "mystery_metric",
          value: 42,
        }),
      ).toThrow(/lever is required/i);

      // History ordering (newest first) and limit
      const mrrHistory = store.getHistory("mrr_usd");
      expect(mrrHistory).toHaveLength(2);
      expect(mrrHistory[0]?.value).toBe(118_000);
      expect(mrrHistory[0]?.isBaseline).toBe(false);
      expect(mrrHistory[1]?.value).toBe(100_000);
      expect(mrrHistory[1]?.isBaseline).toBe(true);
      expect(store.getHistory("mrr_usd", 1)).toHaveLength(1);

      const scorecard = store.computeScorecard({
        orgName: "Northstar Cloud",
        now: new Date(day30),
      });

      // Validate strict Zod schema compliance
      expect(() => TurnaroundScorecardSchema.parse(scorecard)).not.toThrow();
      expect(scorecard.levers.map((l) => l.lever)).toEqual([...KPI_LEVERS]);

      const byKey = new Map(
        scorecard.levers.flatMap((l) => l.metrics.map((m) => [m.metricKey, m])),
      );

      // higher_is_better improvements
      const mrr = byKey.get("mrr_usd");
      expect(mrr?.delta).toBe(18_000);
      expect(mrr?.pctChange).toBe(18);
      expect(mrr?.improved).toBe(true);
      expect(mrr?.regressed).toBe(false);

      const deflection = byKey.get("ai_ticket_deflection_pct");
      expect(deflection?.delta).toBe(46);
      expect(deflection?.pctChange).toBeNull();
      expect(deflection?.improved).toBe(true);
      expect(deflection?.regressed).toBe(false);

      const prs = byKey.get("prs_merged_per_week");
      expect(prs?.delta).toBe(14);
      expect(prs?.pctChange).toBe(100);
      expect(prs?.improved).toBe(true);

      // lower_is_better improvements
      const churn = byKey.get("monthly_churn_pct");
      expect(churn?.delta).toBe(-2.2);
      expect(churn?.pctChange).toBe(-40);
      expect(churn?.improved).toBe(true);
      expect(churn?.regressed).toBe(false);

      const costPerTicket = byKey.get("cost_per_ticket_usd");
      expect(costPerTicket?.delta).toBe(-7.5);
      expect(costPerTicket?.pctChange).toBe(-60);
      expect(costPerTicket?.improved).toBe(true);

      const sentry = byKey.get("sentry_errors_7d");
      expect(sentry?.delta).toBe(-225);
      expect(sentry?.improved).toBe(true);

      // Regressions in both directions
      const cpa = byKey.get("cpa_usd");
      expect(cpa?.delta).toBe(18);
      expect(cpa?.pctChange).toBe(15);
      expect(cpa?.improved).toBe(false);
      expect(cpa?.regressed).toBe(true);

      const ciPass = byKey.get("ci_pass_rate_pct");
      expect(ciPass?.delta).toBe(-3);
      expect(ciPass?.improved).toBe(false);
      expect(ciPass?.regressed).toBe(true);

      // Unchanged metric
      const roas = byKey.get("blended_roas");
      expect(roas?.delta).toBe(0);
      expect(roas?.improved).toBe(false);
      expect(roas?.regressed).toBe(false);

      // Custom metric included under support
      const nps = byKey.get("enterprise_nps");
      expect(nps?.lever).toBe("support");
      expect(nps?.delta).toBe(17);
      expect(nps?.improved).toBe(true);

      // Aggregate counts: 19 tracked = 16 improved, 2 regressed, 1 unchanged
      expect(scorecard.totals).toEqual({
        trackedCount: 19,
        improvedCount: 16,
        regressedCount: 2,
        unchangedCount: 1,
      });

      // Manual ai_spend_30d_usd + estimated_margin_impact_usd ROI
      expect(scorecard.aiRoi.aiSpendUsd).toBe(800);
      expect(scorecard.aiRoi.estimatedMarginImpactUsd).toBe(28_000);
      expect(scorecard.aiRoi.roiMultiple).toBe(35);
    } finally {
      store.close();
    }
  });

  it("joins live ExecutionLedger spend & telemetry into ai_roi and computes roiMultiple", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "hooman-kpi-test-"));
    const ledgerPath = join(tmpDir, "ledger.sqlite");
    const kpiPath = join(tmpDir, "kpi.sqlite");

    try {
      const now = new Date("2026-02-15T12:00:00.000Z");
      const withinWindow = "2026-02-10T10:00:00.000Z";
      const outsideWindow = "2025-12-01T10:00:00.000Z";

      const ledger = new ExecutionLedger(ledgerPath);
      try {
        ledger.record({
          eventType: "turn_start",
          actor: "ops-agent",
          timestamp: withinWindow,
        });
        ledger.record({
          eventType: "tool_call",
          toolName: "read_file",
          actor: "ops-agent",
          timestamp: withinWindow,
        });
        ledger.record({
          eventType: "tool_call",
          toolName: "web_search",
          actor: "ops-agent",
          timestamp: withinWindow,
        });
        ledger.record({
          eventType: "policy_deny",
          toolName: "shell",
          decision: "deny",
          actor: "ops-agent",
          timestamp: withinWindow,
        });
        ledger.record({
          eventType: "hook_block",
          toolName: "write_file",
          decision: "block",
          actor: "ops-agent",
          timestamp: withinWindow,
        });
        ledger.record({
          eventType: "usage",
          inputTokens: 120_000,
          outputTokens: 40_000,
          costUsd: 275.5,
          timestamp: withinWindow,
        });
        ledger.record({
          eventType: "usage",
          inputTokens: 80_000,
          outputTokens: 20_000,
          costUsd: 124.5,
          timestamp: withinWindow,
        });
        // Stale event outside 30-day window must be ignored
        ledger.record({
          eventType: "usage",
          inputTokens: 999_999,
          outputTokens: 999_999,
          costUsd: 9_999.0,
          timestamp: outsideWindow,
        });
      } finally {
        ledger.close();
      }

      const store = new KpiStore(kpiPath);
      try {
        // Baseline spend was $650; live ledger spend is $400 -> improved!
        store.recordBaseline([
          {
            metricKey: "ai_spend_30d_usd",
            value: 650,
            recordedAt: "2026-01-16T00:00:00.000Z",
          },
          {
            metricKey: "hours_saved_30d",
            value: 20,
            recordedAt: "2026-01-16T00:00:00.000Z",
          },
        ]);
        store.recordMetric({
          metricKey: "hours_saved_30d",
          value: 160,
          recordedAt: "2026-02-15T08:00:00.000Z",
        });

        // No explicit estimated_margin_impact_usd -> derives from hours_saved_30d * hourlyRateUsd ($100)
        const scorecardFromPath = store.computeScorecard({
          orgName: "Apex Metrics",
          ledgerDb: ledgerPath,
          periodDays: 30,
          hourlyRateUsd: 100,
          now,
        });

        expect(scorecardFromPath.aiRoi.ledger.available).toBe(true);
        expect(scorecardFromPath.aiRoi.ledger.totalSpendUsd).toBe(400);
        expect(scorecardFromPath.aiRoi.ledger.turnCount).toBe(1);
        expect(scorecardFromPath.aiRoi.ledger.toolCallCount).toBe(2);
        expect(scorecardFromPath.aiRoi.ledger.policyDenyCount).toBe(1);
        expect(scorecardFromPath.aiRoi.ledger.hookBlockCount).toBe(1);
        expect(scorecardFromPath.aiRoi.ledger.denialCount).toBe(2);
        expect(scorecardFromPath.aiRoi.ledger.inputTokens).toBe(200_000);
        expect(scorecardFromPath.aiRoi.ledger.outputTokens).toBe(60_000);

        expect(scorecardFromPath.aiRoi.aiSpendUsd).toBe(400);
        expect(scorecardFromPath.aiRoi.hoursSaved).toBe(160);
        expect(scorecardFromPath.aiRoi.hoursSavedValueUsd).toBe(16_000);
        expect(scorecardFromPath.aiRoi.estimatedMarginImpactUsd).toBe(16_000);
        expect(scorecardFromPath.aiRoi.roiMultiple).toBe(40);

        const aiLever = scorecardFromPath.levers.find(
          (l) => l.lever === "ai_roi",
        );
        const spendRow = aiLever?.metrics.find(
          (m) => m.metricKey === "ai_spend_30d_usd",
        );
        expect(spendRow?.source).toBe("execution_ledger");
        expect(spendRow?.baselineValue).toBe(650);
        expect(spendRow?.currentValue).toBe(400);
        expect(spendRow?.delta).toBe(-250);
        expect(spendRow?.improved).toBe(true);

        // Missing ledger file path must NOT create a new sqlite file
        const missingPath = join(tmpDir, "non-existent-ledger.sqlite");
        const scorecardMissingLedger = store.computeScorecard({
          orgName: "Apex Metrics",
          ledgerDb: missingPath,
          now,
        });
        expect(scorecardMissingLedger.aiRoi.ledger.available).toBe(false);
        expect(existsSync(missingPath)).toBe(false);
      } finally {
        store.close();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles in-memory ExecutionLedger with zero spend (roiMultiple = null)", () => {
    const store = new KpiStore(":memory:");
    const ledger = new ExecutionLedger(":memory:");
    try {
      store.recordMetric({
        metricKey: "estimated_margin_impact_usd",
        value: 5_000,
      });

      const scorecard = store.computeScorecard({
        orgName: "Zero Spend Co",
        ledgerDb: ledger,
      });

      expect(scorecard.aiRoi.ledger.available).toBe(true);
      expect(scorecard.aiRoi.aiSpendUsd).toBe(0);
      expect(scorecard.aiRoi.roiMultiple).toBeNull();
    } finally {
      store.close();
      ledger.close();
    }
  });

  it("generates a crisp Board/LP Markdown Turnaround Report with all 5 levers, ledger telemetry, and active jobs", () => {
    const store = new KpiStore(":memory:");
    const ledger = new ExecutionLedger(":memory:");
    try {
      const now = new Date("2026-03-01T15:00:00.000Z");
      const day1 = "2026-01-30T00:00:00.000Z";
      const day30 = "2026-03-01T12:00:00.000Z";

      store.recordBaseline([
        { metricKey: "mrr_usd", value: 250_000, recordedAt: day1 },
        { metricKey: "monthly_churn_pct", value: 4.8, recordedAt: day1 },
        { metricKey: "cpa_usd", value: 95, recordedAt: day1 },
        { metricKey: "cost_per_ticket_usd", value: 14, recordedAt: day1 },
        { metricKey: "sentry_errors_7d", value: 190, recordedAt: day1 },
        { metricKey: "hours_saved_30d", value: 10, recordedAt: day1 },
      ]);

      store.recordMetric({
        metricKey: "mrr_usd",
        value: 287_500,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "monthly_churn_pct",
        value: 3.1,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "cpa_usd",
        value: 110,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "cost_per_ticket_usd",
        value: 6.5,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "sentry_errors_7d",
        value: 62,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "hours_saved_30d",
        value: 320,
        recordedAt: day30,
      });
      store.recordMetric({
        metricKey: "estimated_margin_impact_usd",
        value: 45_000,
        recordedAt: day30,
      });

      ledger.record({
        eventType: "turn_start",
        timestamp: day30,
      });
      ledger.record({
        eventType: "tool_call",
        toolName: "grep",
        timestamp: day30,
      });
      ledger.record({
        eventType: "usage",
        inputTokens: 500_000,
        outputTokens: 150_000,
        costUsd: 1_500,
        timestamp: day30,
      });

      const { scorecard, markdown } = generateTurnaroundReport({
        kpiStore: store,
        orgName: "Meridian Software Group",
        ledgerDb: ledger,
        periodDays: 30,
        hourlyRateUsd: 85,
        now,
        activeJobsSummary: [
          {
            id: "dunning-sweep",
            name: "Failed Payment Dunning Sweep",
            schedule: "0 */6 * * *",
            status: "active",
            runsCount: 120,
            lastRunAt: day30,
            summary: "Recovered 44 failed invoices (+$11,200 MRR)",
          },
          {
            id: "triage-bot",
            name: "Tier-1 Support Triage",
            schedule: "*/15 * * * *",
            status: "active",
            runsCount: 2_880,
            lastRunAt: day30,
            summary: "48% autonomous resolution rate",
          },
        ],
      });

      expect(scorecard.aiRoi.roiMultiple).toBe(30);
      expect(markdown).toContain(
        "# Value-Creation & Margin Turnaround Report — Meridian Software Group",
      );
      expect(markdown).toContain("## Executive Summary");
      expect(markdown).toContain("$1,500.00");
      expect(markdown).toContain("$45,000.00");
      expect(markdown).toContain("**30.00x**");
      expect(markdown).toContain("### Live AI Execution Ledger Telemetry");
      expect(markdown).toContain("## Lever-by-Lever Performance");
      expect(markdown).toContain("### 1. Revenue & Churn");
      expect(markdown).toContain("### 2. Acquisition & Growth");
      expect(markdown).toContain("### 3. Customer Support");
      expect(markdown).toContain("### 4. Engineering Velocity & Quality");
      expect(markdown).toContain("### 5. AI Operations & ROI");
      expect(markdown).toContain("▲ Improved");
      expect(markdown).toContain("▼ Regressed");
      expect(markdown).toContain("## Active Autonomous Jobs");
      expect(markdown).toContain("Failed Payment Dunning Sweep");
      expect(markdown).toContain("Tier-1 Support Triage");

      // Also supports plain markdown string for activeJobsSummary
      const stringReport = generateTurnaroundReport({
        kpiStore: store,
        orgName: "Meridian Software Group",
        now,
        activeJobsSummary: "- Daily Margin Audit (`0 7 * * *`) — healthy",
      });
      expect(stringReport.markdown).toContain("## Active Autonomous Jobs");
      expect(stringReport.markdown).toContain(
        "- Daily Margin Audit (`0 7 * * *`) — healthy",
      );
    } finally {
      store.close();
      ledger.close();
    }
  });
});
