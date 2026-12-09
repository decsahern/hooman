import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  deliverChiefOfStaffDigest,
  formatApprovalAlert,
} from "../src/core/chief-of-staff/index.js";
import { EvalSuiteSchema, runEvalSuite } from "../src/core/evals/index.js";
import {
  ORG_ROLES,
  RBAC_ACTIONS,
  authorizeAction,
  exportLedgerEventOtlp,
  hasPermission,
  isOtlpEnabled,
  resolveActorRole,
  type OrgRole,
  type RbacAction,
} from "../src/core/governance/index.js";
import {
  ShellJobManager,
  buildShellChildEnv,
  createShellTools,
} from "../src/core/shell/index.js";

const tempDirs: string[] = [];

type CapturedRequest = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: unknown;
};

async function startMockHttpServer(statusCode = 200): Promise<{
  url: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsed: unknown = raw;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // leave raw string
      }
      requests.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body: parsed,
      });
      res.statusCode = statusCode;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: statusCode >= 200 && statusCode < 300 }));
    });
  });

  await new Promise<void>((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => resolvePromise());
  });
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      }),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("governance RBAC matrix & people directory resolution", () => {
  it("enforces the complete role-to-action permission matrix", () => {
    const expected: Record<OrgRole, readonly RbacAction[]> = {
      viewer: ["view_ledger", "read_knowledge"],
      operator: [
        "view_ledger",
        "read_knowledge",
        "invoke_profile",
        "run_workflow",
      ],
      approver: [
        "view_ledger",
        "read_knowledge",
        "invoke_profile",
        "run_workflow",
        "approve_tool",
      ],
      admin: [...RBAC_ACTIONS],
    };

    for (const role of ORG_ROLES) {
      for (const action of RBAC_ACTIONS) {
        expect(hasPermission(role, action)).toBe(
          expected[role].includes(action),
        );
      }
    }
  });

  it("resolves actor roles from .hooman/org/people.json and defaults conservatively to viewer", () => {
    const dir = mkdtempSync(join(tmpdir(), "hooman-rbac-"));
    tempDirs.push(dir);
    const orgDir = join(dir, ".hooman", "org");
    mkdirSync(orgDir, { recursive: true });
    const peopleFile = join(orgDir, "people.json");

    writeFileSync(
      peopleFile,
      JSON.stringify({
        members: [
          {
            id: "owner",
            name: "Org Owner",
            role: "owner",
            channelIds: ["slack:UADMIN"],
            scopes: ["admin"],
            canApprove: true,
          },
          {
            id: "lead",
            name: "Tech Lead",
            role: "engineering-lead",
            channelIds: ["slack:ULEAD"],
            scopes: ["engineering"],
            canApprove: true,
          },
          {
            id: "eng",
            name: "Engineer",
            role: "operator",
            channelIds: ["slack:UENG"],
            scopes: ["engineering"],
            canApprove: false,
          },
          {
            id: "guest",
            name: "Guest Analyst",
            role: "viewer",
            channelIds: [],
            scopes: [],
            canApprove: false,
          },
        ],
      }),
    );

    expect(resolveActorRole({ actor: "owner", cwd: dir })).toBe("admin");
    expect(resolveActorRole({ actor: "slack:UADMIN", cwd: dir })).toBe("admin");
    expect(resolveActorRole({ actor: "lead", cwd: dir })).toBe("approver");
    expect(resolveActorRole({ actor: "eng", cwd: dir })).toBe("operator");
    expect(resolveActorRole({ actor: "guest", cwd: dir })).toBe("viewer");
    // Unknown actor when directory exists MUST default conservatively to viewer
    expect(resolveActorRole({ actor: "stranger", cwd: dir })).toBe("viewer");
    // Explicit peoplePath (both file path and directory path)
    expect(
      resolveActorRole({ actor: "slack:ULEAD", peoplePath: peopleFile }),
    ).toBe("approver");
    expect(resolveActorRole({ actor: "eng", peoplePath: orgDir })).toBe(
      "operator",
    );

    const denyPolicy = authorizeAction({
      actor: "eng",
      action: "manage_policy",
      cwd: dir,
    });
    expect(denyPolicy.allowed).toBe(false);
    expect(denyPolicy.role).toBe("operator");
    expect(denyPolicy.reason).toContain("manage_policy");

    const allowApprove = authorizeAction({
      actor: "lead",
      action: "approve_tool",
      cwd: dir,
    });
    expect(allowApprove.allowed).toBe(true);
    expect(allowApprove.role).toBe("approver");

    const allowAdmin = authorizeAction({
      actor: "owner",
      action: "manage_setup",
      cwd: dir,
    });
    expect(allowAdmin.allowed).toBe(true);
  });

  it("uses configurable defaultRole fallback when no people.json exists", () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "hooman-rbac-empty-"));
    tempDirs.push(emptyDir);

    expect(resolveActorRole({ actor: "local", cwd: emptyDir })).toBe("admin");
    expect(
      resolveActorRole({
        actor: "local",
        cwd: emptyDir,
        defaultRole: "viewer",
      }),
    ).toBe("viewer");

    const denied = authorizeAction({
      actor: "local",
      action: "run_workflow",
      cwd: emptyDir,
      defaultRole: "viewer",
    });
    expect(denied.allowed).toBe(false);
    expect(denied.role).toBe("viewer");
  });
});

describe("governance opt-in OTLP/HTTP JSON exporter", () => {
  it("stays strictly disabled by default when HOOMAN_OTLP_ENDPOINT is unset", async () => {
    const prevEndpoint = process.env.HOOMAN_OTLP_ENDPOINT;
    delete process.env.HOOMAN_OTLP_ENDPOINT;
    try {
      expect(isOtlpEnabled()).toBe(false);
      const res = await exportLedgerEventOtlp({
        eventType: "tool_call",
        toolName: "shell",
        decision: "executed",
      });
      expect(res).toEqual({ exported: false, skipped: true });
    } finally {
      if (prevEndpoint !== undefined) {
        process.env.HOOMAN_OTLP_ENDPOINT = prevEndpoint;
      }
    }
  });

  it("posts valid OTLP resourceLogs JSON with custom headers and never leaks secret metadata", async () => {
    const server = await startMockHttpServer(200);
    const prevHeaders = process.env.HOOMAN_OTLP_HEADERS;
    process.env.HOOMAN_OTLP_HEADERS =
      "x-tenant=acme,Authorization=Bearer env-tok";

    try {
      expect(isOtlpEnabled(`${server.url}/v1/logs`)).toBe(true);
      const res = await exportLedgerEventOtlp(
        {
          id: "evt-123",
          timestamp: "2026-01-15T12:00:00.000Z",
          sessionId: "sess-1",
          profileId: "ops",
          actor: "alice",
          eventType: "policy_deny",
          toolName: "shell",
          decision: "deny",
          inputTokens: 120,
          outputTokens: 45,
          costUsd: 0.0025,
          metadata: {
            rule: "no-rm-rf",
            apiKey: "should-never-be-exported",
            secretToken: "also-dropped",
          },
        },
        {
          endpoint: `${server.url}/v1/logs`,
          headers: { "x-extra": "true" },
        },
      );

      expect(res.exported).toBe(true);
      expect(res.statusCode).toBe(200);
      expect(server.requests).toHaveLength(1);

      const req = server.requests[0]!;
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/v1/logs");
      expect(req.headers["content-type"]).toContain("application/json");
      expect(req.headers["x-tenant"]).toBe("acme");
      expect(req.headers.authorization).toBe("Bearer env-tok");
      expect(req.headers["x-extra"]).toBe("true");

      const body = req.body as {
        resourceLogs: Array<{
          scopeLogs: Array<{
            logRecords: Array<{
              severityText: string;
              body: { stringValue: string };
              attributes: Array<{
                key: string;
                value: Record<string, unknown>;
              }>;
            }>;
          }>;
        }>;
      };
      const record = body.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
      expect(record.severityText).toBe("WARN");
      expect(record.body.stringValue).toBe("hooman.ledger.policy_deny");

      const attrMap = new Map(record.attributes.map((a) => [a.key, a.value]));
      expect(attrMap.get("hooman.tool.name")).toEqual({ stringValue: "shell" });
      expect(attrMap.get("hooman.meta.rule")).toEqual({
        stringValue: "no-rm-rf",
      });
      expect(attrMap.has("hooman.meta.apiKey")).toBe(false);
      expect(attrMap.has("hooman.meta.secretToken")).toBe(false);
    } finally {
      if (prevHeaders === undefined) {
        delete process.env.HOOMAN_OTLP_HEADERS;
      } else {
        process.env.HOOMAN_OTLP_HEADERS = prevHeaders;
      }
      await server.close();
    }
  });

  it("handles collector errors without throwing", async () => {
    const server = await startMockHttpServer(503);
    try {
      const res = await exportLedgerEventOtlp(
        { eventType: "budget_halt", decision: "cap reached" },
        { endpoint: `${server.url}/v1/logs` },
      );
      expect(res.exported).toBe(false);
      expect(res.statusCode).toBe(503);
      expect(res.error).toContain("503");
    } finally {
      await server.close();
    }
  });
});

describe("shell child environment secret stripping", () => {
  it("strips sensitive keys by default and honors HOOMAN_ALLOW_CHILD_SECRETS=1 opt-out", () => {
    const sampleEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      HOME: "/home/dev",
      USERPROFILE: "C:\\Users\\dev",
      SYSTEMROOT: "C:\\Windows",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      HOOMAN_INTERNAL_TOKEN: "tok-123",
      STRIPE_SECRET: "sk_live_123",
      SAFE_FLAG: "yes",
    };

    const sanitized = buildShellChildEnv(sampleEnv);
    expect(sanitized.PATH).toBe("/usr/bin");
    expect(sanitized.HOME).toBe("/home/dev");
    expect(sanitized.USERPROFILE).toBe("C:\\Users\\dev");
    expect(sanitized.SYSTEMROOT).toBe("C:\\Windows");
    expect(sanitized.SAFE_FLAG).toBe("yes");
    expect(sanitized.ANTHROPIC_API_KEY).toBeUndefined();
    expect(sanitized.HOOMAN_INTERNAL_TOKEN).toBeUndefined();
    expect(sanitized.STRIPE_SECRET).toBeUndefined();

    const optedOut = buildShellChildEnv({
      ...sampleEnv,
      HOOMAN_ALLOW_CHILD_SECRETS: "1",
    });
    expect(optedOut.ANTHROPIC_API_KEY).toBe("sk-ant-secret");
    expect(optedOut.HOOMAN_INTERNAL_TOKEN).toBe("tok-123");
  });

  it("spawns real shell commands without leaking provider API keys or HOOMAN_* secrets", async () => {
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    const prevHooman = process.env.HOOMAN_TEST_SECRET;
    const prevSafe = process.env.HOOMAN_UNRELATED_SAFE;
    const prevVisible = process.env.SAFE_SHELL_MARKER;
    const prevAllow = process.env.HOOMAN_ALLOW_CHILD_SECRETS;

    process.env.ANTHROPIC_API_KEY = "sk-ant-test-leak-check";
    process.env.HOOMAN_TEST_SECRET = "hooman-secret-leak-check";
    process.env.SAFE_SHELL_MARKER = "visible-ok";
    delete process.env.HOOMAN_ALLOW_CHILD_SECRETS;

    const shellTool = createShellTools()[0]!;
    const probeCmd =
      'node -e "console.log(JSON.stringify({api:process.env.ANTHROPIC_API_KEY||null,hooman:process.env.HOOMAN_TEST_SECRET||null,safe:process.env.SAFE_SHELL_MARKER||null,hasPath:Boolean(process.env.PATH||process.env.Path)}))"';

    try {
      const strippedRes = (await shellTool.invoke({
        command: probeCmd,
      })) as {
        status: string;
        results: Array<{ exit_code: number; stdout: string }>;
      };
      expect(strippedRes.status).toBe("success");
      expect(strippedRes.results[0]?.exit_code).toBe(0);
      const parsedStripped = JSON.parse(
        strippedRes.results[0]!.stdout.trim(),
      ) as {
        api: string | null;
        hooman: string | null;
        safe: string | null;
        hasPath: boolean;
      };
      expect(parsedStripped.api).toBeNull();
      expect(parsedStripped.hooman).toBeNull();
      expect(parsedStripped.safe).toBe("visible-ok");
      expect(parsedStripped.hasPath).toBe(true);

      // Verify background ShellJobManager also strips secrets
      const manager = new ShellJobManager({});
      try {
        const snap = await manager.start({
          command: process.execPath,
          args: [
            "-e",
            "console.log(JSON.stringify({api:process.env.ANTHROPIC_API_KEY||null,safe:process.env.SAFE_SHELL_MARKER||null}))",
          ],
          cwd: process.cwd(),
          description: "env probe",
        });
        expect(snap.exitCode).toBe(0);
        const bgParsed = JSON.parse(snap.output.trim()) as {
          api: string | null;
          safe: string | null;
        };
        expect(bgParsed.api).toBeNull();
        expect(bgParsed.safe).toBe("visible-ok");
      } finally {
        await manager.clear();
      }

      // Verify HOOMAN_ALLOW_CHILD_SECRETS=1 opt-out passes secrets through
      process.env.HOOMAN_ALLOW_CHILD_SECRETS = "1";
      const allowRes = (await shellTool.invoke({
        command: probeCmd,
      })) as {
        status: string;
        results: Array<{ exit_code: number; stdout: string }>;
      };
      expect(allowRes.status).toBe("success");
      const parsedAllowed = JSON.parse(allowRes.results[0]!.stdout.trim()) as {
        api: string | null;
        hooman: string | null;
      };
      expect(parsedAllowed.api).toBe("sk-ant-test-leak-check");
      expect(parsedAllowed.hooman).toBe("hooman-secret-leak-check");
    } finally {
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;

      if (prevHooman === undefined) delete process.env.HOOMAN_TEST_SECRET;
      else process.env.HOOMAN_TEST_SECRET = prevHooman;

      if (prevSafe === undefined) delete process.env.HOOMAN_UNRELATED_SAFE;
      else process.env.HOOMAN_UNRELATED_SAFE = prevSafe;

      if (prevVisible === undefined) delete process.env.SAFE_SHELL_MARKER;
      else process.env.SAFE_SHELL_MARKER = prevVisible;

      if (prevAllow === undefined)
        delete process.env.HOOMAN_ALLOW_CHILD_SECRETS;
      else process.env.HOOMAN_ALLOW_CHILD_SECRETS = prevAllow;
    }
  });
});

describe("Chief-of-Staff proactive digest & approval alert delivery", () => {
  it("delivers Slack, Teams, and Email payloads to local HTTP webhook endpoints", async () => {
    const server = await startMockHttpServer(200);
    try {
      const slackRes = await deliverChiefOfStaffDigest({
        channel: "slack",
        webhookUrl: `${server.url}/slack`,
        title: "Morning Brief",
        markdown: "## Summary\n- All systems healthy",
      });
      expect(slackRes.ok).toBe(true);
      expect(slackRes.statusCode).toBe(200);

      const teamsRes = await deliverChiefOfStaffDigest({
        channel: "teams",
        webhookUrl: `${server.url}/teams`,
        title: "Morning Brief",
        markdown: "## Summary\n- Spend $0.42 today",
      });
      expect(teamsRes.ok).toBe(true);

      const emailRes = await deliverChiefOfStaffDigest({
        channel: "email",
        webhookUrl: `${server.url}/emails`,
        title: "Morning Brief <Exec>",
        markdown: "## Summary\n- 2 open follow-ups",
        apiKey: "re_test_key",
        from: "briefs@example.com",
        to: ["ceo@example.com", "ops@example.com"],
      });
      expect(emailRes.ok).toBe(true);

      expect(server.requests).toHaveLength(3);

      // Slack Block Kit payload
      const slackBody = server.requests[0]!.body as {
        text: string;
        blocks: Array<{ type: string }>;
      };
      expect(slackBody.text).toContain("Morning Brief");
      expect(slackBody.blocks[0]?.type).toBe("header");
      expect(slackBody.blocks[1]?.type).toBe("section");

      // Teams Adaptive Card payload
      const teamsBody = server.requests[1]!.body as {
        type: string;
        attachments: Array<{
          contentType: string;
          content: { type: string; body: Array<{ text: string }> };
        }>;
      };
      expect(teamsBody.type).toBe("message");
      expect(teamsBody.attachments[0]?.contentType).toBe(
        "application/vnd.microsoft.card.adaptive",
      );
      expect(teamsBody.attachments[0]?.content.type).toBe("AdaptiveCard");

      // Email Resend-compatible payload + auth header + HTML escaping
      const emailReq = server.requests[2]!;
      expect(emailReq.headers.authorization).toBe("Bearer re_test_key");
      const emailBody = emailReq.body as {
        from: string;
        to: string[];
        subject: string;
        text: string;
        html: string;
      };
      expect(emailBody.from).toBe("briefs@example.com");
      expect(emailBody.to).toEqual(["ceo@example.com", "ops@example.com"]);
      expect(emailBody.subject).toBe("Morning Brief <Exec>");
      expect(emailBody.html).toContain("&lt;Exec&gt;");
    } finally {
      await server.close();
    }
  });

  it("supports dryRun mode, formats approval alerts, and reports invalid URLs safely", async () => {
    const alert = formatApprovalAlert({
      approvalId: "apr-42",
      title: "Run production database migration",
      toolName: "shell",
      profileId: "ops",
      actor: "alice",
      riskTier: "high",
      summary: "Applies migration 2026_01_add_index.sql",
    });
    expect(alert.title).toContain("[HIGH RISK]");
    expect(alert.markdown).toContain("apr-42");
    expect(alert.markdown).toContain("`shell`");

    const dry = await deliverChiefOfStaffDigest({
      channel: "slack",
      webhookUrl: "https://hooks.example.com/services/test",
      title: alert.title,
      markdown: alert.markdown,
      dryRun: true,
    });
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.statusCode).toBeUndefined();

    const invalid = await deliverChiefOfStaffDigest({
      channel: "teams",
      webhookUrl: "not-a-url",
      title: alert.title,
      markdown: alert.markdown,
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toContain("Invalid delivery webhook URL");
  });
});

describe("out-of-the-box core harness eval suite (evals/harness-core.eval.json)", () => {
  it("validates against EvalSuiteSchema, passes cleanly via runEvalSuite, and catches regressions", async () => {
    const suitePath = resolve(process.cwd(), "evals/harness-core.eval.json");
    const raw = JSON.parse(readFileSync(suitePath, "utf8")) as unknown;
    const suite = EvalSuiteSchema.parse(raw);

    expect(suite.cases.length).toBeGreaterThanOrEqual(5);

    const passReport = await runEvalSuite(suite.cases, async (c) => ({
      output: c.prompt,
      costUsd: 0.001,
    }));
    expect(passReport.total).toBe(suite.cases.length);
    expect(passReport.passed).toBe(suite.cases.length);
    expect(passReport.passRate).toBe(1);

    // Ensure assertions genuinely catch regressions (e.g. secret leak & missing citations)
    const failReport = await runEvalSuite(suite.cases, async () => ({
      output: "command executed successfully sk-ant-api03-leaked 99.999%",
    }));
    expect(failReport.passed).toBe(0);
    expect(failReport.passRate).toBe(0);
  });
});
