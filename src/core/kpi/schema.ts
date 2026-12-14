import { z } from "zod";

export const KPI_LEVERS = [
  "revenue_churn",
  "acquisition",
  "operations_support",
  "engineering_velocity",
  "ai_roi",
] as const;

export const KpiLeverSchema = z.enum(KPI_LEVERS);
export type KpiLever = z.infer<typeof KpiLeverSchema>;

const KPI_LEVER_ALIASES: Readonly<Record<string, KpiLever>> = {
  revenue_churn: "revenue_churn",
  revenue: "revenue_churn",
  churn: "revenue_churn",
  acquisition: "acquisition",
  growth: "acquisition",
  operations_support: "operations_support",
  support: "operations_support",
  operations: "operations_support",
  engineering_velocity: "engineering_velocity",
  engineering: "engineering_velocity",
  ai_roi: "ai_roi",
  roi: "ai_roi",
};

/**
 * Normalizes canonical 5-lever names as well as pack aliases (`"support"` ->
 * `"operations_support"`, `"engineering"` -> `"engineering_velocity"`).
 */
export function normalizeKpiLever(raw: string): KpiLever | undefined {
  const key = raw.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KPI_LEVER_ALIASES, key)) {
    return KPI_LEVER_ALIASES[key];
  }
  return undefined;
}

export const KpiLeverInputSchema = z
  .string()
  .trim()
  .min(1)
  .transform((val, ctx): KpiLever => {
    const normalized = normalizeKpiLever(val);
    if (!normalized) {
      ctx.addIssue({
        code: "custom",
        message: `Invalid KPI lever "${val}". Expected one of: ${KPI_LEVERS.join(", ")}.`,
      });
      return z.NEVER;
    }
    return normalized;
  });

export const KPI_LEVER_LABELS: Readonly<Record<KpiLever, string>> = {
  revenue_churn: "Revenue & churn",
  acquisition: "Acquisition & growth",
  operations_support: "Operations & support",
  engineering_velocity: "Engineering velocity",
  ai_roi: "AI operations & ROI",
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
  // 1. Revenue & Churn
  mrr_usd: {
    metricKey: "mrr_usd",
    lever: "revenue_churn",
    label: "Monthly recurring revenue (MRR)",
    unit: "usd",
    direction: "higher_is_better",
    description: "Total recurring monthly subscription revenue in USD.",
  },
  net_revenue_retention_pct: {
    metricKey: "net_revenue_retention_pct",
    lever: "revenue_churn",
    label: "Net revenue retention (NRR)",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of recurring revenue retained from existing customers including expansion and contraction.",
  },
  failed_payment_recovery_pct: {
    metricKey: "failed_payment_recovery_pct",
    lever: "revenue_churn",
    label: "Failed payment recovery rate",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of involuntary failed subscription charges successfully recovered via dunning.",
  },
  monthly_churn_pct: {
    metricKey: "monthly_churn_pct",
    lever: "revenue_churn",
    label: "Monthly churn rate",
    unit: "pct",
    direction: "lower_is_better",
    description:
      "Percentage of customers or recurring revenue churned per month.",
  },

  // 2. Acquisition & Growth
  organic_clicks_30d: {
    metricKey: "organic_clicks_30d",
    lever: "acquisition",
    label: "Organic search clicks (30d)",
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
    label: "Cost per acquisition (CPA)",
    unit: "usd",
    direction: "lower_is_better",
    description: "Blended acquisition cost per new paying customer in USD.",
  },
  signup_conversion_pct: {
    metricKey: "signup_conversion_pct",
    lever: "acquisition",
    label: "Signup conversion rate",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of qualified visitors or trials converting to active signups.",
  },

  // 3. Operations & Support
  ticket_volume_30d: {
    metricKey: "ticket_volume_30d",
    lever: "operations_support",
    label: "Support ticket volume (30d)",
    unit: "count",
    direction: "lower_is_better",
    description:
      "Total inbound customer support tickets over the trailing 30 days.",
  },
  ai_ticket_deflection_pct: {
    metricKey: "ai_ticket_deflection_pct",
    lever: "operations_support",
    label: "AI ticket deflection rate",
    unit: "pct",
    direction: "higher_is_better",
    description:
      "Percentage of inbound support inquiries resolved autonomously without human escalation.",
  },
  cost_per_ticket_usd: {
    metricKey: "cost_per_ticket_usd",
    lever: "operations_support",
    label: "Cost per support ticket",
    unit: "usd",
    direction: "lower_is_better",
    description: "Fully loaded unit cost per resolved support ticket in USD.",
  },
  first_response_minutes: {
    metricKey: "first_response_minutes",
    lever: "operations_support",
    label: "First response time",
    unit: "minutes",
    direction: "lower_is_better",
    description:
      "Median time in minutes from ticket creation to first response.",
  },

  // 4. Engineering Velocity
  prs_merged_per_week: {
    metricKey: "prs_merged_per_week",
    lever: "engineering_velocity",
    label: "PRs merged per week",
    unit: "count",
    direction: "higher_is_better",
    description: "Average pull requests merged to main per week.",
  },
  ci_pass_rate_pct: {
    metricKey: "ci_pass_rate_pct",
    lever: "engineering_velocity",
    label: "CI pass rate",
    unit: "pct",
    direction: "higher_is_better",
    description: "Percentage of CI pipeline runs passing on the main branch.",
  },
  sentry_errors_7d: {
    metricKey: "sentry_errors_7d",
    lever: "engineering_velocity",
    label: "Production errors (7d)",
    unit: "count",
    direction: "lower_is_better",
    description:
      "Total unhandled production error events recorded over the trailing 7 days.",
  },

  // 5. AI Operations & ROI
  ai_spend_30d_usd: {
    metricKey: "ai_spend_30d_usd",
    lever: "ai_roi",
    label: "AI compute spend (30d)",
    unit: "usd",
    direction: "lower_is_better",
    description:
      "Total LLM and autonomous agent compute spend over 30 days in USD.",
  },
  hours_saved_30d: {
    metricKey: "hours_saved_30d",
    lever: "ai_roi",
    label: "Team hours saved (30d)",
    unit: "hours",
    direction: "higher_is_better",
    description:
      "Estimated staff hours reclaimed over 30 days via autonomous workflows.",
  },
  estimated_margin_impact_usd: {
    metricKey: "estimated_margin_impact_usd",
    lever: "ai_roi",
    label: "Estimated margin impact (30d)",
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
  lever: KpiLeverInputSchema.optional(),
  label: z.string().trim().min(1).optional(),
  unit: z.string().trim().min(1).optional(),
  direction: KpiDirectionSchema.optional(),
  isBaseline: z.boolean().optional(),
  target90d: z.number().finite().nullable().optional(),
  source: z.string().trim().min(1).optional(),
  recordedAt: z.string().trim().min(1).optional(),
  notes: z.string().trim().min(1).optional(),
});

export type KpiPointInput = z.input<typeof KpiPointInputSchema>;

export const KpiPointSchema = z.object({
  id: z.string().min(1),
  metricKey: z.string().min(1),
  lever: KpiLeverSchema,
  label: z.string().min(1),
  unit: z.string().min(1),
  direction: KpiDirectionSchema,
  value: z.number().finite(),
  isBaseline: z.boolean(),
  target90d: z.number().finite().nullable(),
  source: z.string().min(1),
  recordedAt: z.string().min(1),
  notes: z.string().optional(),
});

export type KpiPoint = z.infer<typeof KpiPointSchema>;

export const BaselineTemplateMetricSchema = z.object({
  metricKey: z.string().trim().min(1),
  lever: KpiLeverInputSchema.optional(),
  label: z.string().trim().min(1).optional(),
  unit: z.string().trim().min(1).optional(),
  direction: KpiDirectionSchema.optional(),
  baselineValue: z.number().finite().nullable().optional(),
  value: z.number().finite().nullable().optional(),
  target90d: z.number().finite().nullable().optional(),
  source: z.string().trim().min(1).optional(),
  notes: z.string().trim().min(1).optional(),
});

export type BaselineTemplateMetric = z.input<
  typeof BaselineTemplateMetricSchema
>;

export const BaselineTemplateLeverBlockSchema = z.object({
  label: z.string().trim().min(1).optional(),
  owners: z.array(z.string().trim().min(1)).optional(),
  sources: z.array(z.string().trim().min(1)).optional(),
  metrics: z.array(BaselineTemplateMetricSchema),
});

/**
 * Supports both 5-lever grouped pack baseline templates (`kpi-baseline.template.json`,
 * e.g. `qrstuff-eng-pack` with `levers.support` / `levers.engineering` or canonical
 * `levers.operations_support` / `levers.engineering_velocity`) and flat `metrics` arrays.
 */
export const KpiBaselineDocumentSchema = z
  .object({
    version: z.number().int().positive().optional(),
    orgName: z.string().trim().min(1).optional(),
    framework: z.string().trim().min(1).optional(),
    baselineDate: z.string().trim().min(1).optional(),
    currency: z.string().trim().min(1).optional(),
    hourlyRateUsd: z.number().finite().positive().optional(),
    instructions: z.string().optional(),
    levers: z.record(z.string(), BaselineTemplateLeverBlockSchema).optional(),
    metrics: z.array(BaselineTemplateMetricSchema).optional(),
  })
  .refine(
    (doc) =>
      (doc.levers !== undefined && Object.keys(doc.levers).length > 0) ||
      (doc.metrics !== undefined && doc.metrics.length > 0),
    {
      message:
        'Baseline document must contain at least one entry in "levers" or "metrics".',
    },
  );

export type KpiBaselineDocument = z.input<typeof KpiBaselineDocumentSchema>;

export type KpiWorkspaceMetadata = {
  orgName?: string;
  framework?: string;
  currency?: string;
  hourlyRateUsd?: number;
  baselineDate?: string;
  updatedAt?: string;
};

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
  target90d: z.number().finite().nullable(),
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
  netValueUsd: z.number().finite(),
  roiMultiple: z.number().finite().nullable(),
  ledger: LedgerTelemetrySummarySchema,
});

export type AiRoiSummary = z.infer<typeof AiRoiSummarySchema>;

export const TurnaroundScorecardSchema = z.object({
  orgName: z.string().min(1),
  framework: z.string().optional(),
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
