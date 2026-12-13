// `memory.builtin` in the application (R0.6). The adapter itself lives in the engine, behind the
// optional `@cardea/conversation/public` entry; this module is where the application names it, so
// the static adapter list imports every descriptor from inside `adapters/`. Its storage is the
// receptionist's own file: the composition root hands it a `ScopeStorage` over `adapter_kv`
// (`src/store/storage.ts`).
export { MEMORY_BUILTIN_ID, memoryBuiltin } from '@cardea/conversation/public';
