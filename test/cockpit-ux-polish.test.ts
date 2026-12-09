import { describe, expect, it } from "vitest";
import {
  renderConsoleHtml,
  renderConsoleManifest,
  renderConsoleSvgIcon,
} from "../src/console/ui.js";

function extractScriptHelpers(html: string): {
  renderMarkdown: (md: string) => string;
  formatStatusLabel: (status: string) => string;
  formatModeLabel: (mode: string) => string;
  formatMetricOptionLabel: (kpi: {
    metricKey: string;
    label: string;
    unit: string;
  }) => string;
  formatUsd: (amount: number) => string;
} {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  expect(scripts.length).toBe(1);
  const scriptBody = scripts[0]![1]!;
  // Must parse cleanly via Function constructor
  expect(() => new Function(scriptBody)).not.toThrow();
  const factory = new Function(
    `${scriptBody}\nreturn { renderMarkdown, formatStatusLabel, formatModeLabel, formatMetricOptionLabel, formatUsd };`,
  );
  return factory() as {
    renderMarkdown: (md: string) => string;
    formatStatusLabel: (status: string) => string;
    formatModeLabel: (mode: string) => string;
    formatMetricOptionLabel: (kpi: {
      metricKey: string;
      label: string;
      unit: string;
    }) => string;
    formatUsd: (amount: number) => string;
  };
}

describe("CEO Cockpit UX/UI redesign polish & contracts", () => {
  const html = renderConsoleHtml();

  it("preserves all required HTML contracts and API routes", () => {
    expect(html).toContain("<title>Hooman CEO Cockpit</title>");
    expect(html).toContain("First-run setup wizard");
    expect(html).toContain("Send digest");
    expect(html).toContain('data-tab="jobs"');
    expect(html).toContain("Jobs &amp; margin");
    expect(html).toContain("Export Board / LP report");
    expect(html).toContain("automations-graph-card");

    const requiredRoutes = [
      "/api/overview",
      "/api/chat",
      "/api/approvals",
      "/api/approvals/decide",
      "/api/jobs",
      "/api/jobs/tick",
      "/api/kpi/scorecard",
      "/api/kpi/record",
      "/api/kpi/report",
      "/api/chief-of-staff/morning-brief",
      "/api/chief-of-staff/meeting-writeback",
      "/api/chief-of-staff/deliver",
      "/api/knowledge",
      "/api/knowledge/graph",
      "/api/knowledge/flag",
      "/api/knowledge/correct",
      "/api/workflows",
      "/api/workflows/run",
      "/api/artifacts",
      "/api/connectors",
      "/api/connectors/configure",
      "/api/sync/status",
      "/api/sync/oauth/start",
      "/api/sync/run",
      "/api/automations/status",
      "/api/automations/compound-queue",
      "/api/setup/status",
      "/api/setup/save",
      "/api/auth/me",
      "/api/auth/login",
      "/api/auth/logout",
      "/api/governance",
    ];
    for (const route of requiredRoutes) {
      expect(html).toContain(route);
    }

    const manifest = JSON.parse(renderConsoleManifest()) as { name: string };
    expect(manifest.name).toBe("Hooman CEO Cockpit");
    expect(renderConsoleSvgIcon()).toContain("<svg");
  });

  it("ships Light & Dark theme tokens with exact Hooman brand palette and craft polish", () => {
    expect(html).toContain('[data-theme="light"]');
    expect(html).toContain('[data-theme="dark"]');
    expect(html).toContain("--primary: #0091cd");
    expect(html).toContain("--primary-btn: #0074a6");
    expect(html).toContain(".kpi-strip-3");
    expect(html).toContain(".field-span-2");
    expect(html).toContain("--secondary: #56a0d3");
    expect(html).toContain("--warning: #ecb731");
    expect(html).toContain("--error: #ee4c58");
    expect(html).toContain("--success: #8ec06c");
    expect(html).toContain("--info: #c4dff6");
    expect(html).toContain("--muted: #9ba5a8");
    expect(html).toContain("--sidebar-bg:");
    expect(html).toContain("::selection");
    expect(html).toContain(":focus-visible");
    expect(html).toContain("font-variant-numeric: tabular-nums");
    expect(html).toContain('id="btn-theme-toggle"');
    expect(html).toContain("hooman-theme");
  });

  it("uses calm left sidebar navigation, mobile drawer, command palette, and zero emoji icons", () => {
    expect(html).toContain('class="sidebar"');
    expect(html).toContain("width: 232px");
    expect(html).toContain("mobile-topbar");
    expect(html).toContain('id="cmd-palette"');
    expect(html).toContain("Workspace");
    expect(html).toContain("Settings");
    expect(html).toContain("Today");
    expect(html).toContain("Approvals");
    expect(html).toContain("Jobs &amp; margin");
    expect(html).toContain("Chief of staff");
    expect(html).toContain("Company brain");
    expect(html).toContain("Connections");
    expect(html).toContain("Playbooks");
    expect(html).toContain("Safety &amp; spend");
    expect(html).toContain("Load SaaS starter baseline");
    expect(html).toContain("Check progress now");

    // Verify no emoji pictographs are used anywhere in the Cockpit HTML
    const emojiRe = /\p{Extended_Pictographic}/u;
    expect(emojiRe.test(html)).toBe(false);
  });

  it("renders Markdown safely (XSS-escaped) with headings, emphasis, lists, blockquotes, code, and GFM tables", () => {
    const { renderMarkdown } = extractScriptHelpers(html);

    const md = [
      "# Executive Brief",
      "",
      "## Margin Summary",
      "",
      "Revenue grew **14%** with *zero* downtime using `hooman jobs`.",
      "",
      "> Confirmed by Finance leadership.",
      "",
      "- Recover failed Stripe payments",
      "- Automate tier-1 support",
      "",
      "1. Review approvals",
      "2. Export LP report",
      "",
      "| Lever | Baseline | Current |",
      "| --- | ---: | ---: |",
      "| MRR | $120,000 | $136,800 |",
      "",
      "```bash",
      "hooman jobs tick",
      "```",
      "",
      "---",
      "",
      "Safe link [Hooman](https://example.com) and blocked [XSS](javascript:alert(1)).",
      "<script>alert('xss')</script><img src=x onerror=alert(1)>",
    ].join("\n");

    const rendered = renderMarkdown(md);
    expect(rendered).toContain("<h1>Executive Brief</h1>");
    expect(rendered).toContain("<h2>Margin Summary</h2>");
    expect(rendered).toContain("<strong>14%</strong>");
    expect(rendered).toContain("<em>zero</em>");
    expect(rendered).toContain("<code>hooman jobs</code>");
    expect(rendered).toContain(
      "<blockquote>Confirmed by Finance leadership.</blockquote>",
    );
    expect(rendered).toContain("<ul><li>Recover failed Stripe payments</li>");
    expect(rendered).toContain("<ol><li>Review approvals</li>");
    expect(rendered).toContain('<table class="md-table">');
    expect(rendered).toContain("$136,800");
    expect(rendered).toContain("<pre><code>hooman jobs tick</code></pre>");
    expect(rendered).toContain("<hr />");
    expect(rendered).toContain('href="https://example.com"');

    // Strict XSS protection
    expect(rendered).not.toContain("<script>");
    expect(rendered).not.toContain("<img");
    expect(rendered).not.toContain("javascript:alert");
    expect(rendered).toContain("&lt;script&gt;alert");
  });

  it("maps internal snake_case statuses and modes to calm plain-English executive labels", () => {
    const {
      formatStatusLabel,
      formatModeLabel,
      formatMetricOptionLabel,
      formatUsd,
    } = extractScriptHelpers(html);

    expect(formatStatusLabel("waiting_approval")).toBe("Waiting for approval");
    expect(formatStatusLabel("waiting_schedule")).toBe("Scheduled");
    expect(formatStatusLabel("running")).toBe("In progress");
    expect(formatStatusLabel("completed")).toBe("Completed");
    expect(formatStatusLabel("failed")).toBe("Needs attention");
    expect(formatStatusLabel("queued")).toBe("Queued");
    expect(formatStatusLabel("allowed")).toBe("Approved");
    expect(formatStatusLabel("denied")).toBe("Denied");
    expect(formatStatusLabel("job:approval")).toBe("Job approval");

    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(40)).toBe("$40.00");
    expect(formatUsd(0.0025)).toBe("$0.0025");

    expect(formatModeLabel("agent")).toBe("Ask");
    expect(formatModeLabel("plan")).toBe("Plan");
    expect(formatModeLabel("review")).toBe("Review");
    expect(formatModeLabel("report-only")).toBe("Report only");

    expect(
      formatMetricOptionLabel({
        metricKey: "mrr_usd",
        label: "Monthly Recurring Revenue (MRR)",
        unit: "usd",
      }),
    ).toBe("Monthly Recurring Revenue (MRR) (USD)");
    expect(
      formatMetricOptionLabel({
        metricKey: "ai_ticket_deflection_pct",
        label: "AI Ticket Deflection Rate",
        unit: "pct",
      }),
    ).toBe("AI Ticket Deflection Rate (%)");
  });
});
