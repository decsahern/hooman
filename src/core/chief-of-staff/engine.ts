import {
  ArtifactStore,
  extractStructuredSections,
  type WorkflowArtifact,
} from "../artifacts/index.js";
import { ExecutionLedger } from "../governance/index.js";
import { KnowledgeStore, type KnowledgeRecord } from "../knowledge/index.js";
import {
  knowledgeDbPath,
  ledgerDbPath,
  localArtifactsPath,
} from "../utils/paths.js";

export type MorningBriefResult = {
  brief: string;
  artifact: WorkflowArtifact;
  followUpsCount: number;
  decisionsCount: number;
  meetingsCount: number;
  todaySpendUsd: number;
  policyDenies24h: number;
};

/**
 * Proactive Chief-of-Staff Morning Brief: synthesizes open follow-ups,
 * authoritative decisions, recent meetings, and spend/governance alerts into
 * a grounded executive briefing saved as a durable artifact.
 */
export function generateMorningBrief(
  options: {
    cwd?: string;
    orgName?: string;
    knowledgeDb?: string;
    ledgerDb?: string;
    artifactsDir?: string;
  } = {},
): MorningBriefResult {
  const cwd = options.cwd ?? process.cwd();
  const kDb = options.knowledgeDb ?? knowledgeDbPath("project", cwd);
  const lDb = options.ledgerDb ?? ledgerDbPath();
  const aDir = options.artifactsDir ?? localArtifactsPath(cwd);
  const orgName = options.orgName?.trim() || "Executive";

  const kStore = new KnowledgeStore(kDb);
  const ledger = new ExecutionLedger(lDb);
  const artifacts = new ArtifactStore({ dir: aDir, knowledgeDbPath: kDb });

  try {
    const followUps = kStore
      .listRecords({ type: "follow_up", limit: 15 })
      .filter((r) => r.status !== "superseded");
    const decisions = kStore.listRecords({
      type: "decision",
      status: "confirmed",
      limit: 15,
    });
    const meetings = kStore
      .listRecords({ type: "meeting", limit: 5 })
      .filter((r) => r.status !== "superseded");

    const todaySpend = ledger.spendForDay({});
    const since24h = new Date(Date.now() - 86_400_000).toISOString();
    const policyDenies24h = ledger.query({
      sinceIso: since24h,
      eventType: "policy_deny",
      limit: 500,
    }).length;

    const today = new Date().toISOString().slice(0, 10);
    const lines: string[] = [
      `# ${orgName} Morning Brief (${today})`,
      "",
      "## Summary",
      `- Open follow-ups tracked: **${followUps.length}**`,
      `- Active confirmed decisions: **${decisions.length}**`,
      `- Recent meetings indexed: **${meetings.length}**`,
      `- AI spend today: **$${todaySpend.costUsd.toFixed(4)}** · Policy blocks (24h): **${policyDenies24h}**`,
      "",
      "## Follow-ups",
    ];

    if (followUps.length === 0) {
      lines.push("- No open follow-ups in the knowledge store yet.");
    } else {
      for (const item of followUps.slice(0, 8)) {
        lines.push(
          `- **${item.title}**: ${item.compiledTruth} *(source: \`${item.source}\`)*`,
        );
      }
    }

    lines.push("", "## Decisions");
    if (decisions.length === 0) {
      lines.push("- No confirmed decisions recorded yet.");
    } else {
      for (const dec of decisions.slice(0, 8)) {
        lines.push(
          `- **[${dec.authority}] ${dec.title}**: ${dec.compiledTruth} *(source: \`${dec.source}\`)*`,
        );
      }
    }

    lines.push("", "## Suggested next steps");
    lines.push(
      followUps.length > 0
        ? `- Review the ${followUps.length} open follow-up(s) above and approve outreach or delegation in the Cockpit.`
        : "- Paste your latest meeting notes into **Meeting Writeback** to start compounding organizational memory.",
    );

    const brief = lines.join("\n");
    const artifact = artifacts.save(
      {
        type: "briefing",
        title: `${orgName} Morning Brief (${today})`,
        content: brief,
        mode: "report-only",
        actor: "chief-of-staff",
        tags: ["morning-brief", "executive"],
      },
      { syncKnowledge: false },
    );

    return {
      brief,
      artifact,
      followUpsCount: followUps.length,
      decisionsCount: decisions.length,
      meetingsCount: meetings.length,
      todaySpendUsd: todaySpend.costUsd,
      policyDenies24h,
    };
  } finally {
    kStore.close();
    ledger.close();
  }
}

export type MeetingWritebackResult = {
  artifact: WorkflowArtifact;
  recordsCreated: KnowledgeRecord[];
  draftFollowUps: string[];
};

const LINE_PREFIX_RULES: ReadonlyArray<{
  pattern: RegExp;
  type: "decision" | "follow_up" | "person" | "project" | "company";
}> = [
  { pattern: /^[-*•]?\s*Decision:\s*(.+)$/i, type: "decision" },
  {
    pattern: /^[-*•]?\s*(?:Action|Follow-?up|TODO):\s*(.+)$/i,
    type: "follow_up",
  },
  { pattern: /^[-*•]?\s*Person:\s*(.+)$/i, type: "person" },
  { pattern: /^[-*•]?\s*Project:\s*(.+)$/i, type: "project" },
  { pattern: /^[-*•]?\s*Company:\s*(.+)$/i, type: "company" },
];

/**
 * Converts raw or structured meeting notes into a durable `meeting` artifact
 * plus individual `KnowledgeStore` entities (Decisions, Follow-ups, People,
 * Projects, Companies) and returns draft follow-ups for 1-click CEO approval.
 */
export function processMeetingWriteback(options: {
  cwd?: string;
  title: string;
  notes: string;
  actor?: string;
  knowledgeDb?: string;
  artifactsDir?: string;
}): MeetingWritebackResult {
  const cwd = options.cwd ?? process.cwd();
  const kDb = options.knowledgeDb ?? knowledgeDbPath("project", cwd);
  const aDir = options.artifactsDir ?? localArtifactsPath(cwd);
  const actor = options.actor?.trim() || "chief-of-staff";

  const artifacts = new ArtifactStore({ dir: aDir, knowledgeDbPath: kDb });
  const artifact = artifacts.save(
    {
      type: "meeting",
      title: options.title,
      content: options.notes,
      actor,
      tags: ["meeting"],
    },
    { syncKnowledge: false },
  );

  const kStore = new KnowledgeStore(kDb);
  const recordsCreated: KnowledgeRecord[] = [];
  const draftFollowUps: string[] = [];

  try {
    // Store the meeting summary entity itself
    recordsCreated.push(
      kStore.upsertRecord({
        scope: "project",
        type: "meeting",
        title: options.title,
        compiledTruth: options.notes.replace(/\s+/g, " ").trim().slice(0, 600),
        authority: "member",
        status: "confirmed",
        source: `artifact:${artifact.id}`,
        actor,
        tags: ["meeting"],
      }),
    );

    const seenItems = new Set<string>();
    const addExtracted = (
      type: "decision" | "follow_up" | "person" | "project" | "company",
      text: string,
    ) => {
      const clean = text.trim();
      const key = `${type}:${clean.toLowerCase()}`;
      if (!clean || seenItems.has(key)) {
        return;
      }
      seenItems.add(key);
      if (type === "follow_up") {
        draftFollowUps.push(clean);
      }
      recordsCreated.push(
        kStore.upsertRecord({
          scope: "project",
          type,
          title:
            clean.split(/[:—-]/)[0]?.trim().slice(0, 80) || clean.slice(0, 80),
          compiledTruth: clean,
          authority: type === "decision" ? "lead" : "member",
          status: "confirmed",
          source: `meeting:${artifact.id}`,
          actor,
          tags: ["meeting-writeback", type],
        }),
      );
    };

    // 1. Markdown section extraction (## Decisions, ## Follow-ups, etc.)
    for (const section of extractStructuredSections(options.notes)) {
      if (
        section.type === "decision" ||
        section.type === "follow_up" ||
        section.type === "person" ||
        section.type === "project" ||
        section.type === "company"
      ) {
        for (const item of section.items) {
          addExtracted(section.type, item);
        }
      }
    }

    // 2. Casual single-line prefixes (Decision: ..., Action: ..., TODO: ...)
    for (const line of options.notes.split(/\r?\n/)) {
      for (const rule of LINE_PREFIX_RULES) {
        const m = rule.pattern.exec(line.trim());
        if (m?.[1]) {
          addExtracted(rule.type, m[1]);
        }
      }
    }

    return {
      artifact,
      recordsCreated,
      draftFollowUps,
    };
  } finally {
    kStore.close();
  }
}
