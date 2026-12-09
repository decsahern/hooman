import { randomUUID } from "node:crypto";
import { ExecutionLedger } from "../core/governance/index.js";

export type ApprovalStatus = "pending" | "allowed" | "denied";

export type ConsoleApprovalItem = {
  id: string;
  title: string;
  summary: string;
  toolName?: string;
  actor?: string;
  status: ApprovalStatus;
  note?: string;
  createdAt: string;
  decidedAt?: string;
};

/**
 * In-memory + ledger-backed Approval Inbox bridging high-stakes actions
 * (external emails, refunds, PRs, follow-up outreach) into the CEO Cockpit
 * for 1-click human approval or denial.
 */
export class ApprovalInbox {
  private readonly items = new Map<string, ConsoleApprovalItem>();
  private readonly ledgerDb?: string;

  public constructor(options?: { ledgerDb?: string }) {
    this.ledgerDb = options?.ledgerDb;
  }

  public enqueue(input: {
    title: string;
    summary: string;
    toolName?: string;
    actor?: string;
  }): ConsoleApprovalItem {
    const item: ConsoleApprovalItem = {
      id: randomUUID(),
      title: input.title.trim(),
      summary: input.summary.trim(),
      ...(input.toolName ? { toolName: input.toolName } : {}),
      ...(input.actor ? { actor: input.actor } : {}),
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.items.set(item.id, item);
    return item;
  }

  public list(status?: ApprovalStatus): ConsoleApprovalItem[] {
    const all = [...this.items.values()];
    const filtered = status ? all.filter((i) => i.status === status) : all;
    return filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public decide(
    id: string,
    decision: "allow" | "deny",
    note?: string,
  ): ConsoleApprovalItem | null {
    const item = this.items.get(id);
    if (!item) {
      return null;
    }
    item.status = decision === "allow" ? "allowed" : "denied";
    item.decidedAt = new Date().toISOString();
    if (note?.trim()) {
      item.note = note.trim();
    }

    let ledger: ExecutionLedger | null = null;
    try {
      ledger = new ExecutionLedger(this.ledgerDb);
      ledger.record({
        actor: "cockpit-approver",
        eventType: "approval",
        toolName: item.toolName ?? item.title,
        decision: `${item.status}${item.note ? `: ${item.note}` : ""}`,
      });
    } catch {
      // non-fatal
    } finally {
      try {
        ledger?.close();
      } catch {
        // ignore
      }
    }

    return item;
  }
}
