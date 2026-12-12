# @cardea/conversation

Cardea's conversation engine: the back-and-forth conversation and its memory, kept as a separate, reusable package with no receptionist logic in it (D22). The receptionist application (`@cardea/receptionist`) builds on it; other products can too.

Today the package exports `Secret`, a string wrapper whose `toString`, `toJSON` and `inspect` all read `[redacted]`; `reveal()` is the only way to read the value. The `@cardea/conversation/testing` entry is empty until the conformance harness lands.

## Entries

- `@cardea/conversation`: the engine API.
- `@cardea/conversation/testing`: test helpers for engine consumers.

Both point into `dist/` with a `types` condition. Nothing else is exported, and the application may import the engine only through these two entries.

## The boundary

The engine does not touch the host. Its tests (`test/boundary.test.ts`) fail when:

- any import names a module other than a relative path inside `src/`, `zod`, `node:crypto` or `node:events`. Re-exports, type-only imports, `import x = require()`, import types, ambient module declarations and triple-slash references count as imports;
- the source names `process`, `globalThis`, `fetch`, `eval`, `Function`, `require`, `WebSocket`, `XMLHttpRequest` or another alias of the global object (`global`, `self`, `window`, `Deno`, `Bun`), or uses an `import(` expression or `import.meta`;
- any dependency field of `package.json`, or the engine's subtree of the root `package-lock.json`, names a package other than `zod`. `zod` is a peer dependency (Zod 4) and the engine has no `engines` field.

The built-in allowlist is exactly `node:crypto` and `node:events`. Widening it is a reviewed change in the same pull request as the code that needs it.

This check is lint, not a sandbox. It reads source with the TypeScript compiler API and reads manifests; it does not stop code at run time. A dependency or a prototype trick (for example reaching `Function` through a constructor chain) can still reach the host, so review still matters.
