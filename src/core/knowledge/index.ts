export {
  KNOWLEDGE_SCOPES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_AUTHORITIES,
  KNOWLEDGE_STATUSES,
  KNOWLEDGE_EVENT_TYPES,
  RECORD_VISIBILITIES,
  AUTHORITY_WEIGHTS,
  RecordAclSchema,
  KnowledgeViewerContextSchema,
  KnowledgeRecordInputSchema,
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
} from "./schema.js";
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
  createKnowledgeTools,
} from "./tools.js";
export { startKnowledgeMcpServer } from "./mcp-server.js";
export {
  computeTextEmbedding,
  embedKnowledgeText,
  setEmbeddingProvider,
  type EmbeddingProvider,
} from "./embeddings.js";
