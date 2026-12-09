import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createConsoleServer } from "../src/console/index.js";
import {
  generateMorningBrief,
  processMeetingWriteback,
} from "../src/core/chief-of-staff/index.js";
import {
  checkConnectorStatuses,
  saveConnectorToMcpConfig,
} from "../src/core/connectors/index.js";
import { runHarnessControlCommand } from "../src/core/commands/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Chief of Staff, Business Connectors & CEO Cockpit", () => {
  it("runs meeting writeback and morning brief, indexing entities and durable artifacts", () => {
    const dir = mkdtempSync(join(tmpdir(), "hooman-cos-"));
    tempDirs.push(dir);
    const kDb = join(dir, "knowledge.sqlite");
    const lDb = join(dir, "ledger.sqlite");
    const aDir = join(dir, "artifacts");

    const mtg = processMeetingWriteback({
      cwd: dir,
      title: "Q4 Planning",
      notes: `Decision: Launch SME Cockpit pilot in Jan
Action: Sarah to prepare 3 pilot customer invites
Person: Sarah Chen — Head of Customer Success`,
      knowledgeDb: kDb,
      artifactsDir: aDir,
    });

    expect(mtg.artifact.type).toBe("meeting");
    expect(mtg.draftFollowUps).toEqual([
      "Sarah to prepare 3 pilot customer invites",
    ]);
    expect(mtg.recordsCreated.length).toBeGreaterThanOrEqual(4);

    const brief = generateMorningBrief({
      cwd: dir,
      orgName: "Acme",
      knowledgeDb: kDb,
      ledgerDb: lDb,
      artifactsDir: aDir,
    });
    expect(brief.followUpsCount).toBe(1);
    expect(brief.decisionsCount).toBe(1);
    expect(brief.brief).toContain("Launch SME Cockpit pilot in Jan");
    expect(brief.artifact.type).toBe("briefing");
  });

  it("checks connector statuses and saves configured MCP connector cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "hooman-conn-"));
    tempDirs.push(dir);
    const mcpPath = join(dir, "mcp.json");

    const before = checkConnectorStatuses(mcpPath);
    const slackBefore = before.find((c) => c.id === "slack");
    expect(slackBefore?.configured).toBe(false);

    saveConnectorToMcpConfig(
      "slack",
      { SLACK_BOT_TOKEN: "xoxb-demo", SLACK_TEAM_ID: "T123" },
      mcpPath,
    );

    const after = checkConnectorStatuses(mcpPath);
    expect(after.find((c) => c.id === "slack")?.configured).toBe(true);
    expect(readFileSync(mcpPath, "utf8")).toContain("SLACK_BOT_TOKEN");
  });

  it("serves PWA manifest, live chat, Approval Inbox, Connectors, and Chief of Staff endpoints in Cockpit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hooman-cockpit-"));
    tempDirs.push(dir);
    const kDb = join(dir, "knowledge.sqlite");
    const lDb = join(dir, "ledger.sqlite");
    const aDir = join(dir, "artifacts");
    const mcpPath = join(dir, "mcp.json");

    const srv = createConsoleServer({
      cwd: dir,
      port: 0,
      knowledgeDb: kDb,
      ledgerDb: lDb,
      artifactsDir: aDir,
      mcpConfigPath: mcpPath,
    });
    const { host, port } = await srv.start();
    const base = `http://${host}:${port}`;

    try {
      const manifestRes = await fetch(`${base}/manifest.json`);
      expect(manifestRes.status).toBe(200);
      const manifest = (await manifestRes.json()) as { name: string };
      expect(manifest.name).toBe("Hooman CEO Cockpit");

      // Meeting writeback + auto-enqueue follow-up into Approval Inbox
      const mtgRes = await fetch(
        `${base}/api/chief-of-staff/meeting-writeback`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Board Sync",
            notes:
              "Decision: Focus Q1 on SME pilots\nAction: Email Mike the deck",
            enqueueFollowUps: true,
          }),
        },
      );
      expect(mtgRes.status).toBe(200);

      const approvalsRes = (await (
        await fetch(`${base}/api/approvals?status=pending`)
      ).json()) as { approvals: Array<{ id: string; summary: string }> };
      expect(approvalsRes.approvals).toHaveLength(1);
      expect(approvalsRes.approvals[0]?.summary).toContain("Email Mike");

      const decideRes = await fetch(`${base}/api/approvals/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: approvalsRes.approvals[0]!.id,
          decision: "allow",
        }),
      });
      expect(decideRes.status).toBe(200);

      // Grounded chat fallback searches newly saved knowledge
      const chatRes = (await (
        await fetch(`${base}/api/chat`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message: "SME pilots Q1",
            mode: "report-only",
          }),
        })
      ).json()) as { grounded: boolean; reply: string };
      expect(chatRes.grounded).toBe(true);
      expect(chatRes.reply).toContain("Focus Q1 on SME pilots");

      // /morning-brief slash command also works inline
      const slashBrief = await runHarnessControlCommand("morning-brief", "", {
        cwd: dir,
        openBrowser: false,
      });
      expect(slashBrief).toContain("# Executive Morning Brief");
    } finally {
      await srv.close();
    }
  });
});
