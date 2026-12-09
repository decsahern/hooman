export {
  KNOWLEDGE_SCOPES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_AUTHORITIES,
  KNOWLEDGE_STATUSES,
  KNOWLEDGE_EVENT_TYPES,
  RECORD_VISIBILITIES,
  ENTITY_RELATIONS,
  AUTHORITY_WEIGHTS,
  RecordAclSchema,
  KnowledgeViewerContextSchema,
  KnowledgeRecordInputSchema,
  EntityLinkInputSchema,
  type KnowledgeScope,
  type KnowledgeEntityType,
  type KnowledgeAuthority,
  type KnowledgeStatus,
  type KnowledgeEventType,
  type RecordVisibility,
  type RecordAcl,
  type KnowledgeViewerContext,
  type KnowledgeRecordInput,
  type UpsertRecordInput,
  type KnowledgeRecord,
  type KnowledgeEvent,
  type KnowledgeCitation,
  type KnowledgeSearchHit,
  type KnowledgeSearchResponse,
  type EntityRelation,
  type EntityLinkInput,
  type EntityLink,
  type EntityGraphOptions,
  type EntityGraphResult,
} from "./schema.js";
export {
  extractCrossToolReferences,
  normalizeEntityTitle,
  isNonConsumerDomain,
  type CrossToolReferences,
} from "./graph.js";
export {
  KnowledgeStore,
  canAccessKnowledgeRecord,
  type KnowledgeSearchOptions,
  type KnowledgeListOptions,
} from "./store.js";
export {
  KNOWLEDGE_SEARCH_TOOL_NAME,
  KNOWLEDGE_UPSERT_TOOL_NAME,
  KNOWLEDGE_CORRECT_TOOL_NAME,
  KNOWLEDGE_GRAPH_TOOL_NAME,
  createKnowledgeTools,
} from "./tools.js";
export { startKnowledgeMcpServer } from "./mcp-server.js";
export {
  computeTextEmbedding,
  embedKnowledgeText,
  setEmbeddingProvider,
  type EmbeddingProvider,
} from "./embeddings.js";
export {
  redactSensitiveText,
  autoIngestWorkspaceContext,
  type AutoIngestOptions,
  type AutoIngestCategoryCounts,
  type AutoIngestResult,
} from "./auto-ingest.js";
