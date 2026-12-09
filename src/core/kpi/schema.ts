import { z } from "zod";

export const KPI_LEVERS = [
  "revenue_churn",
  "acquisition",
  "support",
  "engineering",
  "ai_roi",
] as const;

export const KpiLeverSchema = z.enum(KPI_LEVERS);
export type KpiLever = z.infer<typeof KpiLeverSchema>;

export const KPI_LEVER_LABELS: Readonly<Record<KpiLever, string>> = {
  revenue_churn: "Revenue & Churn",
  acquisition: "Acquisition & Growth",
  support: "Customer Support",
  engineering: "Engineering Velocity & Quality",
  ai_roi: "AI Operations & ROI",
};

export const KPI_DIRECTIONS = ["higher_is_better", "lower_is_better"] as const;

export const KpiDirectionSchema = z.enum(KPI_DIRECTIONS);
export type KpiDirection = z.infer<typeof KpiDirectionSchema>;

export const StandardKpiDefinitionSchema = z.object({
  metricKey: z.string().trim().min(1),
  lever: KpiLeverSchema,
  label: z.string().trim().min(1),
  unit: z.string().trim().min(1),
  direction: KpiDirectionSchema,
  description: z.string().trim().min(1),
});

export type StandardKpiDefinition = z.infer<typeof StandardKpiDefinitionSchema>;

/**
 * Standard SaaS / SME value-creation KPI catalog organized across the
 * five operational turnaround levers.
 */
export const STANDARD_SAAS_KPIS = {
  // Revenue & Churn
  mrr_usd: {
    metricKey: "mrr_usd",
    lever: "revenue_churn",
    label: "Monthly Recurring Revenue (MRR)",
    unit: "usd",
    direction: "higher_is_better",
    description: "Total recurring monthly subscription revenue in USD.",
  },
  net_revenue_retention_pct: {
    metricKey: "net_revenue_retention_pct",
    lever: "revenue_churn",
    label: "Net Revenue Retention (NRR)",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of recurring revenue retained from existing customers including expansion and contraction.",
  },
  failed_payment_recovery_pct: {
    metricKey: "failed_payment_recovery_pct",
    lever: "revenue_churn",
    label: "Failed Payment Recovery Rate",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of involuntary failed subscription charges successfully recovered via dunning.",
  },
  monthly_churn_pct: {
    metricKey: "monthly_churn_pct",
    lever: "revenue_churn",
    label: "Monthly Churn Rate",
    unit: "pct",
    direction: "lower_is_better",
    description:
      "Percentage of customers or recurring revenue churned per month.",
  },

  // Acquisition
  organic_clicks_30d: {
    metricKey: "organic_clicks_30d",
    lever: "acquisition",
    label: "Organic Search Clicks (30d)",
    unit: "count",
    direction: "higher_is_better",
    description:
      "Total organic search clicks acquired over the trailing 30 days.",
  },
  blended_roas: {
    metricKey: "blended_roas",
    lever: "acquisition",
    label: "Blended ROAS",
    unit: "ratio",
    direction: "higher_is_better",
    description: "Blended return on ad spend across paid acquisition channels.",
  },
  cpa_usd: {
    metricKey: "cpa_usd",
    lever: "acquisition",
    label: "Cost Per Acquisition (CPA)",
    unit: "usd",
    direction: "lower_is_better",
    description: "Blended acquisition cost per new paying customer in USD.",
  },
  signup_conversion_pct: {
    metricKey: "signup_conversion_pct",
    lever: "acquisition",
    label: "Signup Conversion Rate",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of qualified visitors or trials converting to active signups.",
  },

  // Support
  ticket_volume_30d: {
    metricKey: "ticket_volume_30d",
    lever: "support",
    label: "Support Ticket Volume (30d)",
    unit: "count",
    direction: "lower_is_better",
    description:
      "Total inbound customer support tickets over the trailing 30 days.",
  },
  ai_ticket_deflection_pct: {
    metricKey: "ai_ticket_deflection_pct",
    lever: "support",
    label: "AI Ticket Deflection Rate",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of inbound support inquiries resolved autonomously without human escalation.",
  },
  cost_per_ticket_usd: {
    metricKey: "cost_per_ticket_usd",
    lever: "support",
    label: "Cost Per Support Ticket",
    unit: "usd",
    direction: "lower_is_better",
    description: "Fully loaded unit cost per resolved support ticket in USD.",
  },
  first_response_minutes: {
    metricKey: "first_response_minutes",
    lever: "support",
    label: "First Response Time",
    unit: "minutes",
    direction: "lower_is_better",
    description:
      "Median time in minutes from ticket creation to first response.",
  },

  // Engineering
  prs_merged_per_week: {
    metricKey: "prs_merged_per_week",
    lever: "engineering",
    label: "PRs Merged Per Week",
    unit: "count",
    direction: "higher_is_better",
    description: "Average pull requests merged to main per week.",
  },
  ci_pass_rate_pct: {
    metricKey: "ci_pass_rate_pct",
    lever: "engineering",
    label: "CI Pass Rate",
    unit: "pct",
    direction: "higher_is_better",
    description: "Percentage of CI pipeline runs passing on the main branch.",
  },
  sentry_errors_7d: {
    metricKey: "sentry_errors_7d",
    lever: "engineering",
    label: "Production Errors (7d)",
    unit: "count",
    direction: "lower_is_better",
    description:
      "Total unhandled production error events recorded over the trailing 7 days.",
  },

  // AI ROI
  ai_spend_30d_usd: {
    metricKey: "ai_spend_30d_usd",
    lever: "ai_roi",
    label: "AI Compute Spend (30d)",
    unit: "usd",
    direction: "lower_is_better",
    description:
      "Total LLM and autonomous agent compute spend over 30 days in USD.",
  },
  hours_saved_30d: {
    metricKey: "hours_saved_30d",
    lever: "ai_roi",
    label: "Team Hours Saved (30d)",
    unit: "hours",
    direction: "higher_is_better",
    description:
      "Estimated staff hours reclaimed over 30 days via autonomous workflows.",
  },
  estimated_margin_impact_usd: {
    metricKey: "estimated_margin_impact_usd",
    lever: "ai_roi",
    label: "Estimated Margin Impact (30d)",
    unit: "usd",
    direction: "higher_is_better",
    description:
      "Estimated monthly EBITDA / gross margin contribution from operational improvements in USD.",
  },
} as const satisfies Record<string, StandardKpiDefinition>;

export type StandardKpiKey = keyof typeof STANDARD_SAAS_KPIS;

export function getStandardKpi(
  metricKey: string,
): StandardKpiDefinition | undefined {
  if (Object.prototype.hasOwnProperty.call(STANDARD_SAAS_KPIS, metricKey)) {
    return STANDARD_SAAS_KPIS[metricKey as StandardKpiKey];
  }
  return undefined;
}

export const KpiPointInputSchema = z.object({
  metricKey: z.string().trim().min(1),
  value: z.number().finite(),
  lever: KpiLeverSchema.optional(),
  label: z.string().trim().min(1).optional(),
  unit: z.string().trim().min(1).optional(),
  direction: KpiDirectionSchema.optional(),
  isBaseline: z.boolean().optional(),
  source: z.string().trim().min(1).optional(),
  recordedAt: z.string().trim().min(1).optional(),
  notes: z.string().trim().min(1).optional(),
});

export type KpiPointInput = z.infer<typeof KpiPointInputSchema>;

export const KpiPointSchema = z.object({
  id: z.string().min(1),
  metricKey: z.string().min(1),
  lever: KpiLeverSchema,
  label: z.string().min(1),
  unit: z.string().min(1),
  direction: KpiDirectionSchema,
  value: z.number().finite(),
  isBaseline: z.boolean(),
  source: z.string().min(1),
  recordedAt: z.string().min(1),
  notes: z.string().optional(),
});

export type KpiPoint = z.infer<typeof KpiPointSchema>;

export const KpiDeltaRowSchema = z.object({
  metricKey: z.string().min(1),
  lever: KpiLeverSchema,
  label: z.string().min(1),
  unit: z.string().min(1),
  direction: KpiDirectionSchema,
  baselineValue: z.number().finite().nullable(),
  baselineRecordedAt: z.string().nullable(),
  currentValue: z.number().finite(),
  currentRecordedAt: z.string().min(1),
  delta: z.number().finite().nullable(),
  pctChange: z.number().finite().nullable(),
  improved: z.boolean(),
  regressed: z.boolean(),
  source: z.string().min(1),
  sampleCount: z.number().int().nonnegative(),
  notes: z.string().optional(),
});

export type KpiDeltaRow = z.infer<typeof KpiDeltaRowSchema>;

export const LeverSummarySchema = z.object({
  lever: KpiLeverSchema,
  label: z.string().min(1),
  metrics: z.array(KpiDeltaRowSchema),
  trackedCount: z.number().int().nonnegative(),
  improvedCount: z.number().int().nonnegative(),
  regressedCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
});

export type LeverSummary = z.infer<typeof LeverSummarySchema>;

export const LedgerTelemetrySummarySchema = z.object({
  available: z.boolean(),
  periodDays: z.number().int().positive(),
  sinceIso: z.string().min(1),
  totalSpendUsd: z.number().finite().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  turnCount: z.number().int().nonnegative(),
  toolCallCount: z.number().int().nonnegative(),
  policyDenyCount: z.number().int().nonnegative(),
  hookBlockCount: z.number().int().nonnegative(),
  budgetHaltCount: z.number().int().nonnegative(),
  denialCount: z.number().int().nonnegative(),
  eventCount: z.number().int().nonnegative(),
});

export type LedgerTelemetrySummary = z.infer<
  typeof LedgerTelemetrySummarySchema
>;

export const AiRoiSummarySchema = z.object({
  aiSpendUsd: z.number().finite().nonnegative(),
  hoursSaved: z.number().finite().nonnegative(),
  hoursSavedValueUsd: z.number().finite().nonnegative(),
  estimatedMarginImpactUsd: z.number().finite(),
  roiMultiple: z.number().finite().nullable(),
  ledger: LedgerTelemetrySummarySchema,
});

export type AiRoiSummary = z.infer<typeof AiRoiSummarySchema>;

export const TurnaroundScorecardSchema = z.object({
  orgName: z.string().min(1),
  generatedAt: z.string().min(1),
  periodDays: z.number().int().positive(),
  hourlyRateUsd: z.number().finite().positive(),
  levers: z.array(LeverSummarySchema),
  totals: z.object({
    trackedCount: z.number().int().nonnegative(),
    improvedCount: z.number().int().nonnegative(),
    regressedCount: z.number().int().nonnegative(),
    unchangedCount: z.number().int().nonnegative(),
  }),
  aiRoi: AiRoiSummarySchema,
});

export type TurnaroundScorecard = z.infer<typeof TurnaroundScorecardSchema>;
