import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import { registerControlPlaneCommands } from "../src/cli/control-plane-commands.js";
import {
  createControlPlaneServer,
  SESSION_COOKIE_NAME,
  type ApprovalControlAdapter,
  type ControlPlaneApprovalItem,
  type ControlPlaneServer,
  type SyncControlAdapter,
  type WorkflowControlAdapter,
} from "../src/control-plane/index.js";
import { ExecutionLedger } from "../src/core/governance/index.js";
import { KnowledgeStore } from "../src/core/knowledge/index.js";
import {
  KPI_LEVERS,
  KpiStore,
  type KpiBaselineDocument,
} from "../src/core/kpi/index.js";
import { installPack } from "../src/core/packs/index.js";

const tempDirs: string[] = [];
const activeServers: ControlPlaneServer[] = [];

function createTempWorkspace(prefix = "hooman-slice5-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  mkdirSync(join(dir, ".hooman"), { recursive: true });
  return dir;
}

function rawHttpGet(options: {
  port: number;
  path: string;
  headers?: Record<string, string>;
}): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: options.port,
        path: options.path,
        method: "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", rejectPromise);
    req.end();
  });
}

function buildQrStuffCompatibleBaseline(): KpiBaselineDocument {
  return {
    version: 1,
    orgName: "QRStuff / QRGC",
    framework: "Bending Spoons 5-Lever SaaS Turnaround",
    baselineDate: "YYYY-MM-DD",
    currency: "USD",
    hourlyRateUsd: 85,
    levers: {
      revenue_churn: {
        label: "Revenue & Churn",
        owners: ["finance-lead", "exec-owner"],
        sources: ["chargebee", "braintree"],
        metrics: [
          {
            metricKey: "mrr_usd",
            label: "Monthly Recurring Revenue (MRR)",
            unit: "usd",
            direction: "higher_is_better",
            baselineValue: 100_000,
            target90d: 125_000,
            source: "chargebee",
          },
          {
            metricKey: "monthly_churn_pct",
            label: "Monthly Churn Rate",
            unit: "pct",
            direction: "lower_is_better",
            baselineValue: 5.0,
            target90d: 3.0,
            source: "chargebee",
          },
        ],
      },
      acquisition: {
        label: "Acquisition & Growth",
        metrics: [
          {
            metricKey: "organic_clicks_30d",
            unit: "count",
            direction: "higher_is_better",
            baselineValue: 40_000,
            target90d: 55_000,
            source: "google-search-console",
          },
        ],
      },
      // Uses pack alias "support" -> normalized to "operations_support"
      support: {
        label: "Customer Support & Zendesk Deflection",
        metrics: [
          {
            metricKey: "ticket_volume_30d",
            unit: "count",
            direction: "lower_is_better",
            baselineValue: 1200,
            target90d: 800,
            source: "zendesk",
          },
          {
            metricKey: "ai_ticket_deflection_pct",
            unit: "pct",
            direction: "higher_is_better",
            baselineValue: 15,
            target90d: 45,
            source: "zendesk+river",
          },
        ],
      },
      // Uses pack alias "engineering" -> normalized to "engineering_velocity"
      engineering: {
        label: "Engineering Velocity & Quality",
        metrics: [
          {
            metricKey: "prs_merged_per_week",
            unit: "count",
            direction: "higher_is_better",
            baselineValue: 18,
            target90d: 30,
            source: "bitbucket",
          },
          {
            metricKey: "sentry_errors_7d",
            unit: "count",
            direction: "lower_is_better",
            baselineValue: 420,
            target90d: 100,
            source: "sentry",
          },
        ],
      },
      ai_roi: {
        label: "AI Operations & ROI",
        metrics: [
          {
            metricKey: "ai_spend_30d_usd",
            unit: "usd",
            direction: "lower_is_better",
            baselineValue: 250,
            target90d: null,
            source: "hooman-ledger",
          },
          {
            metricKey: "hours_saved_30d",
            unit: "hours",
            direction: "higher_is_better",
            baselineValue: 0,
            target90d: 120,
            source: "hooman-retro",
          },
          {
            metricKey: "estimated_margin_impact_usd",
            unit: "usd",
            direction: "higher_is_better",
            baselineValue: 0,
            target90d: 15_000,
            source: "hooman-kpi",
          },
        ],
      },
    },
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Slice 5: 5-Lever KpiStore & ExecutionLedger ROI Scorecard", () => {
  it("configures SQLite busy_timeout=5000, imports qrstuff-eng-pack 5-lever baselines, and computes snapshot deltas + ledger ROI", () => {
    const workDir = createTempWorkspace("hooman-kpi-");
    const kpiPath = join(workDir, ".hooman", "kpi.sqlite");
    const ledgerPath = join(workDir, ".hooman", "ledger.sqlite");

    const store = new KpiStore(kpiPath);
    try {
      expect(store.getBusyTimeoutMs()).toBe(5000);

      // 1. Verify compatibility with real sibling qrstuff-eng-pack template if present on disk
      const realPackTemplate =
        "D:\\Repositories\\qrstuff-eng-pack\\kpi-baseline.template.json";
      if (existsSync(realPackTemplate)) {
        const realImport = store.importBaseline(realPackTemplate);
        expect(realImport.orgName).toBe("QRStuff / QRGC");
        expect(realImport.hourlyRateUsd).toBe(85);
        expect(realImport.importedCount).toBe(18);
      }

      // 2. Import deterministic 5-lever baseline (replaces prior baselines idempotently)
      const imported = store.importBaseline(buildQrStuffCompatibleBaseline());
      expect(imported.importedCount).toBe(10);
      expect(imported.hourlyRateUsd).toBe(85);

      // Record post-baseline operational snapshots across levers
      store.recordSnapshot({ metricKey: "mrr_usd", value: 115_000 }); // +15% improvement
      store.recordSnapshot({ metricKey: "monthly_churn_pct", value: 3.5 }); // -30% lower_is_better improvement
      store.recordSnapshot({ metricKey: "ticket_volume_30d", value: 1350 }); // +12.5% lower_is_better regression
      store.recordSnapshot({ metricKey: "sentry_errors_7d", value: 140 }); // -66.67% lower_is_better improvement
      store.recordSnapshot({ metricKey: "hours_saved_30d", value: 100 }); // 100 hrs * $85/hr = $8,500 value

      // Record live AI compute spend in Slice 1 ExecutionLedger
      const ledger = new ExecutionLedger(ledgerPath);
      try {
        ledger.record({
          eventType: "turn_start",
          actor: "eng@qrstuff.com",
          inputTokens: 12_000,
          outputTokens: 3_000,
          costUsd: 50,
        });
        ledger.record({
          eventType: "tool_call",
          toolName: "shell",
          costUsd: 35,
        });
        ledger.record({
          eventType: "policy_deny",
          toolName: "shell",
          costUsd: 0,
        });
      } finally {
        ledger.close();
      }

      const scorecard = store.computeScorecard({ ledgerDb: ledgerPath });
      expect(scorecard.orgName).toBe("QRStuff / QRGC");
      expect(scorecard.hourlyRateUsd).toBe(85);
      expect(scorecard.levers.map((l) => l.lever)).toEqual([...KPI_LEVERS]);

      const revLever = scorecard.levers.find(
        (l) => l.lever === "revenue_churn",
      )!;
      const mrr = revLever.metrics.find((m) => m.metricKey === "mrr_usd")!;
      expect(mrr.baselineValue).toBe(100_000);
      expect(mrr.currentValue).toBe(115_000);
      expect(mrr.target90d).toBe(125_000);
      expect(mrr.delta).toBe(15_000);
      expect(mrr.pctChange).toBe(15);
      expect(mrr.improved).toBe(true);
      expect(mrr.regressed).toBe(false);

      const churn = revLever.metrics.find(
        (m) => m.metricKey === "monthly_churn_pct",
      )!;
      expect(churn.delta).toBe(-1.5);
      expect(churn.pctChange).toBe(-30);
      expect(churn.improved).toBe(true);

      const opsLever = scorecard.levers.find(
        (l) => l.lever === "operations_support",
      )!;
      const tickets = opsLever.metrics.find(
        (m) => m.metricKey === "ticket_volume_30d",
      )!;
      expect(tickets.improved).toBe(false);
      expect(tickets.regressed).toBe(true);

      const engLever = scorecard.levers.find(
        (l) => l.lever === "engineering_velocity",
      )!;
      const sentry = engLever.metrics.find(
        (m) => m.metricKey === "sentry_errors_7d",
      )!;
      expect(sentry.improved).toBe(true);

      // AI ROI math combining ExecutionLedger ($85 spend) vs 100h * $85/hr ($8,500) = 100x ROI
      expect(scorecard.aiRoi.aiSpendUsd).toBe(85);
      expect(scorecard.aiRoi.hoursSaved).toBe(100);
      expect(scorecard.aiRoi.hoursSavedValueUsd).toBe(8500);
      expect(scorecard.aiRoi.estimatedMarginImpactUsd).toBe(8500);
      expect(scorecard.aiRoi.netValueUsd).toBe(8415);
      expect(scorecard.aiRoi.roiMultiple).toBe(100);
      expect(scorecard.aiRoi.ledger.turnCount).toBe(1);
      expect(scorecard.aiRoi.ledger.toolCallCount).toBe(1);
      expect(scorecard.aiRoi.ledger.policyDenyCount).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("Slice 5: Hardened Executive Control Plane Security, RBAC/ACL & SSE", () => {
  it("enforces mandatory auth on 127.0.0.1, one-time /auth/bootstrap HttpOnly SameSite=Strict cookie exchange, DNS-rebinding Host checks, and Origin/Content-Type CSRF defenses", async () => {
    const workDir = createTempWorkspace("hooman-cp-sec-");
    const srv = createControlPlaneServer({
      cwd: workDir,
      orgName: 'Acme <script>alert("xss")</script>',
      host: "127.0.0.1",
      port: 0,
      knowledgeDb: join(workDir, ".hooman", "knowledge.sqlite"),
      ledgerDb: join(workDir, ".hooman", "ledger.sqlite"),
      kpiDb: join(workDir, ".hooman", "kpi.sqlite"),
    });
    activeServers.push(srv);
    const bound = await srv.start();
    const baseUrl = `http://127.0.0.1:${bound.port}`;

    // Auto-generated 256-bit cryptographic boot token (64 hex chars)
    expect(srv.bootToken).toMatch(/^[0-9a-f]{64}$/);
    expect(srv.auth.isAutoGeneratedToken).toBe(true);

    // 1. Strict CSP & XSS escaping on HTML shell + AGENTS.md brand tokens on /styles.css
    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-security-policy")).toContain(
      "default-src 'self'",
    );
    const htmlText = await htmlRes.text();
    expect(htmlText).not.toContain('<script>alert("xss")</script>');
    expect(htmlText).toContain(
      "Acme &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    const cssText = await cssRes.text();
    for (const hex of [
      "#0091cd",
      "#56a0d3",
      "#ecb731",
      "#ee4c58",
      "#8ec06c",
      "#c4dff6",
      "#9ba5a8",
    ]) {
      expect(cssText).toContain(hex);
    }
    expect(cssText).toContain("0.375rem");
    expect(cssText).not.toContain("9999px");

    // 2. Zero unauthenticated local-bypass on 127.0.0.1!
    const unauthOverview = await fetch(`${baseUrl}/api/overview`);
    expect(unauthOverview.status).toBe(401);

    const unauthScorecard = await fetch(`${baseUrl}/api/kpis/scorecard`);
    expect(unauthScorecard.status).toBe(401);

    const unauthEvents = await fetch(`${baseUrl}/api/events`);
    expect(unauthEvents.status).toBe(401);

    // 3. DNS-rebinding Host: evil.com rejection (403)
    const evilHostRes = await rawHttpGet({
      port: bound.port,
      path: "/api/overview",
      headers: {
        Host: "evil.com",
        Authorization: `Bearer ${srv.bootToken}`,
      },
    });
    expect(evilHostRes.status).toBe(403);

    const evilSubdomainHostRes = await rawHttpGet({
      port: bound.port,
      path: "/",
      headers: {
        Host: `127.0.0.1.evil.com:${bound.port}`,
      },
    });
    expect(evilSubdomainHostRes.status).toBe(403);

    // 4. One-time /auth/bootstrap?token=... exchange into HttpOnly; SameSite=Strict cookie
    const invalidBoot = await fetch(
      `${baseUrl}/auth/bootstrap?token=wrong-token`,
    );
    expect(invalidBoot.status).toBe(401);

    const firstBoot = await fetch(
      `${baseUrl}/auth/bootstrap?token=${srv.bootToken}`,
    );
    expect(firstBoot.status).toBe(200);
    const setCookie = firstBoot.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const sessionCookie = setCookie.split(";")[0]!;

    // Replay of the same token on /auth/bootstrap MUST fail (one-time exchange!)
    const replayBoot = await fetch(
      `${baseUrl}/auth/bootstrap?token=${srv.bootToken}`,
    );
    expect(replayBoot.status).toBe(401);

    // Authenticated GET using the session cookie succeeds
    const authedOverview = await fetch(`${baseUrl}/api/overview`, {
      headers: { Cookie: sessionCookie },
    });
    expect(authedOverview.status).toBe(200);

    // Authenticated GET using Authorization: Bearer <bootToken> also succeeds
    const bearerOverview = await fetch(`${baseUrl}/api/overview`, {
      headers: { Authorization: `Bearer ${srv.bootToken}` },
    });
    expect(bearerOverview.status).toBe(200);

    // 5. Cross-origin Origin & Sec-Fetch-Site & Content-Type: text/plain CSRF rejections
    const evilOriginPost = await fetch(`${baseUrl}/api/kpis/record`, {
      method: "POST",
      headers: {
        Cookie: sessionCookie,
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ metricKey: "mrr_usd", value: 999 }),
    });
    expect(evilOriginPost.status).toBe(403);

    const nullOriginPost = await fetch(`${baseUrl}/api/kpis/record`, {
      method: "POST",
      headers: {
        Cookie: sessionCookie,
        Origin: "null",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ metricKey: "mrr_usd", value: 999 }),
    });
    expect(nullOriginPost.status).toBe(403);

    const crossSiteFetchHeader = await fetch(`${baseUrl}/api/overview`, {
      headers: {
        Cookie: sessionCookie,
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(crossSiteFetchHeader.status).toBe(403);

    const secFetchNoneWithoutBearer = await fetch(
      `${baseUrl}/api/kpis/record`,
      {
        method: "POST",
        headers: {
          Cookie: sessionCookie,
          "Sec-Fetch-Site": "none",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ metricKey: "mrr_usd", value: 999 }),
      },
    );
    expect(secFetchNoneWithoutBearer.status).toBe(403);

    const secFetchNoneWithBearer = await fetch(`${baseUrl}/api/kpis/record`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${srv.bootToken}`,
        "Sec-Fetch-Site": "none",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ metricKey: "mrr_usd", value: 120_000 }),
    });
    expect(secFetchNoneWithBearer.status).toBe(200);

    // Drive-by browser no-cors text/plain CSRF rejected with 415
    const textPlainCsrf = await fetch(`${baseUrl}/api/kpis/record`, {
      method: "POST",
      headers: {
        Cookie: sessionCookie,
        Origin: baseUrl,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "text/plain",
      },
      body: JSON.stringify({ metricKey: "mrr_usd", value: 999 }),
    });
    expect(textPlainCsrf.status).toBe(415);

    // Valid same-origin JSON POST succeeds
    const validSameOriginPost = await fetch(
      `${baseUrl}/api/kpis/import-baseline`,
      {
        method: "POST",
        headers: {
          Cookie: sessionCookie,
          Origin: baseUrl,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildQrStuffCompatibleBaseline()),
      },
    );
    expect(validSameOriginPost.status).toBe(200);
    const importedJson = (await validSameOriginPost.json()) as {
      ok: boolean;
      importedCount: number;
    };
    expect(importedJson.ok).toBe(true);
    expect(importedJson.importedCount).toBe(10);
  });

  it("enforces RBAC and trusted KnowledgeViewerContext ACL isolation across /api/knowledge/* while ignoring client-supplied isAdmin", async () => {
    const workDir = createTempWorkspace("hooman-cp-acl-");
    mkdirSync(join(workDir, ".hooman", "org"), { recursive: true });
    writeFileSync(
      join(workDir, ".hooman", "org", "people.json"),
      JSON.stringify({
        members: [
          {
            id: "intern@acme.com",
            name: "Intern Viewer",
            role: "viewer",
            scopes: [],
          },
          {
            id: "ops@acme.com",
            name: "Ops Engineer",
            role: "operator",
            scopes: ["operator"],
          },
          {
            id: "ceo@acme.com",
            name: "CEO Admin",
            role: "admin",
            scopes: ["admin"],
            canApprove: true,
          },
        ],
      }),
    );

    const kPath = join(workDir, ".hooman", "knowledge.sqlite");
    const kb = new KnowledgeStore(kPath);
    let publicRecordId = "";
    let operatorRecordId = "";
    let restrictedExecId = "";
    try {
      const pub = kb.upsertRecord({
        type: "decision",
        title: "Public customer SLA",
        compiledTruth: "Standard enterprise SLA response target is 4 hours.",
        authority: "member",
        visibility: "org",
      });
      const opsOnly = kb.upsertRecord({
        type: "note",
        title: "Operator incident runbook",
        compiledTruth: "Restart worker pool via internal runbook.",
        authority: "member",
        visibility: "role",
        allowedRoles: ["operator"],
      });
      const restricted = kb.upsertRecord({
        type: "decision",
        title: "Confidential M&A valuation",
        compiledTruth: "Board acquisition ceiling is $42M.",
        authority: "owner",
        visibility: "restricted",
        allowedActors: ["ceo@acme.com"],
      });
      kb.linkRecords({
        fromId: pub.id,
        toId: restricted.id,
        relation: "related_to",
        evidence: "board-review",
      });
      publicRecordId = pub.id;
      operatorRecordId = opsOnly.id;
      restrictedExecId = restricted.id;
    } finally {
      kb.close();
    }

    const srv = createControlPlaneServer({
      cwd: workDir,
      host: "127.0.0.1",
      port: 0,
      knowledgeDb: kPath,
      ledgerDb: join(workDir, ".hooman", "ledger.sqlite"),
      kpiDb: join(workDir, ".hooman", "kpi.sqlite"),
    });
    activeServers.push(srv);
    const bound = await srv.start();
    const baseUrl = `http://127.0.0.1:${bound.port}`;

    // Mint role-scoped tokens resolved via .hooman/org/people.json
    const viewerToken = srv.auth.issueScopedToken({
      actor: "intern@acme.com",
    });
    const operatorToken = srv.auth.issueScopedToken({
      actor: "ops@acme.com",
    });

    // 1. Viewer search & graph isolation
    const viewerSearchRes = await fetch(`${baseUrl}/api/knowledge/search?q=`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(viewerSearchRes.status).toBe(200);
    const viewerSearch = (await viewerSearchRes.json()) as {
      hits: Array<{ record: { id: string; title: string } }>;
    };
    expect(viewerSearch.hits.map((h) => h.record.id)).toEqual([publicRecordId]);

    const viewerRestrictedEntity = await fetch(
      `${baseUrl}/api/knowledge/entity/${encodeURIComponent(restrictedExecId)}`,
      { headers: { Authorization: `Bearer ${viewerToken}` } },
    );
    expect(viewerRestrictedEntity.status).toBe(404);

    // Graph traversal for viewer must prune restricted neighbor edge!
    const viewerGraphRes = await fetch(
      `${baseUrl}/api/knowledge/graph?id=${encodeURIComponent(publicRecordId)}`,
      { headers: { Authorization: `Bearer ${viewerToken}` } },
    );
    const viewerGraph = (await viewerGraphRes.json()) as {
      nodes: Array<{ id: string }>;
      edges: unknown[];
    };
    expect(viewerGraph.nodes.map((n) => n.id)).toEqual([publicRecordId]);
    expect(viewerGraph.edges).toHaveLength(0);

    // 2. Viewer attempting POST /api/knowledge/correct with spoofed isAdmin: true MUST get 403!
    const viewerSpoofCorrect = await fetch(`${baseUrl}/api/knowledge/correct`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${viewerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        recordId: publicRecordId,
        correctedTruth: "Tampered by viewer",
        isAdmin: true,
        role: "admin",
        viewer: { isAdmin: true, role: "admin" },
      }),
    });
    expect(viewerSpoofCorrect.status).toBe(403);

    // 3. Operator sees org + role-scoped operator records, but NOT restricted CEO record
    const operatorSearchRes = await fetch(
      `${baseUrl}/api/knowledge/search?q=`,
      {
        headers: { Authorization: `Bearer ${operatorToken}` },
      },
    );
    const operatorSearch = (await operatorSearchRes.json()) as {
      hits: Array<{ record: { id: string } }>;
    };
    expect(operatorSearch.hits.map((h) => h.record.id).sort()).toEqual(
      [publicRecordId, operatorRecordId].sort(),
    );

    // Operator attempting to correct restricted owner record with spoofed isAdmin: true MUST get 403!
    const operatorSpoofRestricted = await fetch(
      `${baseUrl}/api/knowledge/correct`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operatorToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          recordId: restrictedExecId,
          correctedTruth: "Tampered ceiling",
          isAdmin: true,
          authority: "owner",
        }),
      },
    );
    expect(operatorSpoofRestricted.status).toBe(403);

    // Operator CAN correct member-level org record they have permission to edit
    const operatorValidCorrect = await fetch(
      `${baseUrl}/api/knowledge/correct`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operatorToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          recordId: publicRecordId,
          correctedTruth: "Standard enterprise SLA response target is 2 hours.",
        }),
      },
    );
    expect(operatorValidCorrect.status).toBe(200);
    const correctedPayload = (await operatorValidCorrect.json()) as {
      ok: boolean;
      record: { compiledTruth: string; authority: string };
    };
    expect(correctedPayload.ok).toBe(true);
    expect(correctedPayload.record.authority).toBe("member");

    // 4. Admin sees restricted record and can correct it
    const adminEntityRes = await fetch(
      `${baseUrl}/api/knowledge/entity/${encodeURIComponent(restrictedExecId)}`,
      { headers: { Authorization: `Bearer ${srv.bootToken}` } },
    );
    expect(adminEntityRes.status).toBe(200);
  });

  it("wires pluggable Approval/Workflow/Sync adapters, packs verification, and live SSE /api/events broadcasts", async () => {
    const workDir = createTempWorkspace("hooman-cp-sse-");

    // Install a small pack to test /api/packs & /api/packs/verify
    const packSrc = join(workDir, "sample-pack");
    mkdirSync(join(packSrc, "skills", "ops"), { recursive: true });
    writeFileSync(
      join(packSrc, "skills", "ops", "SKILL.md"),
      "---\nname: ops\ndescription: ops\n---\nOps skill",
    );
    writeFileSync(
      join(packSrc, "hooman-pack.json"),
      JSON.stringify({
        name: "sample-pack",
        version: "1.2.0",
        skillsDir: "skills",
      }),
    );
    installPack(packSrc, workDir);

    // In-memory mock ApprovalControlAdapter with live subscription
    const approvals = new Map<string, ControlPlaneApprovalItem>();
    const listeners = new Set<
      (evt: {
        type: "approval.created" | "approval.decided";
        approval: ControlPlaneApprovalItem;
      }) => void
    >();

    const approvalAdapter: ApprovalControlAdapter = {
      list: ({ status } = {}) => {
        const all = [...approvals.values()];
        return status ? all.filter((a) => a.status === status) : all;
      },
      decide: ({ approvalId, decision, decidedBy, note }) => {
        const existing = approvals.get(approvalId);
        if (!existing) {
          return null;
        }
        const updated: ControlPlaneApprovalItem = {
          ...existing,
          status: decision,
          decidedBy,
          ...(note ? { decisionNote: note } : {}),
          decidedAt: new Date().toISOString(),
        };
        approvals.set(approvalId, updated);
        for (const fn of listeners) {
          fn({ type: "approval.decided", approval: updated });
        }
        return updated;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };

    const workflowAdapter: WorkflowControlAdapter = {
      listWorkflows: () => [
        {
          id: "weekly-margin-brief",
          name: "Weekly margin brief",
          description: "Compiles 5-lever turnaround brief.",
          stepCount: 4,
        },
      ],
      runWorkflow: ({ workflowId }) => ({
        id: "run-101",
        workflowId,
        status: "completed",
        startedAt: new Date().toISOString(),
      }),
    };

    const syncAdapter: SyncControlAdapter = {
      harvest: () => ({
        ok: true,
        harvestedCount: 7,
        linkedCount: 3,
        syncedAt: new Date().toISOString(),
      }),
    };

    const ledgerFile = join(workDir, ".hooman", "ledger.sqlite");
    const srv = createControlPlaneServer({
      cwd: workDir,
      host: "127.0.0.1",
      port: 0,
      knowledgeDb: join(workDir, ".hooman", "knowledge.sqlite"),
      ledgerDb: ledgerFile,
      kpiDb: join(workDir, ".hooman", "kpi.sqlite"),
      approvalAdapter,
      workflowAdapter,
      syncAdapter,
    });
    activeServers.push(srv);
    const bound = await srv.start();
    const baseUrl = `http://127.0.0.1:${bound.port}`;

    // Connect an SSE client to /api/events and collect frames
    const receivedFrames: Array<{
      event: string;
      data: Record<string, unknown>;
    }> = [];
    let notifyFrame: (() => void) | null = null;
    const waitForEvent = async (
      eventName: string,
      timeoutMs = 4000,
    ): Promise<Record<string, unknown>> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = receivedFrames.find((f) => f.event === eventName);
        if (hit) {
          return hit.data;
        }
        await new Promise<void>((r) => {
          notifyFrame = r;
          setTimeout(r, 50);
        });
      }
      throw new Error(`Timed out waiting for SSE event "${eventName}"`);
    };

    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events`, {
      headers: { Authorization: `Bearer ${srv.bootToken}` },
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const pumpPromise = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
          let sepIdx = sseBuffer.indexOf("\n\n");
          while (sepIdx !== -1) {
            const rawBlock = sseBuffer.slice(0, sepIdx);
            sseBuffer = sseBuffer.slice(sepIdx + 2);
            sepIdx = sseBuffer.indexOf("\n\n");

            let evName = "message";
            let dataLine = "";
            for (const line of rawBlock.split("\n")) {
              if (line.startsWith("event:")) {
                evName = line.slice("event:".length).trim();
              } else if (line.startsWith("data:")) {
                dataLine = line.slice("data:".length).trim();
              }
            }
            if (dataLine) {
              receivedFrames.push({
                event: evName,
                data: JSON.parse(dataLine) as Record<string, unknown>,
              });
              notifyFrame?.();
            }
          }
        }
      } catch {
        // aborted on cleanup
      }
    })();

    try {
      const connectedEvt = await waitForEvent("connected");
      expect(connectedEvt.role).toBe("admin");

      // Simulate a new approval arriving in the adapter -> broadcasts approval.created
      const createdItem: ControlPlaneApprovalItem = {
        id: "appr-42",
        status: "pending",
        title: "Send overdue invoice dunning batch",
        prompt: "Approve 12 customer dunning emails ($14,200 ARR)?",
        source: "workflow",
        runId: "run-99",
        toolName: "chargebee_send_dunning",
        createdAt: new Date().toISOString(),
      };
      approvals.set(createdItem.id, createdItem);
      for (const fn of listeners) {
        fn({ type: "approval.created", approval: createdItem });
      }

      const createdSse = await waitForEvent("approval.created");
      expect((createdSse.approval as { id: string }).id).toBe("appr-42");

      // Viewer role cannot decide approvals (403)
      const viewerToken = srv.auth.issueScopedToken({
        actor: "readonly@acme.com",
        role: "viewer",
      });
      const viewerDecide = await fetch(`${baseUrl}/api/approvals/decide`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${viewerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          approvalId: "appr-42",
          decision: "approved",
        }),
      });
      expect(viewerDecide.status).toBe(403);

      // Admin approves via HTTP -> resolves adapter, logs to ledger, broadcasts approval.decided
      const adminDecide = await fetch(`${baseUrl}/api/approvals/decide`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${srv.bootToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          approvalId: "appr-42",
          decision: "approved",
          note: "Verified cohort list",
        }),
      });
      expect(adminDecide.status).toBe(200);

      const decidedSse = await waitForEvent("approval.decided");
      expect((decidedSse.approval as { status: string }).status).toBe(
        "approved",
      );

      // Verify packs, workflows, and sync harvest endpoints
      const packsRes = await fetch(`${baseUrl}/api/packs`, {
        headers: { Authorization: `Bearer ${srv.bootToken}` },
      });
      const packsJson = (await packsRes.json()) as {
        packs: Array<{ name: string }>;
      };
      expect(packsJson.packs.map((p) => p.name)).toEqual(["sample-pack"]);

      const verifyRes = await fetch(`${baseUrl}/api/packs/verify`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${srv.bootToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(((await verifyRes.json()) as { ok: boolean }).ok).toBe(true);

      const runWfRes = await fetch(`${baseUrl}/api/workflows/run`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${srv.bootToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workflowId: "weekly-margin-brief" }),
      });
      expect(runWfRes.status).toBe(200);
      await waitForEvent("workflow.run");

      const harvestRes = await fetch(`${baseUrl}/api/sync/harvest`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${srv.bootToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(harvestRes.status).toBe(200);
      expect(
        ((await harvestRes.json()) as { harvestedCount: number })
          .harvestedCount,
      ).toBe(7);

      // Verify approval decision was recorded to ExecutionLedger
      const ledgerSummaryRes = await fetch(`${baseUrl}/api/ledger/summary`, {
        headers: { Authorization: `Bearer ${srv.bootToken}` },
      });
      const ledgerSummary = (await ledgerSummaryRes.json()) as {
        eventCount: number;
      };
      expect(ledgerSummary.eventCount).toBeGreaterThanOrEqual(1);
    } finally {
      sseAbort.abort();
      await pumpPromise;
    }
  });

  it("registers cockpit and kpi CLI commands cleanly and executes kpi import-baseline, record, and scorecard", async () => {
    const workDir = createTempWorkspace("hooman-cp-cli-");
    const baselinePath = join(workDir, "kpi-baseline.json");
    const dbPath = join(workDir, ".hooman", "kpi.sqlite");
    writeFileSync(
      baselinePath,
      JSON.stringify(buildQrStuffCompatibleBaseline(), null, 2),
    );

    const exitCodes: number[] = [];
    const buildProgram = () => {
      const program = new Command().name("hooman");
      registerControlPlaneCommands(program, {
        finalizeExit: (code) => {
          exitCodes.push(code);
        },
        redirectLogs: () => {},
      });
      return program;
    };

    const inspectProgram = buildProgram();
    expect(inspectProgram.commands.map((c) => c.name())).toEqual([
      "cockpit",
      "kpi",
    ]);
    const kpiCmd = inspectProgram.commands.find((c) => c.name() === "kpi")!;
    expect(kpiCmd.commands.map((c) => c.name())).toEqual([
      "scorecard",
      "record",
      "import-baseline",
    ]);

    const capturedLogs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      capturedLogs.push(args.map((a) => String(a)).join(" "));
    };
    try {
      await buildProgram().parseAsync([
        "node",
        "hooman",
        "kpi",
        "import-baseline",
        baselinePath,
        "--db",
        dbPath,
        "--json",
      ]);
      await buildProgram().parseAsync([
        "node",
        "hooman",
        "kpi",
        "record",
        "mrr_usd",
        "130000",
        "--db",
        dbPath,
        "--json",
      ]);
      await buildProgram().parseAsync([
        "node",
        "hooman",
        "kpi",
        "scorecard",
        "--db",
        dbPath,
        "--ledger-db",
        join(workDir, ".hooman", "ledger.sqlite"),
        "--json",
      ]);
    } finally {
      console.log = origLog;
    }

    expect(exitCodes).toEqual([0, 0, 0]);
    const scorecardOut = JSON.parse(capturedLogs[2]!) as {
      orgName: string;
      totals: { improvedCount: number };
    };
    expect(scorecardOut.orgName).toBe("QRStuff / QRGC");
    expect(scorecardOut.totals.improvedCount).toBe(1);
  });
});
