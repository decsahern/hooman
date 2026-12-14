import { createHmac, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { DaemonProfile } from "../profiles/schema.js";

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

/**
 * Verifies an HMAC-SHA256 webhook signature (`sha256=<hex>` or `<hex>`)
 * using constant-time comparison.
 */
export function verifyHmacSignature(
  payload: string | Buffer,
  secret: string,
  signatureHeader: string | undefined,
): boolean {
  if (!secret || !signatureHeader) {
    return false;
  }
  const cleanHeader = signatureHeader.trim().replace(/^sha256=/i, "");
  if (!/^[0-9a-f]{64}$/i.test(cleanHeader)) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  const actualBuf = Buffer.from(cleanHeader.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expected, "hex");
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export type WebhookRouteConfig = {
  id?: string;
  path: string;
  /** Direct shared secret (verified via HMAC-SHA256 when set). */
  secret?: string;
  /** Environment variable holding the shared secret (fails closed if configured but unset). */
  secretEnv?: string;
  profile?: DaemonProfile;
  profileId?: string;
  promptTemplate?: string;
};

export type WebhookEventContext = {
  path: string;
  route: WebhookRouteConfig;
  profile?: DaemonProfile;
  body: unknown;
  rawBody: string;
  headers: IncomingHttpHeaders;
};

export type WebhookDispatch = (
  event: WebhookEventContext,
) => Promise<void> | void;

export type WebhookTriggerServer = {
  server: Server;
  start: () => Promise<{ host: string; port: number }>;
  close: () => Promise<void>;
};

function normalizeWebhookPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return "/";
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function headerAsString(
  header: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(header)) {
    return header[0];
  }
  return header;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: Record<string, unknown>,
): void {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(payload));
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
        settled = true;
        reject(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    });
  });
}

/**
 * Lightweight local HTTP webhook trigger server bound to `127.0.0.1` by default,
 * enforcing HMAC-SHA256 signatures when a secret is configured and routing matched
 * triggers to their `DaemonProfile`.
 */
export function createWebhookServer(options: {
  routes: readonly WebhookRouteConfig[];
  onEvent: WebhookDispatch;
  host?: string;
  port?: number;
}): WebhookTriggerServer {
  const routeMap = new Map<string, WebhookRouteConfig>();
  for (const route of options.routes) {
    const normalizedPath = normalizeWebhookPath(route.path);
    routeMap.set(normalizedPath, { ...route, path: normalizedPath });
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const urlPath = normalizeWebhookPath((req.url ?? "/").split("?")[0] ?? "/");

    if (urlPath === "/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, service: "daemon-webhook-server" });
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    const route = routeMap.get(urlPath);
    if (!route) {
      sendJson(res, 404, { ok: false, error: "Unknown webhook route" });
      return;
    }

    void (async () => {
      let rawBuf: Buffer;
      try {
        rawBuf = await readRawBody(req);
      } catch (error) {
        if (error instanceof Error && error.message === "PAYLOAD_TOO_LARGE") {
          sendJson(res, 413, { ok: false, error: "Payload too large" });
          return;
        }
        sendJson(res, 400, { ok: false, error: "Failed to read request body" });
        return;
      }

      const secretRequired = Boolean(
        route.secret !== undefined || route.secretEnv !== undefined,
      );
      const resolvedSecret =
        route.secret?.trim() ||
        (route.secretEnv ? process.env[route.secretEnv]?.trim() : undefined);

      if (secretRequired) {
        const sig =
          headerAsString(req.headers["x-hooman-signature"]) ??
          headerAsString(req.headers["x-hub-signature-256"]) ??
          headerAsString(req.headers["x-webhook-signature"]);
        if (
          !resolvedSecret ||
          !verifyHmacSignature(rawBuf, resolvedSecret, sig)
        ) {
          sendJson(res, 401, { ok: false, error: "Invalid signature" });
          return;
        }
      }

      const rawBody = rawBuf.toString("utf8");
      let parsed: unknown = rawBody;
      if (rawBody.trim()) {
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          parsed = rawBody;
        }
      }

      try {
        await options.onEvent({
          path: urlPath,
          route,
          ...(route.profile ? { profile: route.profile } : {}),
          body: parsed,
          rawBody,
          headers: req.headers,
        });
        const profileId = route.profile?.id ?? route.profileId;
        sendJson(res, 202, {
          ok: true,
          accepted: true,
          ...(profileId ? { profileId } : {}),
        });
      } catch {
        if (!res.headersSent) {
          sendJson(res, 500, {
            ok: false,
            error: "Webhook dispatch failed",
          });
        }
      }
    })();
  });

  return {
    server,
    start: () =>
      new Promise<{ host: string; port: number }>((resolve, reject) => {
        const host = options.host ?? "127.0.0.1";
        const onError = (err: Error) => {
          server.off("error", onError);
          reject(err);
        };
        server.once("error", onError);
        server.listen(options.port ?? 0, host, () => {
          server.off("error", onError);
          const addr = server.address();
          const port =
            addr && typeof addr === "object" ? addr.port : (options.port ?? 0);
          resolve({ host, port });
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      }),
  };
}
