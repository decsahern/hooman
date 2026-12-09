import { Box, Text } from "ink";
import { theme } from "../../core/theme.js";

export function Footer({
  showingDiagnostics,
  hasPendingApproval = false,
}: {
  showingDiagnostics: boolean;
  hasPendingApproval?: boolean;
}) {
  return (
    <Box marginTop={1}>
      <Text color={theme.muted}>
        {hasPendingApproval ? (
          <>
            <Text bold color={theme.warning}>
              {"a approve \u00b7 d deny"}
            </Text>
            {"  "}
          </>
        ) : null}
        {"\u2191\u2193 select  \u2190\u2192 lane  L "}
        {showingDiagnostics ? "hide" : "show"}
        {" diagnostics  Q / Ctrl+C stop daemon"}
      </Text>
    </Box>
  );
}
