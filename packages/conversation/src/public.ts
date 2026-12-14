// The optional `@cardea/conversation/public` entry: the public knowledge
// shape, its reader, the built-in memory adapter that serves it, and the
// knowledge-graph storage port and kind registry. The root entry exports none
// of the public-entry symbols, at run time or by name (B5.20). Consumers read
// public entries through `guardedPublicReader`.

export { type BuiltinMemoryOptions, createBuiltinMemory, MEMORY_BUILTIN_ID, memoryBuiltin } from './memory/builtin.js';
export {
  type ConversationRecordInput,
  type ConversationTurnInput,
  type ExportRecord,
  type ForgetReport,
  type KnowledgeEdge,
  type KnowledgeGraph,
  type KnowledgeKey,
  type KnowledgeKeyKind,
  type KnowledgeNode,
  type KnowledgeNodeInput,
  type KnowledgePropValue,
  type MemoryFeatures,
  type MemoryWriter,
  type RecallOptions,
  type RecallPassage,
  type SearchHit,
  writerProvenance,
} from './memory/contract.js';
export {
  type ConversationStorage,
  conversationTexts,
  createMemoryConversationStorage,
  createMemoryGraphStorage,
  type GraphStorage,
  type MemoryGraphStorage,
  normaliseKey,
  type StoredEdgeRow,
  type StoredKeyRow,
  type StoredNodeRow,
  type TextIndexName,
  type TextSearchHit,
} from './memory/graph-storage.js';
export {
  hasKind,
  KNOWLEDGE_BODY_MAX_CHARS,
  KNOWLEDGE_ID_PATTERN,
  KNOWLEDGE_NEIGHBOURS_MAX_DEPTH,
  KNOWLEDGE_PROPS_MAX_KEYS,
  KNOWLEDGE_SEARCH_MAX_LIMIT,
  KNOWLEDGE_TITLE_MAX_CHARS,
  KnowledgeValidationError,
  registeredKinds,
  registerKind,
  type ValidatedNodeInput,
  validateNode,
} from './memory/kinds.js';
export {
  PUBLIC_SEARCH_MAX_LIMIT,
  type PublicEntry,
  PublicEntrySchema,
  type PublicKnowledgeReader,
} from './memory/public-entry.js';
export { guardedPublicReader, type PublicSource } from './memory/public-reader.js';
