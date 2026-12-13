// The optional `@cardea/conversation/public` entry: the public knowledge
// shape, its reader and the built-in memory adapter that serves it. The root
// entry exports none of these, at run time or by name, so a product that
// wants only the conversation and adapter mechanism does not carry them
// (B5.20). Consumers read public entries through `guardedPublicReader`.

export { createBuiltinMemory, MEMORY_BUILTIN_ID, memoryBuiltin } from './memory/builtin.js';
export { type PublicEntry, PublicEntrySchema, type PublicKnowledgeReader } from './memory/public-entry.js';
export { guardedPublicReader } from './memory/public-reader.js';
