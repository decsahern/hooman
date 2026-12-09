import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { basePath } from "../utils/paths.js";

export type OAuthProviderId =
  "google" | "microsoft" | "slack" | "hubspot" | "zendesk" | "nango";

export type OAuthProviderKind = "oauth2" | "nango";

export type OAuthProviderConfig = {
  id: OAuthProviderId;
  name: string;
  description: string;
  kind: OAuthProviderKind;
  authorizationUrl?: string;
  tokenUrl?: string;
  revokeUrl?: string;
  defaultScopes: readonly string[];
  clientIdEnv: string;
  clientSecretEnv?: string;
  subdomainEnv?: string;
  apiBaseUrlEnv?: string;
  extraAuthParams?: Readonly<Record<string, string>>;
  supportsPkce: boolean;
};

export const DEFAULT_NANGO_HOST = "https://api.nango.dev";
export const DEFAULT_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export const OAUTH_PROVIDERS: Readonly<
  Record<OAuthProviderId, OAuthProviderConfig>
> = {
  google: {
    id: "google",
    name: "Google Workspace",
    description: "Read Gmail messages, Calendar events, and Drive metadata.",
    kind: "oauth2",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    defaultScopes: [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/drive.metadata.readonly",
    ],
    clientIdEnv: "HOOMAN_OAUTH_GOOGLE_CLIENT_ID",
    clientSecretEnv: "HOOMAN_OAUTH_GOOGLE_CLIENT_SECRET",
    extraAuthParams: {
      access_type: "offline",
      prompt: "consent",
    },
    supportsPkce: true,
  },
  microsoft: {
    id: "microsoft",
    name: "Microsoft 365",
    description:
      "Read Outlook mail, Calendars, and OneDrive/SharePoint files via Microsoft Graph.",
    kind: "oauth2",
    authorizationUrl:
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    defaultScopes: [
      "offline_access",
      "User.Read",
      "Mail.Read",
      "Calendars.Read",
      "Files.Read",
    ],
    clientIdEnv: "HOOMAN_OAUTH_MICROSOFT_CLIENT_ID",
    clientSecretEnv: "HOOMAN_OAUTH_MICROSOFT_CLIENT_SECRET",
    supportsPkce: true,
  },
  slack: {
    id: "slack",
    name: "Slack",
    description:
      "Read Slack public/private channels, group & 1:1 DMs, threads, and user directory.",
    kind: "oauth2",
    authorizationUrl: "https://slack.com/oauth/v2/authorize",
    tokenUrl: "https://slack.com/api/oauth.v2.access",
    defaultScopes: [
      "channels:read",
      "channels:history",
      "groups:read",
      "groups:history",
      "im:read",
      "im:history",
      "mpim:read",
      "mpim:history",
      "users:read",
      "users:read.email",
    ],
    clientIdEnv: "HOOMAN_OAUTH_SLACK_CLIENT_ID",
    clientSecretEnv: "HOOMAN_OAUTH_SLACK_CLIENT_SECRET",
    supportsPkce: true,
  },
  hubspot: {
    id: "hubspot",
    name: "HubSpot CRM",
    description: "Read HubSpot CRM contacts, companies, and deals.",
    kind: "oauth2",
    authorizationUrl: "https://app.hubspot.com/oauth/authorize",
    tokenUrl: "https://api.hubapi.com/oauth/v1/token",
    defaultScopes: [
      "crm.objects.contacts.read",
      "crm.objects.deals.read",
      "crm.objects.companies.read",
    ],
    clientIdEnv: "HOOMAN_OAUTH_HUBSPOT_CLIENT_ID",
    clientSecretEnv: "HOOMAN_OAUTH_HUBSPOT_CLIENT_SECRET",
    supportsPkce: true,
  },
  zendesk: {
    id: "zendesk",
    name: "Zendesk",
    description:
      "Read Zendesk support tickets, comments, and requester/organization metadata.",
    kind: "oauth2",
    authorizationUrl:
      "https://{subdomain}.zendesk.com/oauth/authorizations/new",
    tokenUrl: "https://{subdomain}.zendesk.com/oauth/tokens",
    defaultScopes: ["read", "tickets:read", "users:read", "organizations:read"],
    clientIdEnv: "HOOMAN_OAUTH_ZENDESK_CLIENT_ID",
    clientSecretEnv: "HOOMAN_OAUTH_ZENDESK_CLIENT_SECRET",
    subdomainEnv: "HOOMAN_ZENDESK_SUBDOMAIN",
    apiBaseUrlEnv: "HOOMAN_ZENDESK_API_BASE_URL",
    supportsPkce: true,
  },
  nango: {
    id: "nango",
    name: "Nango Bridge",
    description:
      "Unlock 250+ pre-built SaaS OAuth integrations through a Nango server.",
    kind: "nango",
    defaultScopes: [],
    clientIdEnv: "NANGO_SECRET_KEY",
    supportsPkce: false,
  },
};

export function getOAuthProvider(
  providerId: string,
): OAuthProviderConfig | undefined {
  if (Object.prototype.hasOwnProperty.call(OAUTH_PROVIDERS, providerId)) {
    return OAUTH_PROVIDERS[providerId as OAuthProviderId];
  }
  return undefined;
}

const ZENDESK_SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * Resolves the Zendesk API/OAuth base URL from explicit overrides or environment
 * (`HOOMAN_ZENDESK_API_BASE_URL` or `HOOMAN_ZENDESK_SUBDOMAIN`).
 */
export function resolveZendeskBaseUrl(options?: {
  subdomain?: string;
  apiBaseUrl?: string;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  const env = options?.env ?? process.env;
  const rawApiBase = (
    options?.apiBaseUrl ??
    env.HOOMAN_ZENDESK_API_BASE_URL ??
    ""
  ).trim();
  if (rawApiBase) {
    return rawApiBase.replace(/\/+$/, "");
  }

  const rawSubdomain = (
    options?.subdomain ??
    env.HOOMAN_ZENDESK_SUBDOMAIN ??
    ""
  ).trim();
  if (!rawSubdomain) {
    return undefined;
  }

  const normalized = rawSubdomain
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .replace(/\.zendesk\.com$/i, "");
  if (!ZENDESK_SUBDOMAIN_RE.test(normalized)) {
    throw new Error(
      `Invalid Zendesk subdomain "${rawSubdomain}". Expected a DNS label (e.g. "acme").`,
    );
  }
  return `https://${normalized.toLowerCase()}.zendesk.com`;
}

function resolveProviderEndpointUrl(
  provider: OAuthProviderConfig,
  endpoint: "authorization" | "token",
  options: {
    overrideUrl?: string;
    subdomain?: string;
    apiBaseUrl?: string;
    env: NodeJS.ProcessEnv;
  },
): string | undefined {
  if (options.overrideUrl?.trim()) {
    return options.overrideUrl.trim();
  }
  if (provider.id === "zendesk") {
    const base = resolveZendeskBaseUrl({
      ...(options.subdomain ? { subdomain: options.subdomain } : {}),
      ...(options.apiBaseUrl ? { apiBaseUrl: options.apiBaseUrl } : {}),
      env: options.env,
    });
    if (!base) {
      throw new Error(
        `Zendesk OAuth requires HOOMAN_ZENDESK_SUBDOMAIN (or HOOMAN_ZENDESK_API_BASE_URL / explicit ${endpoint}Url override).`,
      );
    }
    return endpoint === "authorization"
      ? `${base}/oauth/authorizations/new`
      : `${base}/oauth/tokens`;
  }
  return endpoint === "authorization"
    ? provider.authorizationUrl
    : provider.tokenUrl;
}

export type PkcePair = {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
};

/** Generates a standards-compliant RFC 7636 PKCE verifier and S256 challenge. */
export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

type PendingOAuthFlow = {
  state: string;
  providerId: OAuthProviderId;
  redirectUri: string;
  codeVerifier: string;
  scopes: string[];
  clientId: string;
  tokenUrl?: string;
  createdAt: number;
  expiresAt: number;
};

const pendingOAuthFlows = new Map<string, PendingOAuthFlow>();

function pruneExpiredFlows(now: number = Date.now()): void {
  for (const [state, flow] of pendingOAuthFlows.entries()) {
    if (flow.expiresAt <= now) {
      pendingOAuthFlows.delete(state);
    }
  }
}

export function clearPendingOAuthFlows(): void {
  pendingOAuthFlows.clear();
}

export type StartOAuthFlowOptions = {
  providerId: OAuthProviderId;
  redirectUri: string;
  clientId?: string;
  scopes?: readonly string[];
  authorizationUrl?: string;
  tokenUrl?: string;
  subdomain?: string;
  apiBaseUrl?: string;
  ttlMs?: number;
  env?: NodeJS.ProcessEnv;
};

export type StartOAuthFlowResult = {
  providerId: OAuthProviderId;
  authorizationUrl: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  scopes: string[];
  expiresAt: string;
};

export function startOAuthFlow(
  options: StartOAuthFlowOptions,
): StartOAuthFlowResult {
  const provider = getOAuthProvider(options.providerId);
  if (!provider) {
    throw new Error(`Unknown OAuth provider "${options.providerId}".`);
  }
  if (provider.kind !== "oauth2" || !provider.authorizationUrl) {
    throw new Error(
      `Provider "${options.providerId}" does not use browser OAuth 2.0 authorization flows. Configure ${provider.clientIdEnv} and use the Nango bridge helpers instead.`,
    );
  }
  const redirectUri = options.redirectUri.trim();
  if (!redirectUri) {
    throw new Error("OAuth redirectUri is required.");
  }

  const env = options.env ?? process.env;
  const clientId = (options.clientId ?? env[provider.clientIdEnv] ?? "").trim();
  if (!clientId) {
    throw new Error(
      `Missing OAuth client ID for "${provider.id}". Set ${provider.clientIdEnv} or pass clientId explicitly.`,
    );
  }

  const now = Date.now();
  pruneExpiredFlows(now);

  const scopes =
    options.scopes && options.scopes.length > 0
      ? [...options.scopes]
      : [...provider.defaultScopes];
  const pkce = generatePkcePair();
  const state = randomBytes(24).toString("base64url");
  const ttlMs = Math.max(1_000, options.ttlMs ?? DEFAULT_OAUTH_STATE_TTL_MS);
  const expiresAtMs = now + ttlMs;

  const authBase = resolveProviderEndpointUrl(provider, "authorization", {
    ...(options.authorizationUrl
      ? { overrideUrl: options.authorizationUrl }
      : {}),
    ...(options.subdomain ? { subdomain: options.subdomain } : {}),
    ...(options.apiBaseUrl ? { apiBaseUrl: options.apiBaseUrl } : {}),
    env,
  });
  if (!authBase) {
    throw new Error(
      `Provider "${provider.id}" does not define an authorizationUrl.`,
    );
  }
  const resolvedTokenUrl =
    options.tokenUrl ??
    (provider.id === "zendesk"
      ? resolveProviderEndpointUrl(provider, "token", {
          ...(options.subdomain ? { subdomain: options.subdomain } : {}),
          ...(options.apiBaseUrl ? { apiBaseUrl: options.apiBaseUrl } : {}),
          env,
        })
      : undefined);

  const url = new URL(authBase);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  if (scopes.length > 0) {
    url.searchParams.set("scope", scopes.join(" "));
  }
  url.searchParams.set("state", state);
  if (provider.supportsPkce) {
    url.searchParams.set("code_challenge", pkce.codeChallenge);
    url.searchParams.set("code_challenge_method", pkce.codeChallengeMethod);
  }
  if (provider.extraAuthParams) {
    for (const [k, v] of Object.entries(provider.extraAuthParams)) {
      url.searchParams.set(k, v);
    }
  }

  pendingOAuthFlows.set(state, {
    state,
    providerId: provider.id,
    redirectUri,
    codeVerifier: pkce.codeVerifier,
    scopes,
    clientId,
    ...(resolvedTokenUrl ? { tokenUrl: resolvedTokenUrl } : {}),
    createdAt: now,
    expiresAt: expiresAtMs,
  });

  return {
    providerId: provider.id,
    authorizationUrl: url.toString(),
    state,
    codeChallenge: pkce.codeChallenge,
    codeChallengeMethod: pkce.codeChallengeMethod,
    scopes,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export type StoredOAuthToken = {
  providerId: OAuthProviderId;
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scopes: string[];
  expiresAt?: string;
  accountLabel?: string;
  obtainedAt: string;
  updatedAt: string;
};

type OAuthVaultFile = {
  version: 1;
  tokens: Record<string, StoredOAuthToken>;
};

export function oauthTokensPath(): string {
  return join(basePath(), "oauth-tokens.json");
}

function enforceOwnerOnlyPermissions(filePath: string): void {
  if (process.platform !== "win32") {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Best-effort permission hardening on POSIX filesystems.
    }
  }
}

export function loadOAuthTokens(
  vaultPath: string = oauthTokensPath(),
): Record<string, StoredOAuthToken> {
  if (!existsSync(vaultPath)) {
    return {};
  }
  try {
    const raw = readFileSync(vaultPath, "utf8");
    if (!raw.trim()) {
      return {};
    }
    const parsed = JSON.parse(raw) as Partial<OAuthVaultFile> &
      Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.tokens &&
      typeof parsed.tokens === "object" &&
      !Array.isArray(parsed.tokens)
    ) {
      return { ...(parsed.tokens as Record<string, StoredOAuthToken>) };
    }
    return {};
  } catch {
    return {};
  }
}

export function getOAuthToken(
  providerId: OAuthProviderId | string,
  vaultPath: string = oauthTokensPath(),
): StoredOAuthToken | undefined {
  const tokens = loadOAuthTokens(vaultPath);
  return tokens[providerId];
}

function writeOAuthVault(
  tokens: Record<string, StoredOAuthToken>,
  vaultPath: string,
): void {
  mkdirSync(dirname(vaultPath), { recursive: true, mode: 0o700 });
  const payload: OAuthVaultFile = {
    version: 1,
    tokens,
  };
  writeFileSync(vaultPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  enforceOwnerOnlyPermissions(vaultPath);
}

export function saveOAuthToken(
  token: StoredOAuthToken,
  vaultPath: string = oauthTokensPath(),
): void {
  const tokens = loadOAuthTokens(vaultPath);
  tokens[token.providerId] = { ...token };
  writeOAuthVault(tokens, vaultPath);
}

export function revokeOAuthToken(
  providerId: OAuthProviderId | string,
  vaultPath: string = oauthTokensPath(),
): boolean {
  const tokens = loadOAuthTokens(vaultPath);
  if (!Object.prototype.hasOwnProperty.call(tokens, providerId)) {
    return false;
  }
  delete tokens[providerId];
  writeOAuthVault(tokens, vaultPath);
  return true;
}

type OAuthTokenEndpointResponse = {
  ok?: boolean;
  error?: string;
  error_description?: string;
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number | string;
  scope?: string;
  team?: { name?: string };
  authed_user?: {
    access_token?: string;
    scope?: string;
    token_type?: string;
  };
};

function parseTokenResponse(
  providerId: OAuthProviderId,
  data: OAuthTokenEndpointResponse,
  fallbackScopes: string[],
  priorToken?: StoredOAuthToken,
): StoredOAuthToken {
  if (data.ok === false) {
    throw new Error(
      `OAuth token request failed for "${providerId}": ${data.error ?? "unknown_error"}`,
    );
  }
  if (data.error) {
    const detail = data.error_description
      ? `${data.error} (${data.error_description})`
      : data.error;
    throw new Error(
      `OAuth token request failed for "${providerId}": ${detail}`,
    );
  }

  const accessToken =
    data.access_token?.trim() || data.authed_user?.access_token?.trim();
  if (!accessToken) {
    throw new Error(
      `OAuth token response for "${providerId}" did not include an access_token.`,
    );
  }

  const refreshToken =
    data.refresh_token?.trim() || priorToken?.refreshToken || undefined;
  const tokenType =
    data.token_type?.trim() ||
    data.authed_user?.token_type?.trim() ||
    priorToken?.tokenType ||
    "Bearer";

  const rawScope = data.scope ?? data.authed_user?.scope;
  const scopes =
    typeof rawScope === "string" && rawScope.trim().length > 0
      ? rawScope
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : fallbackScopes.length > 0
        ? fallbackScopes
        : (priorToken?.scopes ?? []);

  const now = new Date();
  const expiresInNum =
    typeof data.expires_in === "number"
      ? data.expires_in
      : typeof data.expires_in === "string" && data.expires_in.trim()
        ? Number(data.expires_in)
        : undefined;
  const expiresAt =
    typeof expiresInNum === "number" &&
    Number.isFinite(expiresInNum) &&
    expiresInNum > 0
      ? new Date(now.getTime() + expiresInNum * 1000).toISOString()
      : priorToken?.expiresAt;

  const accountLabel =
    data.team?.name?.trim() || priorToken?.accountLabel || undefined;
  const nowIso = now.toISOString();

  return {
    providerId,
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    tokenType,
    scopes,
    ...(expiresAt ? { expiresAt } : {}),
    ...(accountLabel ? { accountLabel } : {}),
    obtainedAt: priorToken?.obtainedAt ?? nowIso,
    updatedAt: nowIso,
  };
}

export type CompleteOAuthCallbackOptions = {
  state: string;
  code: string;
  clientId?: string;
  clientSecret?: string;
  tokenUrl?: string;
  fetchImpl?: typeof fetch;
  vaultPath?: string;
  persist?: boolean;
  env?: NodeJS.ProcessEnv;
};

export async function completeOAuthCallback(
  options: CompleteOAuthCallbackOptions,
): Promise<StoredOAuthToken> {
  const state = options.state.trim();
  const code = options.code.trim();
  if (!state) {
    throw new Error("OAuth callback is missing state parameter.");
  }
  if (!code) {
    throw new Error("OAuth callback is missing authorization code.");
  }

  const now = Date.now();
  pruneExpiredFlows(now);

  const pending = pendingOAuthFlows.get(state);
  if (!pending) {
    throw new Error("Invalid or expired OAuth state token.");
  }
  // Consume CSRF state immediately (single-use) to prevent replay.
  pendingOAuthFlows.delete(state);

  const provider = getOAuthProvider(pending.providerId);
  if (!provider) {
    throw new Error(`Unknown OAuth provider "${pending.providerId}".`);
  }
  const tokenUrl = options.tokenUrl ?? pending.tokenUrl ?? provider.tokenUrl;
  if (!tokenUrl) {
    throw new Error(`Provider "${provider.id}" does not define a tokenUrl.`);
  }

  const env = options.env ?? process.env;
  const clientId = (
    options.clientId ??
    pending.clientId ??
    env[provider.clientIdEnv] ??
    ""
  ).trim();
  if (!clientId) {
    throw new Error(`Missing OAuth client ID for "${provider.id}".`);
  }
  const clientSecret = (
    options.clientSecret ??
    (provider.clientSecretEnv ? env[provider.clientSecretEnv] : undefined) ??
    ""
  ).trim();

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: pending.redirectUri,
    client_id: clientId,
  });
  if (provider.supportsPkce) {
    body.set("code_verifier", pending.codeVerifier);
  }
  if (clientSecret) {
    body.set("client_secret", clientSecret);
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: body.toString(),
  });

  if (!response.ok) {
    throw new Error(
      `OAuth token exchange for "${provider.id}" failed with HTTP ${response.status}.`,
    );
  }

  const json = (await response.json()) as OAuthTokenEndpointResponse;
  const token = parseTokenResponse(provider.id, json, pending.scopes);

  if (options.persist !== false) {
    saveOAuthToken(token, options.vaultPath);
  }

  return token;
}

export type RefreshOAuthTokenOptions = {
  providerId: OAuthProviderId;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  tokenUrl?: string;
  subdomain?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  vaultPath?: string;
  persist?: boolean;
  env?: NodeJS.ProcessEnv;
};

export async function refreshOAuthToken(
  options: RefreshOAuthTokenOptions,
): Promise<StoredOAuthToken> {
  const provider = getOAuthProvider(options.providerId);
  if (!provider || provider.kind !== "oauth2") {
    throw new Error(
      `Provider "${options.providerId}" does not support OAuth 2.0 refresh tokens.`,
    );
  }

  const env = options.env ?? process.env;
  const tokenUrl = resolveProviderEndpointUrl(provider, "token", {
    ...(options.tokenUrl ? { overrideUrl: options.tokenUrl } : {}),
    ...(options.subdomain ? { subdomain: options.subdomain } : {}),
    ...(options.apiBaseUrl ? { apiBaseUrl: options.apiBaseUrl } : {}),
    env,
  });
  if (!tokenUrl) {
    throw new Error(`Provider "${provider.id}" does not define a tokenUrl.`);
  }

  const existing = getOAuthToken(provider.id, options.vaultPath);
  const refreshToken = (
    options.refreshToken ??
    existing?.refreshToken ??
    ""
  ).trim();
  if (!refreshToken) {
    throw new Error(
      `No refresh token is stored for "${provider.id}". Re-authorize the provider.`,
    );
  }

  const clientId = (options.clientId ?? env[provider.clientIdEnv] ?? "").trim();
  if (!clientId) {
    throw new Error(
      `Missing OAuth client ID for "${provider.id}". Set ${provider.clientIdEnv} or pass clientId explicitly.`,
    );
  }
  const clientSecret = (
    options.clientSecret ??
    (provider.clientSecretEnv ? env[provider.clientSecretEnv] : undefined) ??
    ""
  ).trim();

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });
  if (clientSecret) {
    body.set("client_secret", clientSecret);
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: body.toString(),
  });

  if (!response.ok) {
    throw new Error(
      `OAuth token refresh for "${provider.id}" failed with HTTP ${response.status}.`,
    );
  }

  const json = (await response.json()) as OAuthTokenEndpointResponse;
  const updated = parseTokenResponse(
    provider.id,
    json,
    existing?.scopes ?? [...provider.defaultScopes],
    existing,
  );

  if (options.persist !== false) {
    saveOAuthToken(updated, options.vaultPath);
  }

  return updated;
}

export type OAuthProviderStatus = {
  providerId: OAuthProviderId;
  name: string;
  description: string;
  kind: OAuthProviderKind;
  configured: boolean;
  connected: boolean;
  expired: boolean;
  hasRefreshToken: boolean;
  scopes: string[];
  accountLabel?: string;
  expiresAt?: string;
  updatedAt?: string;
  requiredEnvVars: string[];
  missingEnvVars: string[];
};

/**
 * Returns redacted connection/configuration status for every built-in OAuth
 * provider. Raw access tokens, refresh tokens, and client secrets are never
 * exposed.
 */
export function listOAuthProviderStatuses(options?: {
  vaultPath?: string;
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
}): OAuthProviderStatus[] {
  const env = options?.env ?? process.env;
  const tokens = loadOAuthTokens(options?.vaultPath);
  const nowMs = options?.nowMs ?? Date.now();

  return (Object.values(OAUTH_PROVIDERS) as OAuthProviderConfig[]).map(
    (provider) => {
      const requiredEnvVars = [
        provider.clientIdEnv,
        ...(provider.subdomainEnv ? [provider.subdomainEnv] : []),
      ];
      const missingEnvVars = requiredEnvVars.filter((key) => {
        if (env[key]?.trim()) {
          return false;
        }
        if (
          provider.subdomainEnv &&
          key === provider.subdomainEnv &&
          provider.apiBaseUrlEnv &&
          env[provider.apiBaseUrlEnv]?.trim()
        ) {
          return false;
        }
        return true;
      });
      const configured = missingEnvVars.length === 0;
      const stored = tokens[provider.id];

      if (provider.kind === "nango") {
        return {
          providerId: provider.id,
          name: provider.name,
          description: provider.description,
          kind: provider.kind,
          configured,
          connected: configured,
          expired: false,
          hasRefreshToken: false,
          scopes: [],
          requiredEnvVars,
          missingEnvVars,
        };
      }

      const expiresMs = stored?.expiresAt ? Date.parse(stored.expiresAt) : NaN;
      const expired =
        Boolean(stored) && Number.isFinite(expiresMs) && expiresMs <= nowMs;

      return {
        providerId: provider.id,
        name: provider.name,
        description: provider.description,
        kind: provider.kind,
        configured,
        connected: Boolean(stored),
        expired,
        hasRefreshToken: Boolean(stored?.refreshToken),
        scopes: stored?.scopes
          ? [...stored.scopes]
          : [...provider.defaultScopes],
        ...(stored?.accountLabel ? { accountLabel: stored.accountLabel } : {}),
        ...(stored?.expiresAt ? { expiresAt: stored.expiresAt } : {}),
        ...(stored?.updatedAt ? { updatedAt: stored.updatedAt } : {}),
        requiredEnvVars,
        missingEnvVars,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// Nango Bridge (250+ pre-built SaaS OAuth integrations)
// ---------------------------------------------------------------------------

export type NangoRequestOptions = {
  secretKey?: string;
  host?: string;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
};

export type NangoConnectionSummary = {
  connectionId: string;
  providerConfigKey: string;
  provider?: string;
  createdAt?: string;
  updatedAt?: string;
  metadata?: Record<string, unknown>;
};

export type NangoConnectionToken = {
  providerConfigKey: string;
  connectionId: string;
  accessToken: string;
  tokenType: string;
  expiresAt?: string;
  credentialType?: string;
};

function resolveNangoConfig(options?: NangoRequestOptions): {
  secretKey: string;
  host: string;
} {
  const env = options?.env ?? process.env;
  const secretKey = (options?.secretKey ?? env.NANGO_SECRET_KEY ?? "").trim();
  if (!secretKey) {
    throw new Error(
      "Missing Nango secret key. Set NANGO_SECRET_KEY or pass secretKey explicitly.",
    );
  }
  const rawHost = (
    options?.host ??
    env.NANGO_HOST ??
    DEFAULT_NANGO_HOST
  ).trim();
  const host = (rawHost || DEFAULT_NANGO_HOST).replace(/\/+$/, "");
  return { secretKey, host };
}

export async function listNangoConnections(
  options?: NangoRequestOptions,
): Promise<NangoConnectionSummary[]> {
  const { secretKey, host } = resolveNangoConfig(options);
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;

  const response = await fetchImpl(`${host}/connection`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${secretKey}`,
      accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Nango list connections failed with HTTP ${response.status}.`,
    );
  }

  const payload = (await response.json()) as
    | { connections?: Array<Record<string, unknown>> }
    | Array<Record<string, unknown>>;

  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.connections)
      ? payload.connections
      : [];

  return rawList
    .map((entry): NangoConnectionSummary | null => {
      const connectionId =
        typeof entry.connection_id === "string"
          ? entry.connection_id
          : typeof entry.connectionId === "string"
            ? entry.connectionId
            : "";
      const providerConfigKey =
        typeof entry.provider_config_key === "string"
          ? entry.provider_config_key
          : typeof entry.providerConfigKey === "string"
            ? entry.providerConfigKey
            : "";
      if (!connectionId || !providerConfigKey) {
        return null;
      }
      const provider =
        typeof entry.provider === "string" ? entry.provider : undefined;
      const createdAt =
        typeof entry.created_at === "string"
          ? entry.created_at
          : typeof entry.created === "string"
            ? entry.created
            : undefined;
      const updatedAt =
        typeof entry.updated_at === "string" ? entry.updated_at : undefined;
      const metadata =
        entry.metadata &&
        typeof entry.metadata === "object" &&
        !Array.isArray(entry.metadata)
          ? (entry.metadata as Record<string, unknown>)
          : undefined;
      return {
        connectionId,
        providerConfigKey,
        ...(provider ? { provider } : {}),
        ...(createdAt ? { createdAt } : {}),
        ...(updatedAt ? { updatedAt } : {}),
        ...(metadata ? { metadata } : {}),
      };
    })
    .filter((item): item is NangoConnectionSummary => item !== null);
}

export async function getNangoConnectionToken(
  providerConfigKey: string,
  connectionId: string,
  options?: NangoRequestOptions & { forceRefresh?: boolean },
): Promise<NangoConnectionToken> {
  const cleanProvider = providerConfigKey.trim();
  const cleanConnection = connectionId.trim();
  if (!cleanProvider || !cleanConnection) {
    throw new Error(
      "Nango providerConfigKey and connectionId are both required.",
    );
  }

  const { secretKey, host } = resolveNangoConfig(options);
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;

  const url = new URL(
    `${host}/connection/${encodeURIComponent(cleanConnection)}`,
  );
  url.searchParams.set("provider_config_key", cleanProvider);
  if (options?.forceRefresh) {
    url.searchParams.set("force_refresh", "true");
  }

  const response = await fetchImpl(url.toString(), {
    method: "GET",
    headers: {
      authorization: `Bearer ${secretKey}`,
      accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Nango connection token lookup for "${cleanProvider}/${cleanConnection}" failed with HTTP ${response.status}.`,
    );
  }

  const payload = (await response.json()) as {
    credentials?: {
      type?: string;
      access_token?: string;
      apiKey?: string;
      token?: string;
      expires_at?: string;
      raw?: { token_type?: string };
    };
  };

  const creds = payload?.credentials;
  const accessToken =
    creds?.access_token?.trim() ||
    creds?.apiKey?.trim() ||
    creds?.token?.trim();
  if (!accessToken) {
    throw new Error(
      `Nango connection "${cleanProvider}/${cleanConnection}" returned no usable access token.`,
    );
  }

  return {
    providerConfigKey: cleanProvider,
    connectionId: cleanConnection,
    accessToken,
    tokenType: creds?.raw?.token_type?.trim() || "Bearer",
    ...(creds?.expires_at ? { expiresAt: creds.expires_at } : {}),
    ...(creds?.type ? { credentialType: creds.type } : {}),
  };
}
