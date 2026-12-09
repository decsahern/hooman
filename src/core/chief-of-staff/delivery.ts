const DEFAULT_DELIVERY_TIMEOUT_MS = 10_000;
const SLACK_HEADER_MAX_LEN = 150;
const SLACK_SECTION_MAX_LEN = 2_900;

export const DELIVERY_CHANNELS = ["slack", "teams", "email"] as const;
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];

export type DeliverChiefOfStaffDigestOptions = {
  channel: DeliveryChannel;
  webhookUrl: string;
  title: string;
  markdown: string;
  apiKey?: string;
  from?: string;
  to?: string | string[];
  dryRun?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export type DeliverChiefOfStaffDigestResult = {
  ok: boolean;
  channel: DeliveryChannel;
  dryRun: boolean;
  statusCode?: number;
  payload: Record<string, unknown>;
  error?: string;
};

export type ApprovalAlertRiskTier = "standard" | "elevated" | "high";

export type ApprovalAlertInput = {
  approvalId: string;
  title: string;
  toolName?: string;
  profileId?: string;
  actor?: string;
  riskTier?: ApprovalAlertRiskTier;
  summary?: string;
  actionUrl?: string;
  requestedAt?: string;
};

export type FormattedApprovalAlert = {
  title: string;
  markdown: string;
};

function chunkText(text: string, maxLen: number): string[] {
  const clean = text.trim();
  if (!clean) {
    return ["(empty)"];
  }
  if (clean.length <= maxLen) {
    return [clean];
  }
  const chunks: string[] = [];
  let remaining = clean;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf("\n", maxLen);
    if (cut < Math.floor(maxLen / 2)) {
      cut = maxLen;
    }
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function markdownToSimpleHtml(title: string, markdown: string): string {
  const escapedTitle = escapeHtml(title);
  const bodyHtml = markdown
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return "";
      }
      if (trimmed.startsWith("### ")) {
        return `<h3>${escapeHtml(trimmed.slice(4))}</h3>`;
      }
      if (trimmed.startsWith("## ")) {
        return `<h2>${escapeHtml(trimmed.slice(3))}</h2>`;
      }
      if (trimmed.startsWith("# ")) {
        return `<h1>${escapeHtml(trimmed.slice(2))}</h1>`;
      }
      if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
        return `<p>&bull; ${escapeHtml(trimmed.slice(2))}</p>`;
      }
      return `<p>${escapeHtml(trimmed)}</p>`;
    })
    .filter(Boolean)
    .join("\n");

  return `<!doctype html><html><body><h1>${escapedTitle}</h1>\n${bodyHtml}</body></html>`;
}

/**
 * Formats an Incoming Webhook JSON payload with Block Kit sections for Slack.
 */
export function buildSlackDigestPayload(
  title: string,
  markdown: string,
): Record<string, unknown> {
  const safeTitle =
    title.trim().slice(0, SLACK_HEADER_MAX_LEN) || "Chief-of-Staff Digest";
  const sections = chunkText(markdown, SLACK_SECTION_MAX_LEN).map((chunk) => ({
    type: "section",
    text: {
      type: "mrkdwn",
      text: chunk,
    },
  }));

  return {
    text: `${safeTitle}\n\n${markdown}`,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: safeTitle,
          emoji: true,
        },
      },
      ...sections,
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `Delivered by Hooman Chief-of-Staff · ${new Date().toISOString()}`,
          },
        ],
      },
    ],
  };
}

/**
 * Formats an Adaptive Card webhook payload compatible with Microsoft Teams.
 */
export function buildTeamsDigestPayload(
  title: string,
  markdown: string,
): Record<string, unknown> {
  const safeTitle = title.trim() || "Chief-of-Staff Digest";
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              text: safeTitle,
              weight: "Bolder",
              size: "Large",
              wrap: true,
            },
            {
              type: "TextBlock",
              text: markdown,
              wrap: true,
            },
          ],
        },
      },
    ],
  };
}

/**
 * Formats an email payload compatible with the Resend API (`POST /emails`)
 * as well as generic JSON email webhooks.
 */
export function buildEmailDigestPayload(options: {
  title: string;
  markdown: string;
  from?: string;
  to?: string | string[];
}): Record<string, unknown> {
  const subject = options.title.trim() || "Chief-of-Staff Digest";
  const toList = Array.isArray(options.to)
    ? options.to.map((entry) => entry.trim()).filter(Boolean)
    : options.to?.trim()
      ? [options.to.trim()]
      : [];

  return {
    ...(options.from?.trim() ? { from: options.from.trim() } : {}),
    ...(toList.length > 0 ? { to: toList } : {}),
    subject,
    text: options.markdown,
    html: markdownToSimpleHtml(subject, options.markdown),
  };
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Builds and optionally posts a Chief-of-Staff digest or alert to Slack,
 * Microsoft Teams, or Email (Resend API / generic JSON webhook).
 * Never throws on network errors; returns a structured delivery result.
 */
export async function deliverChiefOfStaffDigest(
  options: DeliverChiefOfStaffDigestOptions,
): Promise<DeliverChiefOfStaffDigestResult> {
  const payload =
    options.channel === "slack"
      ? buildSlackDigestPayload(options.title, options.markdown)
      : options.channel === "teams"
        ? buildTeamsDigestPayload(options.title, options.markdown)
        : buildEmailDigestPayload({
            title: options.title,
            markdown: options.markdown,
            from: options.from,
            to: options.to,
          });

  if (options.dryRun) {
    return {
      ok: true,
      channel: options.channel,
      dryRun: true,
      payload,
    };
  }

  const webhookUrl = options.webhookUrl.trim();
  if (!isValidHttpUrl(webhookUrl)) {
    return {
      ok: false,
      channel: options.channel,
      dryRun: false,
      payload,
      error: `Invalid delivery webhook URL: "${options.webhookUrl}"`,
    };
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (options.apiKey?.trim()) {
      headers.Authorization = `Bearer ${options.apiKey.trim()}`;
    }

    const response = await fetchFn(webhookUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        ok: false,
        channel: options.channel,
        dryRun: false,
        statusCode: response.status,
        payload,
        error: `${options.channel} delivery failed with HTTP ${response.status}`,
      };
    }

    return {
      ok: true,
      channel: options.channel,
      dryRun: false,
      statusCode: response.status,
      payload,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      channel: options.channel,
      dryRun: false,
      payload,
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Formats a concise, actionable approval alert ready for proactive delivery
 * via `deliverChiefOfStaffDigest`.
 */
export function formatApprovalAlert(
  input: ApprovalAlertInput,
): FormattedApprovalAlert {
  const riskTier = input.riskTier ?? "standard";
  const riskBadge =
    riskTier === "high"
      ? "[HIGH RISK]"
      : riskTier === "elevated"
        ? "[ELEVATED]"
        : "[STANDARD]";
  const title = `Approval required ${riskBadge}: ${input.title.trim()}`;
  const requestedAt = input.requestedAt ?? new Date().toISOString();

  const lines: string[] = [
    `## Approval Request (${input.approvalId})`,
    `- **Action**: ${input.title.trim()}`,
    `- **Risk tier**: ${riskTier}`,
    ...(input.toolName ? [`- **Tool**: \`${input.toolName}\``] : []),
    ...(input.profileId ? [`- **Profile**: \`${input.profileId}\``] : []),
    ...(input.actor ? [`- **Requested by**: ${input.actor}`] : []),
    `- **Requested at**: ${requestedAt}`,
    ...(input.summary?.trim() ? ["", "### Summary", input.summary.trim()] : []),
    "",
    input.actionUrl?.trim()
      ? `Review and decide: ${input.actionUrl.trim()}`
      : "Review and approve or deny this request in Hooman Cockpit or the Daemon TUI.",
  ];

  return {
    title,
    markdown: lines.join("\n"),
  };
}
