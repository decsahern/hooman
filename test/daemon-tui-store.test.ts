import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonDashboardStore } from "../src/daemon/dashboard/store.js";

describe("DaemonDashboardStore harness telemetry and approval queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("initializes default harness metrics on snapshot without breaking existing fields", () => {
    const store = new DaemonDashboardStore();
    store.setChannels(["slack:#ops"]);
    store.setMcpServerCount(2);
    store.setAcpChildState("connected");

    const snap = store.snapshot();
    expect(snap.channels).toEqual(["slack:#ops"]);
    expect(snap.mcpServerCount).toBe(2);
    expect(snap.acpChildState).toBe("connected");
    expect(snap.harness).toEqual({
      todaySpendUsd: 0,
      policyDenials: 0,
      hookBlocks: 0,
      activeProfiles: [],
      scheduledCrons: 0,
      pendingApprovals: [],
    });
    expect(snap.harness?.dailyBudgetUsd).toBeUndefined();
  });

  it("merges partial harness metric updates and notifies subscribers", () => {
    vi.useFakeTimers();
    const store = new DaemonDashboardStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    const profiles = ["eng", "ops"];
    store.setHarnessMetrics({
      todaySpendUsd: 4.25,
      dailyBudgetUsd: 5,
      policyDenials: 2,
      hookBlocks: 1,
      activeProfiles: profiles,
      scheduledCrons: 3,
    });

    // Mutating caller array must not affect internal store state.
    profiles.push("mutated");

    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(1);

    const first = store.snapshot();
    expect(first.harness).toEqual({
      todaySpendUsd: 4.25,
      dailyBudgetUsd: 5,
      policyDenials: 2,
      hookBlocks: 1,
      activeProfiles: ["eng", "ops"],
      scheduledCrons: 3,
      pendingApprovals: [],
    });

    // Partial update preserves untouched fields.
    store.setHarnessMetrics({
      todaySpendUsd: 5.1,
      policyDenials: 3,
    });
    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(2);

    const second = store.snapshot();
    expect(second.harness?.todaySpendUsd).toBe(5.1);
    expect(second.harness?.dailyBudgetUsd).toBe(5);
    expect(second.harness?.policyDenials).toBe(3);
    expect(second.harness?.hookBlocks).toBe(1);
    expect(second.harness?.activeProfiles).toEqual(["eng", "ops"]);
    expect(second.harness?.scheduledCrons).toBe(3);

    // Clearing optional dailyBudgetUsd works explicitly.
    store.setHarnessMetrics({ dailyBudgetUsd: undefined });
    expect(store.snapshot().harness?.dailyBudgetUsd).toBeUndefined();

    unsubscribe();
  });

  it("enqueues approvals and invokes decision callbacks on approve and deny", () => {
    vi.useFakeTimers();
    const enqueuedAt = new Date("2026-12-09T10:00:00Z").getTime();
    vi.setSystemTime(enqueuedAt);

    const store = new DaemonDashboardStore();
    const listener = vi.fn();
    store.subscribe(listener);

    const decisions: Array<{
      id: string;
      approved: boolean;
      remaining: number;
    }> = [];

    store.enqueueApproval(
      {
        id: "apr-1",
        title: "Run production migration",
        toolName: "shell",
        profileId: "ops",
        createdAt: 1_700_000_000_000,
      },
      (approved) => {
        decisions.push({
          id: "apr-1",
          approved,
          remaining: store.snapshot().harness?.pendingApprovals.length ?? -1,
        });
      },
    );

    store.enqueueApproval(
      {
        id: "apr-2",
        title: "Post weekly digest to #general",
        toolName: "mcp:slack.post_message",
      },
      (approved) => {
        decisions.push({
          id: "apr-2",
          approved,
          remaining: store.snapshot().harness?.pendingApprovals.length ?? -1,
        });
      },
    );

    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(1);

    const queued = store.snapshot().harness?.pendingApprovals ?? [];
    expect(queued).toHaveLength(2);
    expect(queued[0]).toEqual({
      id: "apr-1",
      title: "Run production migration",
      toolName: "shell",
      profileId: "ops",
      createdAt: 1_700_000_000_000,
    });
    expect(queued[1]).toEqual({
      id: "apr-2",
      title: "Post weekly digest to #general",
      toolName: "mcp:slack.post_message",
      createdAt: enqueuedAt,
    });

    // Approve head item.
    expect(store.decideApproval("apr-1", true)).toBe(true);
    expect(decisions).toEqual([{ id: "apr-1", approved: true, remaining: 1 }]);
    expect(store.snapshot().harness?.pendingApprovals.map((a) => a.id)).toEqual(
      ["apr-2"],
    );

    // Repeating decision for already-resolved item is a no-op.
    expect(store.decideApproval("apr-1", false)).toBe(false);
    expect(decisions).toHaveLength(1);

    // Deny remaining item.
    expect(store.decideApproval("apr-2", false)).toBe(true);
    expect(decisions).toEqual([
      { id: "apr-1", approved: true, remaining: 1 },
      { id: "apr-2", approved: false, remaining: 0 },
    ]);
    expect(store.snapshot().harness?.pendingApprovals).toEqual([]);

    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("handles approvals without callbacks and replaces duplicate ids cleanly", () => {
    const store = new DaemonDashboardStore();
    const firstCallback = vi.fn();
    const secondCallback = vi.fn();

    store.enqueueApproval(
      { id: "dup-1", title: "Initial title", createdAt: 1000 },
      firstCallback,
    );
    store.enqueueApproval(
      {
        id: "dup-1",
        title: "Updated title",
        toolName: "edit_file",
        createdAt: 2000,
      },
      secondCallback,
    );
    store.enqueueApproval({
      id: "no-cb",
      title: "Callbackless approval",
      createdAt: 3000,
    });

    const pending = store.snapshot().harness?.pendingApprovals ?? [];
    expect(pending).toHaveLength(2);
    expect(pending[0]?.title).toBe("Updated title");
    expect(pending[0]?.toolName).toBe("edit_file");

    expect(store.decideApproval("dup-1", true)).toBe(true);
    expect(firstCallback).not.toHaveBeenCalled();
    expect(secondCallback).toHaveBeenCalledWith(true);

    expect(store.decideApproval("no-cb", false)).toBe(true);
    expect(store.decideApproval("missing", true)).toBe(false);
    expect(store.snapshot().harness?.pendingApprovals).toEqual([]);
  });
});
