import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import {
  loadPeopleDirectory,
  resolveCallerContext,
} from "../core/org/directory.js";
import type { OrgPerson } from "../core/org/schema.js";
import { localOrgPath } from "../core/utils/paths.js";

export type CockpitRole = "viewer" | "operator" | "approver" | "admin";

export const ROLE_RANK: Record<CockpitRole, number> = {
  viewer: 1,
  operator: 2,
  approver: 3,
  admin: 4,
};

export type AuthMethod = "local-bypass" | "token" | "cookie" | "proxy-sso";

export type AuthPrincipal = {
  id: string;
  name: string;
  email?: string;
  role: CockpitRole;
  method: AuthMethod;
};

export type ConsoleAuthOptions = {
  cwd: string;
  authToken?: string;
  trustProxyHeaders?: boolean;
  sessionSecret?: string;
  sessionTtlSeconds?: number;
};

export type LoginResult =
  | {
      ok: true;
      user: AuthPrincipal;
      setCookieHeader: string;
    }
  | {
      ok: false;
      error: string;
    };

export type ConsoleAuthManager = {
  readonly enabled: boolean;
  readonly hasTokenAuth: boolean;
  readonly trustProxyHeaders: boolean;
  authenticate(req: IncomingMessage): AuthPrincipal | null;
  login(input: {
    token: string;
    email?: string;
    secure?: boolean;
  }): LoginResult;
  logoutHeader(secure?: boolean): string;
};

export const SESSION_COOKIE_NAME = "hooman_cockpit_session";
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

type SessionPayload = {
  sub: string;
  name: string;
  email?: string;
  isTokenAdmin: boolean;
  exp: number;
};

export function hasRequiredRole(
  actual: CockpitRole,
  required: CockpitRole,
): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

/**
 * Returns the minimum RBAC role required for an API request, or `null` for
 * public / auth-bootstrap endpoints.
 */
export function requiredRoleForRequest(
  method: string,
  pathname: string,
): CockpitRole | null {
  const upperMethod = method.toUpperCase();

  // Static UI, auth endpoints, and CSRF-state-protected OAuth callback
  if (
    pathname === "/" ||
    pathname === "/manifest.json" ||
    pathname === "/icon.svg" ||
    pathname === "/api/auth/me" ||
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/logout" ||
    (upperMethod === "GET" && pathname === "/api/sync/oauth/callback")
  ) {
    return null;
  }

  if (upperMethod === "POST") {
    if (
      pathname === "/api/connectors/configure" ||
      pathname === "/api/connectors/custom" ||
      pathname === "/api/connectors/remove" ||
      pathname === "/api/setup/save" ||
      pathname === "/api/sync/oauth/start"
    ) {
      return "admin";
    }
    if (
      pathname === "/api/approvals/decide" ||
      pathname === "/api/knowledge/correct"
    ) {
      return "approver";
    }
    if (
      pathname === "/api/workflows/run" ||
      pathname === "/api/workflows/draft" ||
      pathname === "/api/workflows/save" ||
      pathname === "/api/chief-of-staff/morning-brief" ||
      pathname === "/api/chief-of-staff/meeting-writeback" ||
      pathname === "/api/chief-of-staff/deliver" ||
      pathname === "/api/knowledge/flag" ||
      pathname === "/api/knowledge/auto-ingest" ||
      pathname === "/api/sync/run" ||
      pathname === "/api/automations/compound-queue" ||
      pathname === "/api/jobs" ||
      pathname === "/api/jobs/tick" ||
      pathname === "/api/kpi/record"
    ) {
      return "operator";
    }
  }

  // All remaining API routes require an authenticated session (at least viewer)
  if (pathname.startsWith("/api/")) {
    return "viewer";
  }

  return null;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeTokenEquals(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function readSingleHeader(
  req: IncomingMessage,
  name: string,
): string | undefined {
  const raw = req.headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) {
    return undefined;
  }
  const first = value.split(",")[0]?.trim();
  return first || undefined;
}

function parseCookies(
  cookieHeader: string | undefined,
): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }
  const cookies: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function mapPersonToRole(person: OrgPerson): CockpitRole {
  const role = person.role.trim().toLowerCase();
  const scopes = new Set(person.scopes.map((s) => s.trim().toLowerCase()));

  if (role === "admin" || role === "owner" || scopes.has("admin")) {
    return "admin";
  }
  if (role === "approver" || person.canApprove) {
    return "approver";
  }
  if (role === "operator") {
    return "operator";
  }
  if (role === "viewer") {
    return "viewer";
  }
  if (
    scopes.has("operator") ||
    scopes.has("ops") ||
    scopes.has("engineering")
  ) {
    return "operator";
  }
  return "viewer";
}

function findPersonByRawEmail(
  cwd: string,
  identifier: string,
): OrgPerson | null {
  const filePath = join(localOrgPath(cwd), "people.json");
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as { members?: unknown }).members)
    ) {
      return null;
    }
    const needle = identifier.trim().toLowerCase();
    const members = (parsed as { members: unknown[] }).members;
    const match = members.find((entry) => {
      if (!entry || typeof entry !== "object") {
        return false;
      }
      const record = entry as Record<string, unknown>;
      return (
        typeof record.email === "string" &&
        record.email.trim().toLowerCase() === needle
      );
    }) as Record<string, unknown> | undefined;
    if (!match) {
      return null;
    }
    const id = typeof match.id === "string" ? match.id.trim() : needle;
    const name = typeof match.name === "string" ? match.name.trim() : id;
    const role = typeof match.role === "string" ? match.role.trim() : "viewer";
    const channelIds = Array.isArray(match.channelIds)
      ? match.channelIds.filter((c): c is string => typeof c === "string")
      : [];
    const scopes = Array.isArray(match.scopes)
      ? match.scopes.filter((s): s is string => typeof s === "string")
      : [];
    const canApprove = match.canApprove === true;
    return { id, name, role, channelIds, scopes, canApprove };
  } catch {
    return null;
  }
}

function resolveIdentityFromPeople(
  cwd: string,
  identifier: string,
  fallbackRole: CockpitRole,
): { id: string; name: string; email?: string; role: CockpitRole } {
  const trimmed = identifier.trim();
  const directory = loadPeopleDirectory(localOrgPath(cwd));
  const person =
    resolveCallerContext(trimmed, directory) ??
    findPersonByRawEmail(cwd, trimmed);

  const looksLikeEmail = trimmed.includes("@");

  if (person) {
    return {
      id: person.id,
      name: person.name,
      ...(looksLikeEmail ? { email: trimmed } : {}),
      role: mapPersonToRole(person),
    };
  }

  return {
    id: trimmed,
    name: trimmed,
    ...(looksLikeEmail ? { email: trimmed } : {}),
    role: fallbackRole,
  };
}

function signSession(payload: SessionPayload, secret: Buffer): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function verifySession(token: string, secret: Buffer): SessionPayload | null {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) {
    return null;
  }
  const body = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  const expectedSig = createHmac("sha256", secret)
    .update(body)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as unknown;
    if (!decoded || typeof decoded !== "object") {
      return null;
    }
    const obj = decoded as Record<string, unknown>;
    if (
      typeof obj.sub !== "string" ||
      typeof obj.name !== "string" ||
      typeof obj.exp !== "number" ||
      obj.exp <= Date.now()
    ) {
      return null;
    }
    return {
      sub: obj.sub,
      name: obj.name,
      ...(typeof obj.email === "string" ? { email: obj.email } : {}),
      isTokenAdmin: obj.isTokenAdmin === true,
      exp: obj.exp,
    };
  } catch {
    return null;
  }
}

function buildCookieHeader(
  value: string,
  maxAgeSeconds: number,
  secure?: boolean,
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

/**
 * Optional enterprise auth & RBAC manager for the CEO Cockpit.
 *
 * Disabled by default on localhost (`127.0.0.1`) so local usage requires no
 * login. Enabled when `options.authToken` / `HOOMAN_CONSOLE_AUTH_TOKEN` or
 * `options.trustProxyHeaders` / `HOOMAN_CONSOLE_TRUST_PROXY=1` is set.
 */
export function createConsoleAuth(
  options: ConsoleAuthOptions,
): ConsoleAuthManager {
  const effectiveToken =
    options.authToken !== undefined
      ? options.authToken.trim() || undefined
      : process.env.HOOMAN_CONSOLE_AUTH_TOKEN?.trim() || undefined;

  const trustProxyHeaders =
    options.trustProxyHeaders ??
    (process.env.HOOMAN_CONSOLE_TRUST_PROXY === "1" ||
      process.env.HOOMAN_CONSOLE_TRUST_PROXY?.toLowerCase() === "true");

  const enabled = Boolean(effectiveToken || trustProxyHeaders);
  const ttlSeconds = options.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;

  const signingSecret: Buffer = options.sessionSecret
    ? sha256(options.sessionSecret)
    : effectiveToken
      ? sha256(`hooman-cockpit-session:${effectiveToken}`)
      : randomBytes(32);

  function authenticate(req: IncomingMessage): AuthPrincipal | null {
    if (!enabled) {
      return {
        id: "local-owner",
        name: "Local Owner",
        role: "admin",
        method: "local-bypass",
      };
    }

    // 1. Reverse-proxy SSO headers (when explicitly trusted)
    if (trustProxyHeaders) {
      const ssoIdentity =
        readSingleHeader(req, "cf-access-authenticated-user-email") ??
        readSingleHeader(req, "x-forwarded-email") ??
        readSingleHeader(req, "x-forwarded-user");
      if (ssoIdentity) {
        const resolved = resolveIdentityFromPeople(
          options.cwd,
          ssoIdentity,
          "viewer",
        );
        return {
          ...resolved,
          method: "proxy-sso",
        };
      }
    }

    // 2. Authorization: Bearer <token>
    if (effectiveToken) {
      const authHeader = readSingleHeader(req, "authorization");
      if (authHeader && /^bearer\s+/i.test(authHeader)) {
        const candidate = authHeader.replace(/^bearer\s+/i, "").trim();
        if (candidate && safeTokenEquals(candidate, effectiveToken)) {
          return {
            id: "token-admin",
            name: "Cockpit Admin",
            role: "admin",
            method: "token",
          };
        }
      }
    }

    // 3. Signed HttpOnly session cookie
    const cookies = parseCookies(req.headers.cookie);
    const cookieVal = cookies[SESSION_COOKIE_NAME];
    if (cookieVal) {
      const session = verifySession(cookieVal, signingSecret);
      if (session) {
        if (session.email) {
          const resolved = resolveIdentityFromPeople(
            options.cwd,
            session.email,
            session.isTokenAdmin ? "admin" : "viewer",
          );
          return {
            ...resolved,
            method: "cookie",
          };
        }
        return {
          id: session.sub,
          name: session.name,
          role: session.isTokenAdmin ? "admin" : "viewer",
          method: "cookie",
        };
      }
    }

    return null;
  }

  function login(input: {
    token: string;
    email?: string;
    secure?: boolean;
  }): LoginResult {
    if (!effectiveToken) {
      return {
        ok: false,
        error: "Token sign-in is not configured on this server.",
      };
    }
    const candidate = input.token.trim();
    if (!candidate || !safeTokenEquals(candidate, effectiveToken)) {
      return { ok: false, error: "Invalid access token." };
    }

    const email = input.email?.trim() || undefined;
    const identity = email
      ? resolveIdentityFromPeople(options.cwd, email, "admin")
      : {
          id: "token-admin",
          name: "Cockpit Admin",
          role: "admin" as CockpitRole,
        };

    const payload: SessionPayload = {
      sub: identity.id,
      name: identity.name,
      ...(email ? { email } : {}),
      isTokenAdmin: !email,
      exp: Date.now() + ttlSeconds * 1000,
    };

    const signed = signSession(payload, signingSecret);
    return {
      ok: true,
      user: {
        ...identity,
        method: "cookie",
      },
      setCookieHeader: buildCookieHeader(signed, ttlSeconds, input.secure),
    };
  }

  function logoutHeader(secure?: boolean): string {
    return buildCookieHeader("", 0, secure);
  }

  return {
    enabled,
    hasTokenAuth: Boolean(effectiveToken),
    trustProxyHeaders,
    authenticate,
    login,
    logoutHeader,
  };
}
