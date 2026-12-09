import { Box, Text } from "ink";
import { loadEffectivePolicy } from "../../core/policy/index.js";
import { theme } from "../../core/theme.js";
import {
  formatCostUsd,
  formatTokenCount,
} from "../../core/utils/usage-format.js";
import type { DaemonDashboardSnapshot } from "../dashboard/types.js";
import { loadDaemonProfiles } from "../profiles/index.js";
import { formatElapsed } from "./format.js";

function childStateColor(
  state: DaemonDashboardSnapshot["acpChildState"],
): string {
  switch (state) {
    case "connected":
      return theme.success;
    case "reconnecting":
      return theme.warning;
    case "stopped":
      return theme.error;
    default:
      return theme.muted;
  }
}

const SPEND_BAR_WIDTH = 8;

function formatSpendUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) {
    return "$0.00";
  }
  return `$${amount.toFixed(2)}`;
}

function spendRatioColor(
  todaySpendUsd: number,
  dailyBudgetUsd?: number,
): string {
  if (
    !dailyBudgetUsd ||
    !Number.isFinite(dailyBudgetUsd) ||
    dailyBudgetUsd <= 0
  ) {
    return theme.info;
  }
  const ratio = todaySpendUsd / dailyBudgetUsd;
  if (ratio >= 1) {
    return theme.error;
  }
  if (ratio >= 0.8) {
    return theme.warning;
  }
  return theme.success;
}

function formatSpendBar(todaySpendUsd: number, dailyBudgetUsd: number): string {
  const ratio = Math.max(0, Math.min(1, todaySpendUsd / dailyBudgetUsd));
  const filled = Math.round(ratio * SPEND_BAR_WIDTH);
  const empty = SPEND_BAR_WIDTH - filled;
  return `[${"\u2588".repeat(filled)}${"\u2591".repeat(empty)}]`;
}

export function Header({ snapshot }: { snapshot: DaemonDashboardSnapshot }) {
  const { aggregateUsage, harness } = snapshot;
  const profiles = loadDaemonProfiles();
  const policy = loadEffectivePolicy();
  const failClosedCount = profiles.filter(
    (p) => p.channelPolicy?.failClosed,
  ).length;
  const todaySpendUsd = harness?.todaySpendUsd ?? aggregateUsage.costUsd;
  const dailyBudgetUsd = harness?.dailyBudgetUsd;
  const hasBudget =
    dailyBudgetUsd !== undefined &&
    Number.isFinite(dailyBudgetUsd) &&
    dailyBudgetUsd > 0;
  const spendColor = spendRatioColor(todaySpendUsd, dailyBudgetUsd);
  const activeProfileCount =
    harness && harness.activeProfiles.length > 0
      ? harness.activeProfiles.length
      : profiles.length;
  const scheduledCrons = harness?.scheduledCrons ?? 0;
  const policyDenials = harness?.policyDenials ?? 0;
  const hookBlocks = harness?.hookBlocks ?? 0;

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text>
        <Text bold color={theme.primary}>
          Hooman daemon
        </Text>
        <Text
          color={theme.muted}
        >{` ${snapshot.draining ? "draining" : "running"} \u00b7 uptime ${formatElapsed(snapshot.startedAt, snapshot.now)}`}</Text>
      </Text>
      <Text color={theme.muted}>
        {`channels ${snapshot.channels.length || 0}`}
        {" \u00b7 "}
        <Text color={childStateColor(snapshot.acpChildState)}>
          acp {snapshot.acpChildState}
        </Text>
        {` \u00b7 sessions ${snapshot.poolActive}/${snapshot.poolMax}`}
        {snapshot.poolWaiting > 0 ? ` (+${snapshot.poolWaiting} waiting)` : ""}
        {` \u00b7 queued ${snapshot.totalQueued}`}
        {` \u00b7 mcp ${snapshot.mcpServerCount}`}
        {profiles.length > 0
          ? ` \u00b7 profiles ${profiles.length} (${failClosedCount} fail-closed)`
          : ""}
        {policy.deny.length > 0 ? ` \u00b7 deny ${policy.deny.length}` : ""}
      </Text>
      <Text color={theme.muted}>
        {`tokens ${formatTokenCount(aggregateUsage.inputTokens)} in / ${formatTokenCount(aggregateUsage.outputTokens)} out`}
        {` \u00b7 cost ${formatCostUsd(aggregateUsage.costUsd)}${aggregateUsage.costComplete ? "" : "+"}`}
      </Text>
      <Text color={theme.muted}>
        <Text color={spendColor}>
          {hasBudget
            ? `Spend ${formatSpendUsd(todaySpendUsd)} / ${formatSpendUsd(dailyBudgetUsd)} ${formatSpendBar(todaySpendUsd, dailyBudgetUsd)}`
            : `Spend ${formatSpendUsd(todaySpendUsd)}`}
        </Text>
        {` \u00b7 profiles ${activeProfileCount}`}
        {` \u00b7 crons ${scheduledCrons}`}
        {" \u00b7 "}
        <Text color={policyDenials > 0 ? theme.error : theme.muted}>
          {`policy denials ${policyDenials}`}
        </Text>
        {" \u00b7 "}
        <Text color={hookBlocks > 0 ? theme.warning : theme.muted}>
          {`hook blocks ${hookBlocks}`}
        </Text>
      </Text>
    </Box>
  );
}
