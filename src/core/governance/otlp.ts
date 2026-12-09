import type { LedgerEventInput, LedgerEventRow } from "./ledger.js";

const DEFAULT_OTLP_TIMEOUT_MS = 3_000;
const SENSITIVE_META_KEY =
  /(?:api[_-]?key|secret|token|password|authorization|private[_-]?key)/i;

type OtlpAnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean };

type OtlpKeyValue = {
  key: string;
  value: OtlpAnyValue;
};

export type OtlpExportLogsServiceRequest = {
  resourceLogs: Array<{
    resource: {
      attributes: OtlpKeyValue[];
    };
    scopeLogs: Array<{
      scope: {
        name: string;
      };
      logRecords: Array<{
        timeUnixNano: string;
        observedTimeUnixNano: string;
        severityNumber: number;
        severityText: string;
        body: { stringValue: string };
        attributes: OtlpKeyValue[];
      }>;
    }>;
  }>;
};

export type OtlpExportOptions = {
  endpoint?: string;
  headers?: Record<string, string>;
  serviceName?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export type OtlpExportResult = {
  exported: boolean;
  skipped?: boolean;
  statusCode?: number;
  error?: string;
};

/**
 * OTLP export is strictly opt-in and OFF by default unless
 * `HOOMAN_OTLP_ENDPOINT` (or an explicit `endpoint` option) is configured.
 */
export function isOtlpEnabled(endpoint?: string): boolean {
  const target = (endpoint ?? process.env.HOOMAN_OTLP_ENDPOINT)?.trim();
  return Boolean(target);
}

/**
 * Parses `HOOMAN_OTLP_HEADERS` in standard OTel `key=value,key2=value2` format.
 */
export function parseOtlpHeaders(
  raw: string | undefined = process.env.HOOMAN_OTLP_HEADERS,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw?.trim()) {
    return headers;
  }
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (key && value) {
      headers[key] = value;
    }
  }
  return headers;
}

function toUnixNanoString(isoTimestamp?: string): string {
  const ms = isoTimestamp ? Date.parse(isoTimestamp) : Date.now();
  const safeMs = Number.isFinite(ms) ? Math.trunc(ms) : Date.now();
  return (BigInt(safeMs) * 1_000_000n).toString();
}

function severityForEvent(eventType: LedgerEventInput["eventType"]): {
  severityNumber: number;
  severityText: string;
} {
  if (eventType === "budget_halt") {
    return { severityNumber: 17, severityText: "ERROR" };
  }
  if (eventType === "policy_deny" || eventType === "hook_block") {
    return { severityNumber: 13, severityText: "WARN" };
  }
  return { severityNumber: 9, severityText: "INFO" };
}

function toOtlpValue(value: unknown): OtlpAnyValue | null {
  if (typeof value === "string") {
    return { stringValue: value };
  }
  if (typeof value === "boolean") {
    return { boolValue: value };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value };
  }
  return null;
}

export function buildOtlpLogPayload(
  event: LedgerEventRow | LedgerEventInput,
  options: { serviceName?: string } = {},
): OtlpExportLogsServiceRequest {
  const serviceName = options.serviceName?.trim() || "hooman";
  const timeUnixNano = toUnixNanoString(event.timestamp);
  const { severityNumber, severityText } = severityForEvent(event.eventType);

  const attributes: OtlpKeyValue[] = [
    { key: "hooman.event.type", value: { stringValue: event.eventType } },
  ];

  if ("id" in event && event.id) {
    attributes.push({
      key: "hooman.event.id",
      value: { stringValue: event.id },
    });
  }
  if (event.sessionId) {
    attributes.push({
      key: "hooman.session.id",
      value: { stringValue: event.sessionId },
    });
  }
  if (event.profileId) {
    attributes.push({
      key: "hooman.profile.id",
      value: { stringValue: event.profileId },
    });
  }
  if (event.actor) {
    attributes.push({
      key: "hooman.actor",
      value: { stringValue: event.actor },
    });
  }
  if (event.toolName) {
    attributes.push({
      key: "hooman.tool.name",
      value: { stringValue: event.toolName },
    });
  }
  if (event.decision) {
    attributes.push({
      key: "hooman.decision",
      value: { stringValue: event.decision },
    });
  }
  if (typeof event.inputTokens === "number") {
    attributes.push({
      key: "hooman.usage.input_tokens",
      value: { intValue: String(Math.trunc(event.inputTokens)) },
    });
  }
  if (typeof event.outputTokens === "number") {
    attributes.push({
      key: "hooman.usage.output_tokens",
      value: { intValue: String(Math.trunc(event.outputTokens)) },
    });
  }
  if (typeof event.costUsd === "number") {
    attributes.push({
      key: "hooman.usage.cost_usd",
      value: { doubleValue: event.costUsd },
    });
  }

  if (event.metadata) {
    for (const [key, rawValue] of Object.entries(event.metadata)) {
      if (SENSITIVE_META_KEY.test(key)) {
        continue;
      }
      const otlpVal = toOtlpValue(rawValue);
      if (otlpVal) {
        attributes.push({ key: `hooman.meta.${key}`, value: otlpVal });
      }
    }
  }

  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: serviceName } },
            {
              key: "telemetry.sdk.name",
              value: { stringValue: "hooman-governance" },
            },
          ],
        },
        scopeLogs: [
          {
            scope: { name: "hooman.governance.ledger" },
            logRecords: [
              {
                timeUnixNano,
                observedTimeUnixNano: timeUnixNano,
                severityNumber,
                severityText,
                body: { stringValue: `hooman.ledger.${event.eventType}` },
                attributes,
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * Best-effort, non-throwing OTLP/HTTP JSON exporter for governance ledger events.
 * Returns `{ exported: false, skipped: true }` when OTLP export is disabled.
 */
export async function exportLedgerEventOtlp(
  event: LedgerEventRow | LedgerEventInput,
  options: OtlpExportOptions = {},
): Promise<OtlpExportResult> {
  const endpoint = (
    options.endpoint ?? process.env.HOOMAN_OTLP_ENDPOINT
  )?.trim();
  if (!endpoint) {
    return { exported: false, skipped: true };
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OTLP_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload = buildOtlpLogPayload(event, {
      serviceName: options.serviceName,
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...parseOtlpHeaders(),
      ...(options.headers ?? {}),
    };

    const response = await fetchFn(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        exported: false,
        statusCode: response.status,
        error: `OTLP collector responded with HTTP ${response.status}`,
      };
    }

    return {
      exported: true,
      statusCode: response.status,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      exported: false,
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}
