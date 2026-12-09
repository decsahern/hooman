import { z } from "zod";

export const KNOWLEDGE_SCOPES = ["user", "project", "org"] as const;
export type KnowledgeScope = (typeof KNOWLEDGE_SCOPES)[number];

export const KNOWLEDGE_ENTITY_TYPES = [
  "person",
  "company",
  "project",
  "decision",
  "follow_up",
  "meeting",
  "note",
] as const;
export type KnowledgeEntityType = (typeof KNOWLEDGE_ENTITY_TYPES)[number];

export const KNOWLEDGE_AUTHORITIES = [
  "owner",
  "lead",
  "member",
  "inferred",
] as const;
export type KnowledgeAuthority = (typeof KNOWLEDGE_AUTHORITIES)[number];

export const AUTHORITY_WEIGHTS: Record<KnowledgeAuthority, number> = {
  owner: 100,
  lead: 80,
  member: 50,
  inferred: 20,
};

export const KNOWLEDGE_STATUSES = [
  "confirmed",
  "candidate",
  "superseded",
] as const;
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];

export const KNOWLEDGE_EVENT_TYPES = [
  "created",
  "updated",
  "confirmed",
  "superseded",
  "flagged_wrong",
  "corrected",
] as const;
export type KnowledgeEventType = (typeof KNOWLEDGE_EVENT_TYPES)[number];

export const RECORD_VISIBILITIES = ["org", "role", "restricted"] as const;
export type RecordVisibility = (typeof RECORD_VISIBILITIES)[number];

export const RecordAclSchema = z.object({
  visibility: z.enum(RECORD_VISIBILITIES).optional(),
  allowedRoles: z.array(z.string().trim().min(1)).optional(),
  allowedActors: z.array(z.string().trim().min(1)).optional(),
  sourceAcl: z.record(z.string(), z.unknown()).optional(),
});

export type RecordAcl = {
  visibility?: RecordVisibility;
  allowedRoles?: string[];
  allowedActors?: string[];
  sourceAcl?: Record<string, unknown>;
};

export const KnowledgeViewerContextSchema = z.object({
  actor: z.string().trim().min(1).optional(),
  role: z.string().trim().min(1).optional(),
  isAdmin: z.boolean().optional(),
});

export type KnowledgeViewerContext = {
  actor?: string;
  role?: string;
  isAdmin?: boolean;
};

export const KnowledgeRecordInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  scope: z.enum(KNOWLEDGE_SCOPES).default("project"),
  type: z.enum(KNOWLEDGE_ENTITY_TYPES).default("note"),
  slug: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1),
  compiledTruth: z.string().trim().min(1),
  authority: z.enum(KNOWLEDGE_AUTHORITIES).default("member"),
  status: z.enum(KNOWLEDGE_STATUSES).default("confirmed"),
  supersedesId: z.string().trim().min(1).optional(),
  entityScope: z.string().trim().min(1).default("global"),
  source: z.string().trim().min(1).default("manual"),
  actor: z.string().trim().min(1).default("system"),
  tags: z.array(z.string().trim().min(1)).default([]),
  embedding: z.array(z.number()).optional(),
  visibility: z.enum(RECORD_VISIBILITIES).optional(),
  allowedRoles: z.array(z.string().trim().min(1)).optional(),
  allowedActors: z.array(z.string().trim().min(1)).optional(),
  sourceAcl: z.record(z.string(), z.unknown()).optional(),
});

export type KnowledgeRecordInput = z.input<typeof KnowledgeRecordInputSchema>;
export type UpsertRecordInput = KnowledgeRecordInput;

export type KnowledgeRecord = {
  id: string;
  scope: KnowledgeScope;
  type: KnowledgeEntityType;
  slug: string;
  title: string;
  compiledTruth: string;
  authority: KnowledgeAuthority;
  authorityWeight: number;
  status: KnowledgeStatus;
  supersedesId?: string;
  entityScope: string;
  source: string;
  tags: string[];
  embedding?: number[];
  visibility?: RecordVisibility;
  allowedRoles?: string[];
  allowedActors?: string[];
  sourceAcl?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  verifiedAt?: string;
};

export type KnowledgeEvent = {
  id: string;
  recordId: string;
  eventType: KnowledgeEventType;
  actor: string;
  note: string;
  payload?: Record<string, unknown>;
  createdAt: string;
};

export type KnowledgeCitation = {
  id: string;
  slug: string;
  title: string;
  type: KnowledgeEntityType;
  scope: KnowledgeScope;
  authority: KnowledgeAuthority;
  status: KnowledgeStatus;
  source: string;
  updatedAt: string;
};

export type KnowledgeSearchHit = {
  record: KnowledgeRecord;
  score: number;
  citation: KnowledgeCitation;
};

export type KnowledgeSearchResponse = {
  grounded: boolean;
  message?: string;
  hits: KnowledgeSearchHit[];
};

export const ENTITY_RELATIONS = [
  "mentions",
  "belongs_to",
  "authored_by",
  "related_to",
  "blocks",
  "resolves",
  "supersedes",
] as const;
export type EntityRelation = (typeof ENTITY_RELATIONS)[number];

export const EntityLinkInputSchema = z.object({
  fromId: z.string().trim().min(1),
  toId: z.string().trim().min(1),
  relation: z.enum(ENTITY_RELATIONS),
  weight: z.number().finite().positive().max(100).default(1.0),
  evidence: z.string().trim().min(1).optional(),
});

export type EntityLinkInput = z.input<typeof EntityLinkInputSchema>;

export type EntityLink = {
  id: string;
  fromId: string;
  toId: string;
  relation: EntityRelation;
  weight: number;
  evidence?: string;
  createdAt: string;
};

export type EntityGraphOptions = {
  depth?: number;
  limit?: number;
  viewer?: KnowledgeViewerContext;
};

export type EntityGraphResult = {
  root: KnowledgeRecord | null;
  nodes: KnowledgeRecord[];
  edges: EntityLink[];
};
