import type {
  EntityLinkInput,
  EntityRelation,
  KnowledgeRecord,
} from "./schema.js";

export type CrossToolReferences = {
  emails: string[];
  ticketKeys: string[];
  issueRefs: string[];
  domains: string[];
  handles: string[];
};

const TICKET_KEY_DENYLIST = new Set([
  "UTF-8",
  "UTF-16",
  "UTF-32",
  "SHA-1",
  "SHA-256",
  "SHA-384",
  "SHA-512",
  "AES-128",
  "AES-256",
  "RSA-2048",
  "RSA-4096",
  "ISO-8601",
  "TLS-1",
  "HTTP-2",
  "HTTP-3",
]);

const CONSUMER_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "fastmail.com",
  "hey.com",
  "mail.com",
  "zoho.com",
  "yandex.com",
]);

const COMMON_DOMAIN_TLDS = new Set([
  "com",
  "org",
  "net",
  "io",
  "co",
  "ai",
  "app",
  "dev",
  "cloud",
  "edu",
  "gov",
  "mil",
  "int",
  "uk",
  "de",
  "fr",
  "jp",
  "au",
  "ca",
  "nl",
  "se",
  "ch",
  "es",
  "it",
  "br",
  "in",
  "sg",
  "nz",
  "ie",
  "eu",
  "us",
  "me",
  "tv",
  "gg",
  "xyz",
  "tech",
  "info",
  "biz",
  "so",
  "to",
  "ly",
  "vc",
  "hq",
  "inc",
  "ltd",
  "pro",
  "site",
  "online",
  "store",
  "agency",
  "design",
  "systems",
  "solutions",
  "services",
  "software",
  "digital",
  "network",
  "finance",
  "health",
  "media",
  "studio",
  "team",
  "work",
  "world",
  "zone",
  "tools",
  "space",
  "run",
  "build",
  "page",
  "link",
  "live",
  "news",
  "blog",
  "docs",
  "wiki",
  "help",
  "support",
  "email",
  "chat",
  "social",
  "global",
  "company",
  "enterprises",
  "ventures",
  "capital",
  "partners",
  "consulting",
  "holdings",
  "group",
  "labs",
  "works",
  "data",
  "security",
  "corp",
  "internal",
  "local",
]);

const GENERIC_ENTITY_TITLES = new Set([
  "note",
  "notes",
  "meeting",
  "meetings",
  "update",
  "updates",
  "email",
  "ticket",
  "follow up",
  "followup",
  "decision",
  "project",
  "company",
  "person",
  "general",
  "misc",
  "summary",
  "status",
  "review",
  "call",
  "chat",
  "slack",
  "gmail",
  "zendesk",
  "issue",
  "bug",
  "task",
  "todo",
]);

const ENTITY_MENTION_TYPES = new Set(["company", "person", "project"]);

function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
}

function isValidDomainHostname(
  hostname: string,
  fromUrlOrEmail: boolean,
): boolean {
  const normalized = normalizeDomain(hostname);
  if (!normalized || normalized.length > 253 || !normalized.includes(".")) {
    return false;
  }
  const labels = normalized.split(".");
  if (labels.length < 2) {
    return false;
  }
  const tld = labels[labels.length - 1];
  if (!tld || !/^[a-z]{2,24}$/.test(tld)) {
    return false;
  }
  for (const label of labels) {
    if (
      !label ||
      label.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    ) {
      return false;
    }
  }
  if (!fromUrlOrEmail && !COMMON_DOMAIN_TLDS.has(tld)) {
    return false;
  }
  return true;
}

/**
 * Deterministic, zero-LLM extractor for cross-tool entity references:
 * emails, ticket keys (e.g. `PROJ-123`, `ZD-456`), PR/issue refs (`#123`),
 * domains (`acme.com`), and `@handles`.
 */
export function extractCrossToolReferences(text: string): CrossToolReferences {
  if (!text) {
    return {
      emails: [],
      ticketKeys: [],
      issueRefs: [],
      domains: [],
      handles: [],
    };
  }

  const emails = new Set<string>();
  const ticketKeys = new Set<string>();
  const issueRefs = new Set<string>();
  const domains = new Set<string>();
  const handles = new Set<string>();

  // 1. Emails (and their domains)
  const emailRegex =
    /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+))(?![A-Za-z0-9_%+-]|\.[A-Za-z0-9])/g;
  for (const match of text.matchAll(emailRegex)) {
    const rawEmail = match[1];
    const rawDomain = match[2];
    if (!rawEmail || !rawDomain) {
      continue;
    }
    const cleanEmail = rawEmail.toLowerCase().replace(/\.+$/, "");
    const cleanDomain = normalizeDomain(rawDomain);
    if (isValidDomainHostname(cleanDomain, true)) {
      emails.add(cleanEmail);
      domains.add(cleanDomain);
    }
  }

  // 2. Explicit URL hostnames
  const urlRegex = /https?:\/\/([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gi;
  for (const match of text.matchAll(urlRegex)) {
    const rawHost = match[1];
    if (rawHost && isValidDomainHostname(rawHost, true)) {
      domains.add(normalizeDomain(rawHost));
    }
  }

  // 3. Bare domains (filtered to real TLDs to avoid matching source filenames)
  const bareDomainRegex =
    /(?<![A-Za-z0-9@._%+-/])([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)(?![A-Za-z0-9@_%+-]|\.[A-Za-z0-9])/g;
  for (const match of text.matchAll(bareDomainRegex)) {
    const rawDomain = match[1];
    if (rawDomain && isValidDomainHostname(rawDomain, false)) {
      domains.add(normalizeDomain(rawDomain));
    }
  }

  // 4. Ticket keys (e.g. PROJ-123, ZD-456, ENG-42)
  const ticketRegex =
    /(?<![A-Za-z0-9_])([A-Z][A-Z0-9]{1,9}-\d{1,7})(?![A-Za-z0-9_-])/g;
  for (const match of text.matchAll(ticketRegex)) {
    const key = match[1];
    if (key && !TICKET_KEY_DENYLIST.has(key)) {
      ticketKeys.add(key);
    }
  }

  // 5. PR / issue references (#123 or org/repo#123), skipping URL fragments
  const textWithoutUrls = text.replace(/https?:\/\/[^\s)\]]+/gi, " ");
  const standaloneIssueRegex = /(?<![A-Za-z0-9_&#])#(\d{1,7})(?![A-Za-z0-9_])/g;
  for (const match of textWithoutUrls.matchAll(standaloneIssueRegex)) {
    const num = match[1];
    if (num) {
      issueRefs.add(`#${num}`);
    }
  }
  const repoIssueRegex =
    /(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#(\d{1,7})(?![A-Za-z0-9_])/g;
  for (const match of textWithoutUrls.matchAll(repoIssueRegex)) {
    const num = match[1];
    if (num) {
      issueRefs.add(`#${num}`);
    }
  }

  // 6. @handles (excluding email addresses via negative lookbehind)
  const handleRegex =
    /(?<![A-Za-z0-9._%+-])@([A-Za-z][A-Za-z0-9_.-]{0,38}[A-Za-z0-9_])(?![A-Za-z0-9_-])/g;
  for (const match of textWithoutUrls.matchAll(handleRegex)) {
    const rawHandle = match[1];
    if (!rawHandle) {
      continue;
    }
    const clean = rawHandle.replace(/\.+$/, "").toLowerCase();
    if (clean.length >= 2) {
      handles.add(`@${clean}`);
    }
  }

  return {
    emails: [...emails],
    ticketKeys: [...ticketKeys],
    issueRefs: [...issueRefs],
    domains: [...domains],
    handles: [...handles],
  };
}

/**
 * Normalizes a knowledge record title for deterministic cross-source entity matching.
 */
export function normalizeEntityTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isNonConsumerDomain(domain: string): boolean {
  return !CONSUMER_EMAIL_DOMAINS.has(normalizeDomain(domain));
}

function recordCombinedText(record: KnowledgeRecord): string {
  return `${record.title}\n${record.compiledTruth}\n${record.tags.join(" ")}`;
}

function normalizedPhraseText(text: string): string {
  return ` ${normalizeEntityTitle(text)} `;
}

function isLinkableEntityTitle(
  record: KnowledgeRecord,
  normalizedTitle: string,
): boolean {
  if (!ENTITY_MENTION_TYPES.has(record.type)) {
    return false;
  }
  if (normalizedTitle.length < 4) {
    return false;
  }
  if (GENERIC_ENTITY_TITLES.has(normalizedTitle)) {
    return false;
  }
  return true;
}

export type RecordSignalProfile = {
  record: KnowledgeRecord;
  refs: CrossToolReferences;
  nonConsumerDomains: Set<string>;
  emails: Set<string>;
  ticketKeys: Set<string>;
  issueRefs: Set<string>;
  handles: Set<string>;
  normalizedTitle: string;
  paddedPhraseText: string;
};

export function buildRecordSignalProfile(
  record: KnowledgeRecord,
): RecordSignalProfile {
  const combined = recordCombinedText(record);
  const refs = extractCrossToolReferences(combined);
  return {
    record,
    refs,
    nonConsumerDomains: new Set(refs.domains.filter(isNonConsumerDomain)),
    emails: new Set(refs.emails),
    ticketKeys: new Set(refs.ticketKeys),
    issueRefs: new Set(refs.issueRefs),
    handles: new Set(refs.handles),
    normalizedTitle: normalizeEntityTitle(record.title),
    paddedPhraseText: normalizedPhraseText(combined),
  };
}

function intersection<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): T[] {
  const result: T[] = [];
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) {
      result.push(item);
    }
  }
  return result;
}

function sourceFamily(source: string): string {
  const idx = source.indexOf(":");
  return (idx > 0 ? source.slice(0, idx) : source).trim().toLowerCase();
}

/**
 * Computes a deterministic auto-link between two distinct active records if
 * they share cross-tool identifiers (ticket keys, emails, non-consumer domains,
 * issue refs, @handles) or normalized entity titles.
 */
export function computeAutoLinkCandidate(
  a: RecordSignalProfile,
  b: RecordSignalProfile,
): EntityLinkInput | null {
  if (a.record.id === b.record.id) {
    return null;
  }

  const evidence: string[] = [];
  let bestWeight = 0;
  let relation: EntityRelation = "related_to";
  let fromId = a.record.id < b.record.id ? a.record.id : b.record.id;
  let toId = a.record.id < b.record.id ? b.record.id : a.record.id;
  let directional = false;

  const setDirectional = (
    nextFrom: string,
    nextTo: string,
    nextRelation: EntityRelation,
    weight: number,
  ) => {
    if (!directional || weight > bestWeight) {
      fromId = nextFrom;
      toId = nextTo;
      relation = nextRelation;
      directional = true;
    }
    if (weight > bestWeight) {
      bestWeight = weight;
    }
  };

  const setUndirected = (weight: number) => {
    if (weight > bestWeight) {
      bestWeight = weight;
    }
  };

  const crossSourceBoost =
    sourceFamily(a.record.source) !== sourceFamily(b.record.source) ? 0.05 : 0;

  // 1. Shared ticket keys (e.g. ZD-456, PROJ-123)
  const sharedTickets = intersection(a.ticketKeys, b.ticketKeys);
  if (sharedTickets.length > 0) {
    for (const key of sharedTickets.slice(0, 3)) {
      evidence.push(`ticket:${key}`);
    }
    setUndirected(0.9 + crossSourceBoost);
  }

  // 2. Exact normalized title match
  if (
    a.normalizedTitle.length >= 4 &&
    !GENERIC_ENTITY_TITLES.has(a.normalizedTitle) &&
    a.normalizedTitle === b.normalizedTitle
  ) {
    evidence.push(`title:${a.normalizedTitle}`);
    setUndirected(0.92 + crossSourceBoost);
  }

  // 3. Shared email addresses
  const sharedEmails = intersection(a.emails, b.emails);
  if (sharedEmails.length > 0) {
    for (const email of sharedEmails.slice(0, 3)) {
      evidence.push(`email:${email}`);
    }
    if (a.record.type === "person" && b.record.type !== "person") {
      setDirectional(
        b.record.id,
        a.record.id,
        "mentions",
        0.88 + crossSourceBoost,
      );
    } else if (b.record.type === "person" && a.record.type !== "person") {
      setDirectional(
        a.record.id,
        b.record.id,
        "mentions",
        0.88 + crossSourceBoost,
      );
    } else {
      setUndirected(0.86 + crossSourceBoost);
    }
  }

  // 4. Shared non-consumer domains (e.g. acme.com)
  const sharedDomains = intersection(
    a.nonConsumerDomains,
    b.nonConsumerDomains,
  );
  if (sharedDomains.length > 0) {
    for (const domain of sharedDomains.slice(0, 3)) {
      evidence.push(`domain:${domain}`);
    }
    if (a.record.type === "company" && b.record.type !== "company") {
      setDirectional(
        b.record.id,
        a.record.id,
        "belongs_to",
        0.85 + crossSourceBoost,
      );
    } else if (b.record.type === "company" && a.record.type !== "company") {
      setDirectional(
        a.record.id,
        b.record.id,
        "belongs_to",
        0.85 + crossSourceBoost,
      );
    } else {
      setUndirected(0.78 + crossSourceBoost);
    }
  }

  // 5. Entity title mentioned in another record's text
  if (a.normalizedTitle !== b.normalizedTitle) {
    const aMentionsB =
      isLinkableEntityTitle(b.record, b.normalizedTitle) &&
      a.paddedPhraseText.includes(` ${b.normalizedTitle} `);
    const bMentionsA =
      isLinkableEntityTitle(a.record, a.normalizedTitle) &&
      b.paddedPhraseText.includes(` ${a.normalizedTitle} `);

    if (aMentionsB && !bMentionsA) {
      evidence.push(`mentions:${b.normalizedTitle}`);
      setDirectional(
        a.record.id,
        b.record.id,
        b.record.type === "company" && sharedDomains.length > 0
          ? "belongs_to"
          : "mentions",
        0.84 + crossSourceBoost,
      );
    } else if (bMentionsA && !aMentionsB) {
      evidence.push(`mentions:${a.normalizedTitle}`);
      setDirectional(
        b.record.id,
        a.record.id,
        a.record.type === "company" && sharedDomains.length > 0
          ? "belongs_to"
          : "mentions",
        0.84 + crossSourceBoost,
      );
    } else if (aMentionsB && bMentionsA) {
      evidence.push(`mentions:${a.normalizedTitle}`);
      setUndirected(0.84 + crossSourceBoost);
    }
  }

  // 6. Shared PR / issue references (#123)
  const sharedIssues = intersection(a.issueRefs, b.issueRefs);
  if (sharedIssues.length > 0) {
    for (const ref of sharedIssues.slice(0, 3)) {
      evidence.push(`issue:${ref}`);
    }
    setUndirected(0.8 + crossSourceBoost);
  }

  // 7. Shared @handles
  const sharedHandles = intersection(a.handles, b.handles);
  if (sharedHandles.length > 0) {
    for (const handle of sharedHandles.slice(0, 3)) {
      evidence.push(`handle:${handle}`);
    }
    setUndirected(0.72 + crossSourceBoost);
  }

  if (evidence.length === 0) {
    return null;
  }

  const multiSignalBonus = Math.min(0.08, (evidence.length - 1) * 0.03);
  const weight = Number(
    Math.min(1.0, bestWeight + multiSignalBonus).toFixed(3),
  );

  return {
    fromId,
    toId,
    relation,
    weight,
    evidence: evidence.join(", "),
  };
}
