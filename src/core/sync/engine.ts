import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  KnowledgeAuthority,
  KnowledgeEntityType,
  KnowledgeRecordInput,
  KnowledgeScope,
  RecordVisibility,
} from "../knowledge/schema.js";
import { getCwd } from "../utils/cwd-context.js";
import { APP_FOLDER } from "../utils/paths.js";
import {
  DEFAULT_NANGO_HOST,
  getOAuthToken,
  loadOAuthTokens,
  oauthTokensPath,
  refreshOAuthToken,
  resolveZendeskBaseUrl,
  type OAuthProviderId,
} from "./oauth.js";

export type SyncVisibility = RecordVisibility;

export type SyncItem = {
  externalId: string;
  source: string;
  title: string;
  body: string;
  entityType: KnowledgeEntityType;
  sourceUrl?: string;
  updatedAt?: string;
  tags?: string[];
  visibility?: SyncVisibility;
  allowedRoles?: string[];
  allowedActors?: string[];
  sourceAcl?: Record<string, unknown>;
};

export type NangoSyncParams = {
  host?: string;
  secretKey?: string;
  providerConfigKey: string;
  connectionId: string;
  model?: string;
};

export type SlackConversationType =
  "public_channel" | "private_channel" | "mpim" | "im";

export const DEFAULT_SLACK_CONVERSATION_TYPES: readonly SlackConversationType[] =
  ["public_channel", "private_channel", "mpim", "im"];

export type SlackSyncParams = {
  types?: readonly SlackConversationType[];
  historyLimit?: number;
  includeThreads?: boolean;
  maxRepliesPerThread?: number;
};

export type ZendeskSyncParams = {
  subdomain?: string;
  includeComments?: boolean;
  startTime?: number;
};

export type SyncFetchContext = {
  token: string;
  cursor?: string;
  fetchImpl?: typeof fetch;
  limit?: number;
  apiBaseUrl?: string;
  nango?: NangoSyncParams;
  slack?: SlackSyncParams;
  zendesk?: ZendeskSyncParams;
  env?: NodeJS.ProcessEnv;
};

export type SyncFetchResult = {
  items: SyncItem[];
  nextCursor?: string;
};

export type SyncAdapter = {
  id: string;
  providerId: OAuthProviderId;
  label: string;
  fetchSince(context: SyncFetchContext): Promise<SyncFetchResult>;
};

export type SyncKnowledgeRecordInput = KnowledgeRecordInput & {
  visibility?: SyncVisibility;
  allowedRoles?: string[];
  allowedActors?: string[];
  sourceAcl?: Record<string, unknown>;
};

/**
 * Minimal sink interface satisfied by `KnowledgeStore` (both before and after
 * per-document ACL fields are added to `KnowledgeRecordInput`).
 */
export type SyncKnowledgeSink = {
  upsertRecord(input: SyncKnowledgeRecordInput): unknown;
};

export function buildSyncRecordId(
  adapterId: string,
  externalId: string,
): string {
  return `sync:${adapterId}:${externalId}`;
}

function extractEmails(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const matches = raw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
  if (!matches) {
    return [];
  }
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

function normalizeActors(actors: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const actor of actors) {
    const clean = actor?.trim().toLowerCase();
    if (clean) {
      seen.add(clean);
    }
  }
  return [...seen];
}

function trimBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function sanitizeErrorMessage(
  err: unknown,
  secrets: readonly (string | undefined)[] = [],
): string {
  let msg = err instanceof Error ? err.message : String(err);
  for (const secret of secrets) {
    const clean = secret?.trim();
    if (clean && clean.length >= 6) {
      msg = msg.split(clean).join("[REDACTED]");
    }
  }
  return msg;
}

async function fetchJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  label: string,
): Promise<T> {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      accept: "application/json",
      ...headers,
    },
  });
  if (!response.ok) {
    throw new Error(`${label} failed with HTTP ${response.status}.`);
  }
  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// Built-in Sync Adapters
// ---------------------------------------------------------------------------

type GmailHeader = { name?: string; value?: string };
type GmailMessageDetail = {
  id?: string;
  threadId?: string;
  snippet?: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: { headers?: GmailHeader[] };
};
type GmailListResponse = {
  messages?: Array<{ id?: string; threadId?: string }>;
  nextPageToken?: string;
};

function getHeader(
  headers: readonly GmailHeader[] | undefined,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  return headers?.find((h) => h.name?.toLowerCase() === target)?.value;
}

export const googleGmailAdapter: SyncAdapter = {
  id: "google-gmail",
  providerId: "google",
  label: "Google Gmail",
  async fetchSince({ token, cursor, fetchImpl, limit = 25, apiBaseUrl }) {
    const doFetch = fetchImpl ?? globalThis.fetch;
    const base = trimBaseUrl(apiBaseUrl ?? "https://gmail.googleapis.com");
    const listUrl = new URL(`${base}/gmail/v1/users/me/messages`);
    listUrl.searchParams.set("maxResults", String(limit));
    if (cursor) {
      listUrl.searchParams.set("pageToken", cursor);
    }

    const authHeaders = { authorization: `Bearer ${token}` };
    const listData = await fetchJson<GmailListResponse>(
      doFetch,
      listUrl.toString(),
      authHeaders,
      "Gmail list messages",
    );

    const items: SyncItem[] = [];
    for (const stub of listData.messages ?? []) {
      if (!stub.id) {
        continue;
      }
      const detailUrl = new URL(
        `${base}/gmail/v1/users/me/messages/${encodeURIComponent(stub.id)}`,
      );
      detailUrl.searchParams.set("format", "metadata");
      detailUrl.searchParams.append("metadataHeaders", "Subject");
      detailUrl.searchParams.append("metadataHeaders", "From");
      detailUrl.searchParams.append("metadataHeaders", "To");
      detailUrl.searchParams.append("metadataHeaders", "Date");

      const detail = await fetchJson<GmailMessageDetail>(
        doFetch,
        detailUrl.toString(),
        authHeaders,
        `Gmail get message ${stub.id}`,
      );

      const headers = detail.payload?.headers;
      const subject = getHeader(headers, "Subject")?.trim() || "(No subject)";
      const from = getHeader(headers, "From")?.trim();
      const to = getHeader(headers, "To")?.trim();
      const dateHeader = getHeader(headers, "Date")?.trim();
      const participants = normalizeActors([
        ...extractEmails(from),
        ...extractEmails(to),
      ]);

      const updatedAt =
        detail.internalDate && Number.isFinite(Number(detail.internalDate))
          ? new Date(Number(detail.internalDate)).toISOString()
          : dateHeader && !Number.isNaN(Date.parse(dateHeader))
            ? new Date(dateHeader).toISOString()
            : undefined;

      const bodyLines = [
        from ? `From: ${from}` : undefined,
        to ? `To: ${to}` : undefined,
        detail.snippet?.trim() || "(Empty message snippet)",
      ].filter((line): line is string => Boolean(line));

      items.push({
        externalId: detail.id ?? stub.id,
        source: "google-gmail",
        title: subject,
        body: bodyLines.join("\n"),
        entityType: "note",
        sourceUrl: `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(stub.id)}`,
        ...(updatedAt ? { updatedAt } : {}),
        tags: ["email", ...(detail.labelIds ?? []).map((l) => l.toLowerCase())],
        visibility: "restricted",
        ...(participants.length > 0 ? { allowedActors: participants } : {}),
        sourceAcl: {
          provider: "google-gmail",
          threadId: detail.threadId ?? stub.threadId,
          participants,
        },
      });
    }

    return {
      items,
      ...(listData.nextPageToken ? { nextCursor: listData.nextPageToken } : {}),
    };
  },
};

type GoogleCalendarEvent = {
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  updated?: string;
  visibility?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; displayName?: string };
  attendees?: Array<{ email?: string; displayName?: string }>;
};
type GoogleCalendarListResponse = {
  items?: GoogleCalendarEvent[];
  nextPageToken?: string;
  nextSyncToken?: string;
};

export const googleCalendarAdapter: SyncAdapter = {
  id: "google-calendar",
  providerId: "google",
  label: "Google Calendar",
  async fetchSince({ token, cursor, fetchImpl, limit = 25, apiBaseUrl }) {
    const doFetch = fetchImpl ?? globalThis.fetch;
    const base = trimBaseUrl(apiBaseUrl ?? "https://www.googleapis.com");
    const url = new URL(`${base}/calendar/v3/calendars/primary/events`);
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("maxResults", String(limit));
    if (cursor) {
      if (cursor.startsWith("syncToken:")) {
        url.searchParams.set("syncToken", cursor.slice("syncToken:".length));
      } else {
        url.searchParams.set("pageToken", cursor);
      }
    }

    const data = await fetchJson<GoogleCalendarListResponse>(
      doFetch,
      url.toString(),
      { authorization: `Bearer ${token}` },
      "Google Calendar list events",
    );

    const items: SyncItem[] = [];
    for (const event of data.items ?? []) {
      if (!event.id) {
        continue;
      }
      const start = event.start?.dateTime ?? event.start?.date ?? "unspecified";
      const end = event.end?.dateTime ?? event.end?.date;
      const attendees = normalizeActors([
        event.organizer?.email,
        ...(event.attendees ?? []).map((a) => a.email),
      ]);
      const isPublic = event.visibility === "public";

      const bodyParts = [
        `When: ${start}${end ? ` -> ${end}` : ""}`,
        event.location ? `Location: ${event.location}` : undefined,
        attendees.length > 0 ? `Attendees: ${attendees.join(", ")}` : undefined,
        event.description?.trim() || undefined,
      ].filter((line): line is string => Boolean(line));

      items.push({
        externalId: event.id,
        source: "google-calendar",
        title: event.summary?.trim() || "Untitled calendar event",
        body: bodyParts.join("\n"),
        entityType: "meeting",
        ...(event.htmlLink ? { sourceUrl: event.htmlLink } : {}),
        ...(event.updated ? { updatedAt: event.updated } : {}),
        tags: ["calendar", "meeting"],
        visibility: isPublic ? "org" : "restricted",
        ...(!isPublic && attendees.length > 0
          ? { allowedActors: attendees }
          : {}),
        sourceAcl: {
          provider: "google-calendar",
          visibility: event.visibility ?? "default",
          attendees,
        },
      });
    }

    const nextCursor = data.nextPageToken
      ? data.nextPageToken
      : data.nextSyncToken
        ? `syncToken:${data.nextSyncToken}`
        : undefined;

    return {
      items,
      ...(nextCursor ? { nextCursor } : {}),
    };
  },
};

type GraphEmailAddress = { emailAddress?: { name?: string; address?: string } };
type GraphMessage = {
  id?: string;
  subject?: string;
  bodyPreview?: string;
  receivedDateTime?: string;
  webLink?: string;
  from?: GraphEmailAddress;
  toRecipients?: GraphEmailAddress[];
};
type GraphMessagesResponse = {
  value?: GraphMessage[];
  "@odata.nextLink"?: string;
};

export const microsoftMailAdapter: SyncAdapter = {
  id: "microsoft-mail",
  providerId: "microsoft",
  label: "Microsoft 365 Mail",
  async fetchSince({ token, cursor, fetchImpl, limit = 25, apiBaseUrl }) {
    const doFetch = fetchImpl ?? globalThis.fetch;
    const base = trimBaseUrl(apiBaseUrl ?? "https://graph.microsoft.com");
    let requestUrl: string;
    if (cursor && /^https?:\/\//i.test(cursor)) {
      requestUrl = cursor;
    } else {
      const url = new URL(`${base}/v1.0/me/messages`);
      url.searchParams.set("$top", String(limit));
      url.searchParams.set(
        "$select",
        "id,subject,bodyPreview,from,toRecipients,receivedDateTime,webLink",
      );
      if (cursor) {
        url.searchParams.set("$skiptoken", cursor);
      }
      requestUrl = url.toString();
    }

    const data = await fetchJson<GraphMessagesResponse>(
      doFetch,
      requestUrl,
      { authorization: `Bearer ${token}` },
      "Microsoft Graph list messages",
    );

    const items: SyncItem[] = [];
    for (const msg of data.value ?? []) {
      if (!msg.id) {
        continue;
      }
      const fromAddr = msg.from?.emailAddress?.address;
      const toAddrs = (msg.toRecipients ?? [])
        .map((r) => r.emailAddress?.address)
        .filter((a): a is string => Boolean(a));
      const participants = normalizeActors([fromAddr, ...toAddrs]);

      const bodyParts = [
        fromAddr ? `From: ${fromAddr}` : undefined,
        toAddrs.length > 0 ? `To: ${toAddrs.join(", ")}` : undefined,
        msg.bodyPreview?.trim() || "(Empty preview)",
      ].filter((line): line is string => Boolean(line));

      items.push({
        externalId: msg.id,
        source: "microsoft-mail",
        title: msg.subject?.trim() || "(No subject)",
        body: bodyParts.join("\n"),
        entityType: "note",
        ...(msg.webLink ? { sourceUrl: msg.webLink } : {}),
        ...(msg.receivedDateTime ? { updatedAt: msg.receivedDateTime } : {}),
        tags: ["email", "microsoft-365"],
        visibility: "restricted",
        ...(participants.length > 0 ? { allowedActors: participants } : {}),
        sourceAcl: {
          provider: "microsoft-mail",
          participants,
        },
      });
    }

    return {
      items,
      ...(data["@odata.nextLink"]
        ? { nextCursor: data["@odata.nextLink"] }
        : {}),
    };
  },
};

type SlackChannel = {
  id?: string;
  name?: string;
  user?: string;
  creator?: string;
  is_private?: boolean;
  is_im?: boolean;
  is_mpim?: boolean;
  topic?: { value?: string };
  purpose?: { value?: string };
};
type SlackConversationsListResponse = {
  ok?: boolean;
  error?: string;
  channels?: SlackChannel[];
  response_metadata?: { next_cursor?: string };
};
type SlackMessage = {
  ts?: string;
  thread_ts?: string;
  user?: string;
  text?: string;
  reply_count?: number;
};
type SlackHistoryResponse = {
  ok?: boolean;
  error?: string;
  messages?: SlackMessage[];
};
type SlackMembersResponse = {
  ok?: boolean;
  error?: string;
  members?: string[];
  response_metadata?: { next_cursor?: string };
};
type SlackUsersListResponse = {
  ok?: boolean;
  error?: string;
  members?: Array<{
    id?: string;
    name?: string;
    real_name?: string;
    profile?: {
      email?: string;
      display_name?: string;
      real_name?: string;
    };
  }>;
  response_metadata?: { next_cursor?: string };
};
type SlackUserInfo = {
  id: string;
  email?: string;
  name?: string;
};

async function fetchSlackUserDirectory(
  doFetch: typeof fetch,
  base: string,
  authHeaders: Record<string, string>,
): Promise<Map<string, SlackUserInfo>> {
  const users = new Map<string, SlackUserInfo>();
  let nextCursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    try {
      const url = new URL(`${base}/users.list`);
      url.searchParams.set("limit", "200");
      if (nextCursor) {
        url.searchParams.set("cursor", nextCursor);
      }
      const data = await fetchJson<SlackUsersListResponse>(
        doFetch,
        url.toString(),
        authHeaders,
        "Slack users.list",
      );
      if (data.ok === false || !Array.isArray(data.members)) {
        break;
      }
      for (const member of data.members) {
        const id = member.id?.trim();
        if (!id) {
          continue;
        }
        const email = member.profile?.email?.trim().toLowerCase() || undefined;
        const name =
          member.profile?.display_name?.trim() ||
          member.profile?.real_name?.trim() ||
          member.real_name?.trim() ||
          member.name?.trim() ||
          undefined;
        users.set(id, {
          id,
          ...(email ? { email } : {}),
          ...(name ? { name } : {}),
        });
      }
      nextCursor = data.response_metadata?.next_cursor?.trim() || undefined;
      if (!nextCursor) {
        break;
      }
    } catch {
      break;
    }
  }
  return users;
}

async function fetchSlackChannelMembers(
  doFetch: typeof fetch,
  base: string,
  authHeaders: Record<string, string>,
  channelId: string,
): Promise<string[] | undefined> {
  const members: string[] = [];
  let nextCursor: string | undefined;
  let fetchedAnyPage = false;

  for (let page = 0; page < 10; page++) {
    try {
      const url = new URL(`${base}/conversations.members`);
      url.searchParams.set("channel", channelId);
      url.searchParams.set("limit", "200");
      if (nextCursor) {
        url.searchParams.set("cursor", nextCursor);
      }
      const data = await fetchJson<SlackMembersResponse>(
        doFetch,
        url.toString(),
        authHeaders,
        `Slack conversations.members ${channelId}`,
      );
      if (data.ok === false || !Array.isArray(data.members)) {
        return fetchedAnyPage ? members : undefined;
      }
      fetchedAnyPage = true;
      for (const memberId of data.members) {
        const clean = memberId?.trim();
        if (clean) {
          members.push(clean);
        }
      }
      nextCursor = data.response_metadata?.next_cursor?.trim() || undefined;
      if (!nextCursor) {
        break;
      }
    } catch {
      return fetchedAnyPage ? members : undefined;
    }
  }
  return fetchedAnyPage ? [...new Set(members)] : undefined;
}

async function fetchSlackThreadReplies(
  doFetch: typeof fetch,
  base: string,
  authHeaders: Record<string, string>,
  channelId: string,
  threadTs: string,
  limit: number,
): Promise<SlackMessage[]> {
  try {
    const url = new URL(`${base}/conversations.replies`);
    url.searchParams.set("channel", channelId);
    url.searchParams.set("ts", threadTs);
    url.searchParams.set("limit", String(limit));
    const data = await fetchJson<SlackHistoryResponse>(
      doFetch,
      url.toString(),
      authHeaders,
      `Slack conversations.replies ${channelId}:${threadTs}`,
    );
    if (data.ok === false || !Array.isArray(data.messages)) {
      return [];
    }
    return data.messages.filter(
      (reply) =>
        reply.ts && reply.ts !== threadTs && Boolean(reply.text?.trim()),
    );
  } catch {
    return [];
  }
}

function classifySlackConversation(channel: SlackChannel): {
  kind: SlackConversationType;
  tag: "slack:dm" | "slack:mpim" | "slack:private" | "slack:public";
  isRestricted: boolean;
} {
  if (channel.is_im) {
    return { kind: "im", tag: "slack:dm", isRestricted: true };
  }
  if (channel.is_mpim) {
    return { kind: "mpim", tag: "slack:mpim", isRestricted: true };
  }
  if (channel.is_private) {
    return {
      kind: "private_channel",
      tag: "slack:private",
      isRestricted: true,
    };
  }
  return { kind: "public_channel", tag: "slack:public", isRestricted: false };
}

function resolveSlackActorsFromUserIds(
  userIds: readonly (string | undefined)[],
  userDirectory: ReadonlyMap<string, SlackUserInfo>,
): string[] {
  const expanded: Array<string | undefined> = [];
  for (const rawId of userIds) {
    const uid = rawId?.trim();
    if (!uid) {
      continue;
    }
    expanded.push(uid);
    const info = userDirectory.get(uid);
    if (info?.email) {
      expanded.push(info.email);
    }
  }
  return normalizeActors(expanded);
}

function formatSlackAuthor(
  userId: string | undefined,
  userDirectory: ReadonlyMap<string, SlackUserInfo>,
): string | undefined {
  const uid = userId?.trim();
  if (!uid) {
    return undefined;
  }
  const info = userDirectory.get(uid);
  if (info?.name && info.name !== uid) {
    return `${info.name} (${uid})`;
  }
  if (info?.email) {
    return `${info.email} (${uid})`;
  }
  return uid;
}

export const slackChannelsAdapter: SyncAdapter = {
  id: "slack-channels",
  providerId: "slack",
  label: "Slack Conversations",
  async fetchSince({
    token,
    cursor,
    fetchImpl,
    limit = 25,
    apiBaseUrl,
    slack,
  }) {
    const doFetch = fetchImpl ?? globalThis.fetch;
    const base = trimBaseUrl(apiBaseUrl ?? "https://slack.com/api");
    const requestedTypes =
      slack?.types && slack.types.length > 0
        ? slack.types
        : DEFAULT_SLACK_CONVERSATION_TYPES;
    const historyLimit = Math.max(1, slack?.historyLimit ?? 10);
    const includeThreads = slack?.includeThreads !== false;
    const maxRepliesPerThread = Math.max(1, slack?.maxRepliesPerThread ?? 50);

    const listUrl = new URL(`${base}/conversations.list`);
    listUrl.searchParams.set("types", requestedTypes.join(","));
    listUrl.searchParams.set("limit", String(limit));
    if (cursor) {
      listUrl.searchParams.set("cursor", cursor);
    }

    const authHeaders = { authorization: `Bearer ${token}` };
    const listData = await fetchJson<SlackConversationsListResponse>(
      doFetch,
      listUrl.toString(),
      authHeaders,
      "Slack conversations.list",
    );
    if (listData.ok === false) {
      throw new Error(
        `Slack conversations.list returned error: ${listData.error ?? "unknown_error"}.`,
      );
    }

    // Best-effort user directory lookup (maps Slack user IDs -> email & display name).
    const userDirectory = await fetchSlackUserDirectory(
      doFetch,
      base,
      authHeaders,
    );

    const items: SyncItem[] = [];
    for (const channel of listData.channels ?? []) {
      if (!channel.id) {
        continue;
      }
      const {
        kind,
        tag: kindTag,
        isRestricted,
      } = classifySlackConversation(channel);
      const dmPeerInfo = channel.user
        ? userDirectory.get(channel.user)
        : undefined;
      const channelName =
        kind === "im"
          ? dmPeerInfo?.name ||
            dmPeerInfo?.email ||
            channel.name?.trim() ||
            channel.user ||
            channel.id
          : channel.name?.trim() || channel.id;

      // Resolve exact member roster for restricted conversations (private channels, MPIMs, 1:1 DMs).
      const resolvedMemberIds = isRestricted
        ? await fetchSlackChannelMembers(doFetch, base, authHeaders, channel.id)
        : undefined;

      let recentMessages: SlackMessage[] = [];
      try {
        const histUrl = new URL(`${base}/conversations.history`);
        histUrl.searchParams.set("channel", channel.id);
        histUrl.searchParams.set("limit", String(historyLimit));
        const hist = await fetchJson<SlackHistoryResponse>(
          doFetch,
          histUrl.toString(),
          authHeaders,
          `Slack conversations.history ${channel.id}`,
        );
        if (hist.ok !== false && Array.isArray(hist.messages)) {
          recentMessages = hist.messages;
        }
      } catch {
        // Channel history may be unavailable when the bot isn't a member; fall back to metadata.
      }

      const source =
        kind === "im"
          ? `slack:dm:${channelName}`
          : kind === "mpim"
            ? `slack:mpim:${channelName}`
            : `slack:#${channelName}`;
      const contextTag =
        kind === "im"
          ? `dm:${channel.user ?? channel.id}`
          : `channel:${channelName}`;

      if (recentMessages.length > 0) {
        // Collect conversation-level authors for IM fallback when conversations.members isn't available.
        const conversationAuthors = recentMessages
          .map((m) => m.user)
          .filter((u): u is string => Boolean(u?.trim()));

        for (const msg of recentMessages) {
          const text = msg.text?.trim();
          if (!msg.ts || !text) {
            continue;
          }

          const replies =
            includeThreads && (msg.reply_count ?? 0) > 0
              ? await fetchSlackThreadReplies(
                  doFetch,
                  base,
                  authHeaders,
                  channel.id,
                  msg.ts,
                  maxRepliesPerThread,
                )
              : [];

          const tsSec = Number(msg.ts.split(".")[0]);
          const updatedAt =
            Number.isFinite(tsSec) && tsSec > 0
              ? new Date(tsSec * 1000).toISOString()
              : undefined;

          let participantIds: string[] = [];
          if (isRestricted) {
            if (resolvedMemberIds && resolvedMemberIds.length > 0) {
              participantIds =
                kind === "im"
                  ? [
                      ...new Set(
                        [...resolvedMemberIds, channel.user].filter(
                          (id): id is string => Boolean(id?.trim()),
                        ),
                      ),
                    ]
                  : [...resolvedMemberIds];
            } else {
              const fallbackIds =
                kind === "im"
                  ? [
                      channel.user,
                      ...conversationAuthors,
                      ...replies.map((r) => r.user),
                    ]
                  : [msg.user, ...replies.map((r) => r.user)];
              participantIds = [
                ...new Set(
                  fallbackIds.filter((id): id is string => Boolean(id?.trim())),
                ),
              ];
            }
          }

          const allowedActors = isRestricted
            ? resolveSlackActorsFromUserIds(participantIds, userDirectory)
            : undefined;

          const authorLabel = formatSlackAuthor(msg.user, userDirectory);
          const rootLine = authorLabel ? `[${authorLabel}] ${text}` : text;
          const body =
            replies.length > 0
              ? [
                  rootLine,
                  "Thread replies:",
                  ...replies.map((reply) => {
                    const replyAuthor = formatSlackAuthor(
                      reply.user,
                      userDirectory,
                    );
                    const replyText = reply.text?.trim() ?? "";
                    return replyAuthor
                      ? `- [${replyAuthor}] ${replyText}`
                      : `- ${replyText}`;
                  }),
                ].join("\n")
              : rootLine;

          const titlePrefix =
            kind === "im"
              ? `DM (${channelName})`
              : kind === "mpim"
                ? `Group DM (${channelName})`
                : `#${channelName}`;

          items.push({
            externalId: `${channel.id}:${msg.ts}`,
            source,
            title: `${titlePrefix}: ${text.slice(0, 72)}`,
            body,
            entityType: "note",
            ...(updatedAt ? { updatedAt } : {}),
            tags: [
              "slack",
              kindTag,
              contextTag,
              ...(replies.length > 0 ? ["slack:thread"] : []),
            ],
            visibility: isRestricted ? "restricted" : "org",
            ...(allowedActors && allowedActors.length > 0
              ? { allowedActors }
              : {}),
            sourceAcl: {
              provider: "slack",
              channelId: channel.id,
              channelName,
              conversationType: kind,
              isPrivate: isRestricted,
              ...(isRestricted && participantIds.length > 0
                ? { memberIds: participantIds }
                : {}),
              ...(replies.length > 0
                ? { threadTs: msg.ts, replyCount: replies.length }
                : {}),
            },
          });
        }
      } else {
        const participantIds = isRestricted
          ? [
              ...new Set(
                [
                  ...(resolvedMemberIds ?? []),
                  ...(kind === "im" ? [channel.user] : []),
                ].filter((id): id is string => Boolean(id?.trim())),
              ),
            ]
          : [];
        const allowedActors = isRestricted
          ? resolveSlackActorsFromUserIds(participantIds, userDirectory)
          : undefined;

        const summary = [
          channel.topic?.value?.trim()
            ? `Topic: ${channel.topic.value.trim()}`
            : undefined,
          channel.purpose?.value?.trim()
            ? `Purpose: ${channel.purpose.value.trim()}`
            : undefined,
        ]
          .filter((s): s is string => Boolean(s))
          .join("\n");
        const title =
          kind === "im"
            ? `Slack DM (${channelName})`
            : kind === "mpim"
              ? `Slack group DM (${channelName})`
              : `Slack channel #${channelName}`;
        items.push({
          externalId: channel.id,
          source,
          title,
          body: summary || `${title} (${channel.id}).`,
          entityType: "note",
          tags: ["slack", kindTag, contextTag],
          visibility: isRestricted ? "restricted" : "org",
          ...(allowedActors && allowedActors.length > 0
            ? { allowedActors }
            : {}),
          sourceAcl: {
            provider: "slack",
            channelId: channel.id,
            channelName,
            conversationType: kind,
            isPrivate: isRestricted,
            ...(isRestricted && participantIds.length > 0
              ? { memberIds: participantIds }
              : {}),
          },
        });
      }
    }

    const nextCursor = listData.response_metadata?.next_cursor?.trim();
    return {
      items,
      ...(nextCursor ? { nextCursor } : {}),
    };
  },
};

type HubSpotObject = {
  id?: string;
  updatedAt?: string;
  properties?: Record<string, string | null | undefined>;
};
type HubSpotListResponse = {
  results?: HubSpotObject[];
  paging?: { next?: { after?: string } };
};

export const hubspotCrmAdapter: SyncAdapter = {
  id: "hubspot-crm",
  providerId: "hubspot",
  label: "HubSpot CRM",
  async fetchSince({ token, cursor, fetchImpl, limit = 25, apiBaseUrl }) {
    const doFetch = fetchImpl ?? globalThis.fetch;
    const base = trimBaseUrl(apiBaseUrl ?? "https://api.hubapi.com");
    const authHeaders = { authorization: `Bearer ${token}` };

    const dealsUrl = new URL(`${base}/crm/v3/objects/deals`);
    dealsUrl.searchParams.set("limit", String(limit));
    dealsUrl.searchParams.set(
      "properties",
      "dealname,dealstage,amount,closedate,hubspot_owner_id",
    );
    if (cursor) {
      dealsUrl.searchParams.set("after", cursor);
    }

    const dealsData = await fetchJson<HubSpotListResponse>(
      doFetch,
      dealsUrl.toString(),
      authHeaders,
      "HubSpot list deals",
    );

    const items: SyncItem[] = [];
    for (const deal of dealsData.results ?? []) {
      if (!deal.id) {
        continue;
      }
      const props = deal.properties ?? {};
      const name = props.dealname?.trim() || `Deal ${deal.id}`;
      const bodyLines = [
        props.dealstage ? `Stage: ${props.dealstage}` : undefined,
        props.amount ? `Amount: ${props.amount}` : undefined,
        props.closedate ? `Close date: ${props.closedate}` : undefined,
      ].filter((line): line is string => Boolean(line));

      items.push({
        externalId: `deal:${deal.id}`,
        source: "hubspot-crm",
        title: name,
        body: bodyLines.join("\n") || `HubSpot deal ${name}`,
        entityType: "company",
        ...(deal.updatedAt ? { updatedAt: deal.updatedAt } : {}),
        tags: [
          "crm",
          "hubspot",
          "deal",
          ...(props.dealstage ? [props.dealstage.toLowerCase()] : []),
        ],
        visibility: "role",
        allowedRoles: ["admin", "operator", "approver"],
        sourceAcl: {
          provider: "hubspot",
          objectType: "deal",
          ownerId: props.hubspot_owner_id ?? undefined,
        },
      });
    }

    // On the initial page, also fetch CRM contacts if the endpoint is available.
    if (!cursor) {
      try {
        const contactsUrl = new URL(`${base}/crm/v3/objects/contacts`);
        contactsUrl.searchParams.set("limit", String(limit));
        contactsUrl.searchParams.set(
          "properties",
          "firstname,lastname,email,company,jobtitle",
        );
        const contactsData = await fetchJson<HubSpotListResponse>(
          doFetch,
          contactsUrl.toString(),
          authHeaders,
          "HubSpot list contacts",
        );
        for (const contact of contactsData.results ?? []) {
          if (!contact.id) {
            continue;
          }
          const props = contact.properties ?? {};
          const fullName = [props.firstname?.trim(), props.lastname?.trim()]
            .filter(Boolean)
            .join(" ");
          const title =
            fullName || props.email?.trim() || `Contact ${contact.id}`;
          const bodyLines = [
            props.email ? `Email: ${props.email}` : undefined,
            props.company ? `Company: ${props.company}` : undefined,
            props.jobtitle ? `Title: ${props.jobtitle}` : undefined,
          ].filter((line): line is string => Boolean(line));

          items.push({
            externalId: `contact:${contact.id}`,
            source: "hubspot-crm",
            title,
            body: bodyLines.join("\n") || `HubSpot contact ${title}`,
            entityType: "person",
            ...(contact.updatedAt ? { updatedAt: contact.updatedAt } : {}),
            tags: ["crm", "hubspot", "contact"],
            visibility: "role",
            allowedRoles: ["admin", "operator", "approver"],
            sourceAcl: {
              provider: "hubspot",
              objectType: "contact",
              email: props.email ?? undefined,
            },
          });
        }
      } catch {
        // Contacts scope/endpoint may not be granted; preserve synced deals.
      }
    }

    const nextCursor = dealsData.paging?.next?.after;
    return {
      items,
      ...(nextCursor ? { nextCursor } : {}),
    };
  },
};

type NangoRecordEntry = {
  id?: string | number;
  title?: string;
  name?: string;
  subject?: string;
  body?: string;
  description?: string;
  content?: string;
  summary?: string;
  url?: string;
  entityType?: KnowledgeEntityType;
  updated_at?: string;
  updatedAt?: string;
  tags?: string[];
  visibility?: SyncVisibility;
  allowedRoles?: string[];
  allowedActors?: string[];
  _nango_metadata?: {
    last_modified_at?: string;
    cursor?: string;
  };
};
type NangoRecordsResponse = {
  records?: NangoRecordEntry[];
  next_cursor?: string | null;
};

export const nangoRecordsAdapter: SyncAdapter = {
  id: "nango-records",
  providerId: "nango",
  label: "Nango Unified Records",
  async fetchSince({
    token,
    cursor,
    fetchImpl,
    limit = 50,
    apiBaseUrl,
    nango,
  }) {
    const doFetch = fetchImpl ?? globalThis.fetch;
    const providerConfigKey =
      nango?.providerConfigKey?.trim() ||
      process.env.NANGO_PROVIDER_CONFIG_KEY?.trim();
    const connectionId =
      nango?.connectionId?.trim() || process.env.NANGO_CONNECTION_ID?.trim();
    if (!providerConfigKey || !connectionId) {
      throw new Error(
        "Nango records sync requires providerConfigKey and connectionId (via options.nango or NANGO_PROVIDER_CONFIG_KEY / NANGO_CONNECTION_ID).",
      );
    }

    const model =
      nango?.model?.trim() || process.env.NANGO_MODEL?.trim() || "Document";
    const base = trimBaseUrl(
      nango?.host ?? apiBaseUrl ?? process.env.NANGO_HOST ?? DEFAULT_NANGO_HOST,
    );
    const url = new URL(`${base}/records`);
    url.searchParams.set("model", model);
    url.searchParams.set("limit", String(limit));
    if (cursor) {
      url.searchParams.set("cursor", cursor);
    }

    const data = await fetchJson<NangoRecordsResponse>(
      doFetch,
      url.toString(),
      {
        authorization: `Bearer ${nango?.secretKey ?? token}`,
        "provider-config-key": providerConfigKey,
        "connection-id": connectionId,
      },
      `Nango list records (${providerConfigKey}/${model})`,
    );

    const items: SyncItem[] = [];
    for (const rec of data.records ?? []) {
      if (rec.id === undefined || rec.id === null || String(rec.id) === "") {
        continue;
      }
      const externalId = `${providerConfigKey}:${model}:${String(rec.id)}`;
      const title =
        rec.title?.trim() ||
        rec.name?.trim() ||
        rec.subject?.trim() ||
        `${providerConfigKey} ${model} ${String(rec.id)}`;
      const body =
        rec.body?.trim() ||
        rec.content?.trim() ||
        rec.description?.trim() ||
        rec.summary?.trim() ||
        title;
      const updatedAt =
        rec.updatedAt ??
        rec.updated_at ??
        rec._nango_metadata?.last_modified_at;

      items.push({
        externalId,
        source: `nango:${providerConfigKey}`,
        title,
        body,
        entityType: rec.entityType ?? "note",
        ...(rec.url ? { sourceUrl: rec.url } : {}),
        ...(updatedAt ? { updatedAt } : {}),
        tags: [
          "nango",
          providerConfigKey.toLowerCase(),
          model.toLowerCase(),
          ...(rec.tags ?? []),
        ],
        visibility: rec.visibility ?? "org",
        ...(rec.allowedRoles ? { allowedRoles: rec.allowedRoles } : {}),
        ...(rec.allowedActors ? { allowedActors: rec.allowedActors } : {}),
        sourceAcl: {
          provider: "nango",
          providerConfigKey,
          connectionId,
          model,
        },
      });
    }

    const nextCursor = data.next_cursor?.trim() || undefined;
    return {
      items,
      ...(nextCursor ? { nextCursor } : {}),
    };
  },
};

type ZendeskUser = {
  id?: number | string;
  name?: string;
  email?: string;
};
type ZendeskOrganization = {
  id?: number | string;
  name?: string;
};
type ZendeskTicket = {
  id?: number | string;
  subject?: string;
  description?: string;
  status?: string;
  priority?: string | null;
  type?: string | null;
  is_public?: boolean;
  tags?: string[];
  url?: string;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
  requester_id?: number | string;
  assignee_id?: number | string | null;
  organization_id?: number | string | null;
  requester?: ZendeskUser;
  assignee?: ZendeskUser;
  organization?: ZendeskOrganization;
};
type ZendeskTicketsResponse = {
  tickets?: ZendeskTicket[];
  users?: ZendeskUser[];
  organizations?: ZendeskOrganization[];
  after_cursor?: string | null;
  end_of_stream?: boolean;
  next_page?: string | null;
  meta?: { after_cursor?: string | null; has_more?: boolean };
  links?: { next?: string | null };
};
type ZendeskComment = {
  id?: number | string;
  body?: string;
  plain_body?: string;
  author_id?: number | string;
  public?: boolean;
  created_at?: string;
};
type ZendeskCommentsResponse = {
  comments?: ZendeskComment[];
};

const ZENDESK_PROJECT_TYPES = new Set(["problem", "incident", "task"]);
const ZENDESK_PRIVATE_TAGS = new Set(["private", "internal", "confidential"]);

export const zendeskTicketsAdapter: SyncAdapter = {
  id: "zendesk-tickets",
  providerId: "zendesk",
  label: "Zendesk Tickets",
  async fetchSince({
    token,
    cursor,
    fetchImpl,
    limit = 25,
    apiBaseUrl,
    zendesk,
    env,
  }) {
    const doFetch = fetchImpl ?? globalThis.fetch;
    const base = resolveZendeskBaseUrl({
      ...(zendesk?.subdomain ? { subdomain: zendesk.subdomain } : {}),
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      ...(env ? { env } : {}),
    });
    if (!base) {
      throw new Error(
        "Zendesk tickets sync requires HOOMAN_ZENDESK_SUBDOMAIN (or HOOMAN_ZENDESK_API_BASE_URL / apiBaseUrl).",
      );
    }

    const authHeaders = { authorization: `Bearer ${token}` };
    const fetchTicketsFallback = async (): Promise<ZendeskTicketsResponse> => {
      let fallbackUrl: string;
      if (cursor && /^https?:\/\//i.test(cursor)) {
        fallbackUrl = cursor;
      } else {
        const url = new URL(`${base}/api/v2/tickets.json`);
        url.searchParams.set("per_page", String(limit));
        url.searchParams.set("include", "users,organizations");
        if (cursor && cursor.startsWith("page:")) {
          url.searchParams.set("page[after]", cursor.slice("page:".length));
        }
        fallbackUrl = url.toString();
      }
      return fetchJson<ZendeskTicketsResponse>(
        doFetch,
        fallbackUrl,
        authHeaders,
        "Zendesk list tickets",
      );
    };

    let data: ZendeskTicketsResponse;
    if (
      cursor &&
      (/^https?:\/\//i.test(cursor) || cursor.startsWith("page:"))
    ) {
      data = await fetchTicketsFallback();
    } else {
      const incUrl = new URL(`${base}/api/v2/incremental/tickets/cursor.json`);
      if (cursor) {
        incUrl.searchParams.set("cursor", cursor);
      } else {
        incUrl.searchParams.set("start_time", String(zendesk?.startTime ?? 0));
      }
      incUrl.searchParams.set("per_page", String(limit));
      incUrl.searchParams.set("include", "users,organizations");

      const incResponse = await doFetch(incUrl.toString(), {
        method: "GET",
        headers: {
          accept: "application/json",
          ...authHeaders,
        },
      });
      if (incResponse.status === 404) {
        data = await fetchTicketsFallback();
      } else if (!incResponse.ok) {
        throw new Error(
          `Zendesk incremental tickets failed with HTTP ${incResponse.status}.`,
        );
      } else {
        data = (await incResponse.json()) as ZendeskTicketsResponse;
      }
    }

    const usersById = new Map<string, ZendeskUser>();
    for (const user of data.users ?? []) {
      if (user.id !== undefined && user.id !== null) {
        usersById.set(String(user.id), user);
      }
    }
    const orgsById = new Map<string, ZendeskOrganization>();
    for (const org of data.organizations ?? []) {
      if (org.id !== undefined && org.id !== null) {
        orgsById.set(String(org.id), org);
      }
    }

    const includeComments = zendesk?.includeComments !== false;
    const items: SyncItem[] = [];

    for (const ticket of data.tickets ?? []) {
      if (ticket.id === undefined || ticket.id === null) {
        continue;
      }
      const ticketId = String(ticket.id);
      const requester =
        ticket.requester ??
        (ticket.requester_id !== undefined && ticket.requester_id !== null
          ? usersById.get(String(ticket.requester_id))
          : undefined);
      const assignee =
        ticket.assignee ??
        (ticket.assignee_id !== undefined && ticket.assignee_id !== null
          ? usersById.get(String(ticket.assignee_id))
          : undefined);
      const organization =
        ticket.organization ??
        (ticket.organization_id !== undefined && ticket.organization_id !== null
          ? orgsById.get(String(ticket.organization_id))
          : undefined);

      let comments: ZendeskComment[] = [];
      if (includeComments) {
        try {
          const commentsUrl = `${base}/api/v2/tickets/${encodeURIComponent(ticketId)}/comments.json`;
          const commentsData = await fetchJson<ZendeskCommentsResponse>(
            doFetch,
            commentsUrl,
            authHeaders,
            `Zendesk ticket ${ticketId} comments`,
          );
          if (Array.isArray(commentsData.comments)) {
            comments = commentsData.comments;
          }
        } catch {
          // Comments endpoint may be unavailable or restricted; preserve ticket metadata.
        }
      }

      const hasInternalComments = comments.some((c) => c.public === false);
      const status = ticket.status?.trim().toLowerCase() || undefined;
      const priority = ticket.priority?.trim().toLowerCase() || undefined;
      const ticketType = ticket.type?.trim().toLowerCase() || undefined;
      const normalizedTags = (ticket.tags ?? [])
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const hasPrivateTag = normalizedTags.some((t) =>
        ZENDESK_PRIVATE_TAGS.has(t),
      );

      const isOrgPublic =
        ticket.is_public === true && !hasInternalComments && !hasPrivateTag;

      const formatPerson = (
        person: ZendeskUser | undefined,
      ): string | undefined => {
        if (!person) {
          return undefined;
        }
        if (person.name && person.email) {
          return `${person.name} <${person.email}>`;
        }
        return person.name || person.email || undefined;
      };

      const requesterLabel = formatPerson(requester);
      const assigneeLabel = formatPerson(assignee);
      const bodyParts = [
        status ? `Status: ${status}` : undefined,
        priority ? `Priority: ${priority}` : undefined,
        ticketType ? `Type: ${ticketType}` : undefined,
        requesterLabel ? `Requester: ${requesterLabel}` : undefined,
        organization?.name ? `Organization: ${organization.name}` : undefined,
        assigneeLabel ? `Assignee: ${assigneeLabel}` : undefined,
        ticket.description?.trim() || undefined,
      ].filter((line): line is string => Boolean(line));

      if (comments.length > 0) {
        const commentLines = comments
          .map((comment) => {
            const commentText = (
              comment.plain_body ??
              comment.body ??
              ""
            ).trim();
            if (!commentText) {
              return undefined;
            }
            const author =
              comment.author_id !== undefined && comment.author_id !== null
                ? (formatPerson(usersById.get(String(comment.author_id))) ??
                  String(comment.author_id))
                : undefined;
            const kindLabel =
              comment.public === false ? "Internal note" : "Comment";
            return author
              ? `- [${kindLabel} - ${author}] ${commentText}`
              : `- [${kindLabel}] ${commentText}`;
          })
          .filter((line): line is string => Boolean(line));
        if (commentLines.length > 0) {
          bodyParts.push("Comments:", ...commentLines);
        }
      }

      const subject = ticket.subject?.trim() || `Zendesk ticket #${ticketId}`;
      const entityType: KnowledgeEntityType =
        ticketType && ZENDESK_PROJECT_TYPES.has(ticketType)
          ? "project"
          : "note";
      const sourceUrl =
        ticket.html_url?.trim() ||
        `${base}/agent/tickets/${encodeURIComponent(ticketId)}`;
      const updatedAt = ticket.updated_at ?? ticket.created_at;

      const tags = [
        ...new Set(
          [
            "zendesk",
            "support",
            ...(status ? [status] : []),
            ...(priority ? [priority] : []),
            ...normalizedTags,
          ].filter(Boolean),
        ),
      ];

      items.push({
        externalId: `ticket:${ticketId}`,
        source: "zendesk-tickets",
        title: `#${ticketId}: ${subject}`,
        body: bodyParts.join("\n") || subject,
        entityType,
        sourceUrl,
        ...(updatedAt ? { updatedAt } : {}),
        tags,
        visibility: isOrgPublic ? "org" : "role",
        ...(!isOrgPublic
          ? { allowedRoles: ["operator", "approver", "admin"] }
          : {}),
        sourceAcl: {
          provider: "zendesk",
          ticketId,
          ...(status ? { status } : {}),
          ...(priority ? { priority } : {}),
          isPublic: ticket.is_public === true,
          hasInternalComments,
          ...(ticket.requester_id !== undefined
            ? { requesterId: String(ticket.requester_id) }
            : {}),
          ...(requester?.email ? { requesterEmail: requester.email } : {}),
          ...(requester?.name ? { requesterName: requester.name } : {}),
          ...(ticket.organization_id !== undefined &&
          ticket.organization_id !== null
            ? { organizationId: String(ticket.organization_id) }
            : {}),
          ...(organization?.name
            ? { organizationName: organization.name }
            : {}),
          ...(assignee?.email ? { assigneeEmail: assignee.email } : {}),
        },
      });
    }

    const nextCursor =
      data.after_cursor?.trim() ||
      (data.meta?.after_cursor?.trim()
        ? `page:${data.meta.after_cursor.trim()}`
        : undefined) ||
      data.links?.next?.trim() ||
      data.next_page?.trim() ||
      undefined;

    return {
      items,
      ...(nextCursor ? { nextCursor } : {}),
    };
  },
};

export const BUILT_IN_SYNC_ADAPTERS: readonly SyncAdapter[] = [
  googleGmailAdapter,
  googleCalendarAdapter,
  microsoftMailAdapter,
  slackChannelsAdapter,
  hubspotCrmAdapter,
  zendeskTicketsAdapter,
  nangoRecordsAdapter,
];

export function getBuiltInSyncAdapter(
  adapterId: string,
): SyncAdapter | undefined {
  return BUILT_IN_SYNC_ADAPTERS.find((adapter) => adapter.id === adapterId);
}

// ---------------------------------------------------------------------------
// Persistent Watermark State (.hooman/sync-state.json)
// ---------------------------------------------------------------------------

export type SyncConnectorWatermark = {
  adapterId: string;
  providerId: OAuthProviderId | "mcp";
  lastSyncedAt?: string;
  cursor?: string;
  itemsSynced: number;
  lastRunItems?: number;
  lastError?: string;
  lastAttemptAt?: string;
};

export type SyncStateFile = {
  version: 1;
  connectors: Record<string, SyncConnectorWatermark>;
};

export function syncStateJsonPath(cwd: string = getCwd()): string {
  return join(cwd, APP_FOLDER, "sync-state.json");
}

export function loadSyncState(
  statePath: string = syncStateJsonPath(),
): SyncStateFile {
  if (!existsSync(statePath)) {
    return { version: 1, connectors: {} };
  }
  try {
    const raw = readFileSync(statePath, "utf8");
    if (!raw.trim()) {
      return { version: 1, connectors: {} };
    }
    const parsed = JSON.parse(raw) as Partial<SyncStateFile>;
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.connectors &&
      typeof parsed.connectors === "object" &&
      !Array.isArray(parsed.connectors)
    ) {
      return {
        version: 1,
        connectors: { ...parsed.connectors },
      };
    }
    return { version: 1, connectors: {} };
  } catch {
    return { version: 1, connectors: {} };
  }
}

export function saveSyncState(
  state: SyncStateFile,
  statePath: string = syncStateJsonPath(),
): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

// ---------------------------------------------------------------------------
// SyncEngine
// ---------------------------------------------------------------------------

export type SyncEngineOptions = {
  store: SyncKnowledgeSink;
  adapters?: readonly SyncAdapter[];
  statePath?: string;
  vaultPath?: string;
  defaultScope?: KnowledgeScope;
  defaultAuthority?: KnowledgeAuthority;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
};

export type SyncConnectorOptions = {
  token?: string;
  cursor?: string;
  resetCursor?: boolean;
  limit?: number;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  scope?: KnowledgeScope;
  nango?: NangoSyncParams;
  slack?: SlackSyncParams;
  zendesk?: ZendeskSyncParams;
  autoRefresh?: boolean;
  tokenUrl?: string;
};

export type SyncRunResult = {
  adapterId: string;
  providerId: OAuthProviderId;
  ok: boolean;
  itemsSynced: number;
  cursor?: string;
  error?: string;
  syncedAt: string;
};

export type SyncAllOptions = {
  adapterIds?: readonly string[];
  tokensByProvider?: Partial<Record<OAuthProviderId, string>>;
  apiBaseUrlsByAdapter?: Readonly<Record<string, string>>;
  limit?: number;
  fetchImpl?: typeof fetch;
  scope?: KnowledgeScope;
  nango?: NangoSyncParams;
  slack?: SlackSyncParams;
  zendesk?: ZendeskSyncParams;
  autoRefresh?: boolean;
};

export type ScheduledSyncOptions = {
  intervalMs: number;
  runImmediately?: boolean;
  syncOptions?: SyncAllOptions;
  onResult?: (results: SyncRunResult[]) => void;
  onError?: (error: unknown) => void;
};

export type ScheduledSyncHandle = {
  stop(): void;
  isRunning(): boolean;
  triggerNow(): Promise<SyncRunResult[]>;
};

export class SyncEngine {
  private readonly store: SyncKnowledgeSink;
  private readonly adapters = new Map<string, SyncAdapter>();
  public readonly statePath: string;
  public readonly vaultPath: string;
  private readonly defaultScope: KnowledgeScope;
  private readonly defaultAuthority: KnowledgeAuthority;
  private readonly defaultFetchImpl?: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;

  public constructor(options: SyncEngineOptions) {
    this.store = options.store;
    this.statePath = options.statePath ?? syncStateJsonPath();
    this.vaultPath = options.vaultPath ?? oauthTokensPath();
    this.defaultScope = options.defaultScope ?? "org";
    this.defaultAuthority = options.defaultAuthority ?? "member";
    this.defaultFetchImpl = options.fetchImpl;
    this.env = options.env ?? process.env;

    for (const adapter of options.adapters ?? BUILT_IN_SYNC_ADAPTERS) {
      this.adapters.set(adapter.id, adapter);
    }
  }

  public registerAdapter(adapter: SyncAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  public listAdapters(): SyncAdapter[] {
    return [...this.adapters.values()];
  }

  public getState(): SyncStateFile {
    return loadSyncState(this.statePath);
  }

  public getWatermark(adapterId: string): SyncConnectorWatermark | undefined {
    return loadSyncState(this.statePath).connectors[adapterId];
  }

  private async resolveToken(
    adapter: SyncAdapter,
    options?: SyncConnectorOptions,
  ): Promise<string> {
    if (options?.token?.trim()) {
      return options.token.trim();
    }

    if (adapter.providerId === "nango") {
      const secret = (
        options?.nango?.secretKey ??
        this.env.NANGO_SECRET_KEY ??
        ""
      ).trim();
      if (!secret) {
        throw new Error(
          'Missing Nango secret key for "nango-records". Set NANGO_SECRET_KEY.',
        );
      }
      return secret;
    }

    const stored = getOAuthToken(adapter.providerId, this.vaultPath);
    if (!stored?.accessToken) {
      throw new Error(
        `No OAuth token stored for provider "${adapter.providerId}". Connect the provider first.`,
      );
    }

    const expiresMs = stored.expiresAt ? Date.parse(stored.expiresAt) : NaN;
    const isExpired =
      Number.isFinite(expiresMs) && expiresMs <= Date.now() + 30_000;
    if (isExpired && stored.refreshToken && options?.autoRefresh !== false) {
      const refreshed = await refreshOAuthToken({
        providerId: adapter.providerId,
        refreshToken: stored.refreshToken,
        tokenUrl: options?.tokenUrl,
        fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl,
        vaultPath: this.vaultPath,
        env: this.env,
      });
      return refreshed.accessToken;
    }

    return stored.accessToken;
  }

  public async syncConnector(
    adapterId: string,
    options?: SyncConnectorOptions,
  ): Promise<SyncRunResult> {
    const adapter = this.adapters.get(adapterId);
    const attemptIso = new Date().toISOString();
    if (!adapter) {
      return {
        adapterId,
        providerId: "google",
        ok: false,
        itemsSynced: 0,
        error: `Unknown sync adapter "${adapterId}".`,
        syncedAt: attemptIso,
      };
    }

    const state = loadSyncState(this.statePath);
    const prior = state.connectors[adapter.id];
    const startCursor = options?.resetCursor
      ? undefined
      : (options?.cursor ?? prior?.cursor);

    let resolvedToken: string | undefined;
    try {
      resolvedToken = await this.resolveToken(adapter, options);
      const fetchResult = await adapter.fetchSince({
        token: resolvedToken,
        ...(startCursor ? { cursor: startCursor } : {}),
        fetchImpl: options?.fetchImpl ?? this.defaultFetchImpl,
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        ...(options?.apiBaseUrl ? { apiBaseUrl: options.apiBaseUrl } : {}),
        ...(options?.nango ? { nango: options.nango } : {}),
        ...(options?.slack ? { slack: options.slack } : {}),
        ...(options?.zendesk ? { zendesk: options.zendesk } : {}),
        env: this.env,
      });

      const scope = options?.scope ?? this.defaultScope;
      let upserted = 0;

      for (const item of fetchResult.items) {
        const recordId = buildSyncRecordId(adapter.id, item.externalId);
        const title = item.title.trim() || item.externalId;
        const bodyParts = [
          item.body.trim() || title,
          item.sourceUrl ? `Source URL: ${item.sourceUrl}` : undefined,
        ].filter((part): part is string => Boolean(part));

        const tags = [
          ...new Set(
            [
              "sync",
              adapter.providerId,
              adapter.id,
              ...(item.tags ?? []),
            ].filter((t) => t.trim().length > 0),
          ),
        ];

        const sourceAcl: Record<string, unknown> = {
          ...(item.sourceAcl ?? {}),
          adapterId: adapter.id,
          externalId: item.externalId,
          ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
          ...(item.updatedAt ? { sourceUpdatedAt: item.updatedAt } : {}),
        };

        this.store.upsertRecord({
          id: recordId,
          slug: recordId,
          scope,
          type: item.entityType,
          title,
          compiledTruth: bodyParts.join("\n\n"),
          authority: this.defaultAuthority,
          status: "confirmed",
          source: item.source || adapter.id,
          actor: `sync:${adapter.id}`,
          tags,
          visibility: item.visibility ?? "org",
          ...(item.allowedRoles
            ? { allowedRoles: [...item.allowedRoles] }
            : {}),
          ...(item.allowedActors
            ? { allowedActors: [...item.allowedActors] }
            : {}),
          sourceAcl,
        });
        upserted++;
      }

      const nextCursor = fetchResult.nextCursor ?? startCursor;
      const syncedIso = new Date().toISOString();
      state.connectors[adapter.id] = {
        adapterId: adapter.id,
        providerId: adapter.providerId,
        lastSyncedAt: syncedIso,
        lastAttemptAt: syncedIso,
        ...(nextCursor ? { cursor: nextCursor } : {}),
        itemsSynced: (prior?.itemsSynced ?? 0) + upserted,
        lastRunItems: upserted,
      };
      saveSyncState(state, this.statePath);

      return {
        adapterId: adapter.id,
        providerId: adapter.providerId,
        ok: true,
        itemsSynced: upserted,
        ...(nextCursor ? { cursor: nextCursor } : {}),
        syncedAt: syncedIso,
      };
    } catch (error) {
      const safeError = sanitizeErrorMessage(error, [
        resolvedToken,
        options?.token,
        options?.nango?.secretKey,
        this.env.NANGO_SECRET_KEY,
      ]);
      const failIso = new Date().toISOString();
      state.connectors[adapter.id] = {
        adapterId: adapter.id,
        providerId: adapter.providerId,
        ...(prior?.lastSyncedAt ? { lastSyncedAt: prior.lastSyncedAt } : {}),
        ...(prior?.cursor ? { cursor: prior.cursor } : {}),
        itemsSynced: prior?.itemsSynced ?? 0,
        lastRunItems: 0,
        lastError: safeError,
        lastAttemptAt: failIso,
      };
      saveSyncState(state, this.statePath);

      return {
        adapterId: adapter.id,
        providerId: adapter.providerId,
        ok: false,
        itemsSynced: 0,
        ...(prior?.cursor ? { cursor: prior.cursor } : {}),
        error: safeError,
        syncedAt: failIso,
      };
    }
  }

  public async syncAllConnected(
    options?: SyncAllOptions,
  ): Promise<SyncRunResult[]> {
    const tokens = loadOAuthTokens(this.vaultPath);
    const requested = options?.adapterIds
      ? new Set(options.adapterIds)
      : undefined;

    const results: SyncRunResult[] = [];
    for (const adapter of this.adapters.values()) {
      if (requested && !requested.has(adapter.id)) {
        continue;
      }

      const explicitToken = options?.tokensByProvider?.[adapter.providerId];
      let isConnected = false;
      if (adapter.providerId === "nango") {
        const hasSecret = Boolean(
          (
            explicitToken ??
            options?.nango?.secretKey ??
            this.env.NANGO_SECRET_KEY
          )?.trim(),
        );
        const hasTarget = Boolean(
          (
            options?.nango?.providerConfigKey ??
            this.env.NANGO_PROVIDER_CONFIG_KEY
          )?.trim() &&
          (
            options?.nango?.connectionId ?? this.env.NANGO_CONNECTION_ID
          )?.trim(),
        );
        isConnected = hasSecret && hasTarget;
      } else {
        isConnected = Boolean(
          explicitToken?.trim() || tokens[adapter.providerId]?.accessToken,
        );
      }

      if (!isConnected) {
        continue;
      }

      const result = await this.syncConnector(adapter.id, {
        ...(explicitToken ? { token: explicitToken } : {}),
        ...(options?.apiBaseUrlsByAdapter?.[adapter.id]
          ? { apiBaseUrl: options.apiBaseUrlsByAdapter[adapter.id] }
          : {}),
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options?.scope ? { scope: options.scope } : {}),
        ...(options?.nango ? { nango: options.nango } : {}),
        ...(options?.slack ? { slack: options.slack } : {}),
        ...(options?.zendesk ? { zendesk: options.zendesk } : {}),
        ...(options?.autoRefresh !== undefined
          ? { autoRefresh: options.autoRefresh }
          : {}),
      });
      results.push(result);
    }

    return results;
  }

  public startScheduledSync(
    options: ScheduledSyncOptions,
  ): ScheduledSyncHandle {
    const intervalMs = Math.max(1_000, options.intervalMs);
    let stopped = false;
    let inFlight = false;

    const runCycle = async (): Promise<SyncRunResult[]> => {
      if (stopped || inFlight) {
        return [];
      }
      inFlight = true;
      try {
        const results = await this.syncAllConnected(options.syncOptions);
        options.onResult?.(results);
        return results;
      } catch (error) {
        options.onError?.(error);
        return [];
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => {
      void runCycle();
    }, intervalMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }

    if (options.runImmediately) {
      void runCycle();
    }

    return {
      stop() {
        if (!stopped) {
          stopped = true;
          clearInterval(timer);
        }
      },
      isRunning() {
        return !stopped;
      },
      triggerNow() {
        return runCycle();
      },
    };
  }
}
