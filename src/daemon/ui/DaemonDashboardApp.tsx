import { useEffect, useState } from "react";
import { Box, Text, useInput, useStdout } from "ink";
import { theme } from "../../core/theme.js";
import type { DaemonDashboardStore } from "../dashboard/store.js";
import type { DaemonDashboardSnapshot } from "../dashboard/types.js";
import { Footer } from "./Footer.js";
import { formatElapsed } from "./format.js";
import { Header } from "./Header.js";
import { Lane } from "./Lane.js";

const WIDE_COLUMNS = 110;
const LANES = ["idle", "in_progress", "disposed"] as const;
type LaneKey = (typeof LANES)[number];

const LANE_TITLES: Record<LaneKey, string> = {
  idle: "Idle",
  in_progress: "In progress",
  disposed: "Disposed",
};

const LANE_ACCENTS: Record<LaneKey, string> = {
  idle: theme.secondary,
  in_progress: theme.primary,
  disposed: theme.muted,
};

function laneCards(snapshot: DaemonDashboardSnapshot, lane: LaneKey) {
  if (lane === "idle") {
    return snapshot.idle;
  }
  if (lane === "in_progress") {
    return snapshot.inProgress;
  }
  return snapshot.disposed;
}

export type DaemonDashboardAppProps = {
  store: DaemonDashboardStore;
  onQuit: () => void;
};

export function DaemonDashboardApp({ store, onQuit }: DaemonDashboardAppProps) {
  const [snapshot, setSnapshot] = useState<DaemonDashboardSnapshot>(() =>
    store.snapshot(),
  );
  const [focusedLane, setFocusedLane] = useState(1);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const { stdout } = useStdout();
  const columns = stdout?.columns ?? 100;
  const rows = stdout?.rows ?? 30;

  useEffect(() => {
    const unsubscribe = store.subscribe(() => setSnapshot(store.snapshot()));
    const timer = setInterval(() => setSnapshot(store.snapshot()), 1000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [store]);

  const pendingApprovals = snapshot.harness?.pendingApprovals ?? [];
  const headApproval = pendingApprovals[0];

  useInput((input, key) => {
    const lower = input.toLowerCase();
    if (lower === "q" || (key.ctrl && lower === "c")) {
      onQuit();
      return;
    }
    if (!key.ctrl && !key.meta && headApproval) {
      if (lower === "a") {
        store.decideApproval(headApproval.id, true);
        setSnapshot(store.snapshot());
        return;
      }
      if (lower === "d") {
        store.decideApproval(headApproval.id, false);
        setSnapshot(store.snapshot());
        return;
      }
    }
    if (lower === "l") {
      setShowDiagnostics((prev) => !prev);
      return;
    }
    if (key.leftArrow) {
      setFocusedLane((prev) => (prev + LANES.length - 1) % LANES.length);
    } else if (key.rightArrow) {
      setFocusedLane((prev) => (prev + 1) % LANES.length);
    }
  });

  const wide = columns >= WIDE_COLUMNS;
  const diagnosticRows = showDiagnostics
    ? Math.min(8, snapshot.diagnostics.length + 1)
    : 0;
  const approvalBannerRows = headApproval ? 4 : 0;
  const headerFooterRows = 8 + approvalBannerRows;
  const availableRows = Math.max(4, rows - headerFooterRows - diagnosticRows);
  const maxVisiblePerLane = Math.max(1, Math.floor(availableRows / 4));

  return (
    <Box flexDirection="column" width={columns}>
      <Header snapshot={snapshot} />
      {headApproval ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={theme.warning}
          paddingX={1}
          marginBottom={1}
        >
          <Text wrap="truncate-end">
            <Text bold color={theme.warning}>
              Approval queue
            </Text>
            <Text color={theme.muted}>
              {pendingApprovals.length > 1
                ? ` (1 of ${pendingApprovals.length})`
                : " (1 pending)"}
            </Text>
            {" \u00b7 "}
            <Text bold>{headApproval.title}</Text>
            {headApproval.toolName ? (
              <Text color={theme.info}>{` [${headApproval.toolName}]`}</Text>
            ) : null}
            {headApproval.profileId ? (
              <Text color={theme.secondary}>
                {` (${headApproval.profileId})`}
              </Text>
            ) : null}
            <Text color={theme.muted}>
              {` \u00b7 ${formatElapsed(headApproval.createdAt, snapshot.now)} ago \u00b7 `}
            </Text>
            <Text bold color={theme.success}>
              a approve
            </Text>
            <Text color={theme.muted}>{" \u00b7 "}</Text>
            <Text bold color={theme.error}>
              d deny
            </Text>
          </Text>
        </Box>
      ) : null}
      {wide ? (
        <Box flexDirection="row" gap={1}>
          {LANES.map((lane) => (
            <Lane
              key={lane}
              title={LANE_TITLES[lane]}
              accent={LANE_ACCENTS[lane]}
              cards={laneCards(snapshot, lane)}
              now={snapshot.now}
              width={Math.floor(columns / 3) - 1}
              maxVisible={maxVisiblePerLane}
              selectedKey={undefined}
            />
          ))}
        </Box>
      ) : (
        <Box flexDirection="column">
          <Text color={theme.muted}>
            {LANES.map((lane, index) => {
              const active = index === focusedLane;
              const label = `${LANE_TITLES[lane]} (${laneCards(snapshot, lane).length})`;
              return active ? `[${label}]  ` : `${label}  `;
            }).join("")}
          </Text>
          <Lane
            title={LANE_TITLES[LANES[focusedLane]!]}
            accent={LANE_ACCENTS[LANES[focusedLane]!]}
            cards={laneCards(snapshot, LANES[focusedLane]!)}
            now={snapshot.now}
            width={columns - 1}
            maxVisible={maxVisiblePerLane * 2}
            selectedKey={undefined}
          />
        </Box>
      )}
      {showDiagnostics ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={theme.muted}
          paddingX={1}
        >
          <Text bold color={theme.muted}>
            Diagnostics
          </Text>
          {snapshot.diagnostics
            .slice(-diagnosticRows + 1)
            .map((line, index) => (
              <Text key={index} color={theme.muted} wrap="truncate-end">
                {line}
              </Text>
            ))}
        </Box>
      ) : null}
      <Footer
        showingDiagnostics={showDiagnostics}
        hasPendingApproval={pendingApprovals.length > 0}
      />
    </Box>
  );
}
