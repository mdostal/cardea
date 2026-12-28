# Build-Time Gate Check: `mem0ai` (`memory.mem0`)

- **Ticket:** PANT-2377 (`m5-memory-mem0-adapter`)
- **Date:** 2026-12-14
- **Verdict:** **FAIL — not shipped**

Per `.pHive/epics/cardea-s3-memory-rules/stories/m5-memory-mem0-adapter.yaml` (step 1 gate and acceptance criterion M5.56), `mem0ai` was verified at build time before writing any adapter code. Because the native-build / `--ignore-scripts` gate failed, the story stops here with this record and no adapter.

## Gate Results

| Check | Result | Findings |
| --- | --- | --- |
| Package & version | `mem0ai@3.3.1` | Latest published version on npm (`dist.unpackedSize`: 4,136,943 bytes). |
| Licence | **PASS** | `Apache-2.0`. |
| Install under `npm ci --ignore-scripts` (no native build, no download at install) | **FAIL** | `mem0ai@3.3.1` declares `"better-sqlite3": "^12.6.2"` as a **required** `peerDependency` (not marked `optional: true` in `peerDependenciesMeta`). `better-sqlite3` has an install script (`hasInstallScript: true`) that runs `prebuild-install` (network download) or `node-gyp rebuild` (native C++ compilation). Under `npm ci --ignore-scripts`, `npm ci` exits 0, but `better_sqlite3.node` is never downloaded or built, and runtime instantiation fails immediately. |
| Dependency tree size | Recorded (87 packages, 55 MB) | `npm install --ignore-scripts mem0ai@3.3.1` installs 87 packages (`node_modules` size: 55 MB), including `openai@^4.93.0`, `axios@^1.18.0`, `zod@^3.24.1` (Cardea uses `zod@^4`), `uuid@^11.1.1`, `better-sqlite3@^12.6.2` (plus `prebuild-install` / `bindings` / `node-gyp` helpers), and `compromise@^14.0.0`. `npm audit` also reports 3 high-severity vulnerabilities in the installed tree. |
| Open-source mode with a local store | **FAIL** | Both `SQLiteManager` (history store) and `_MemoryVectorStore` (`vectorStore.provider: "memory"`, the only local vector store in `mem0ai/oss`) hard-require `better-sqlite3` rather than Node's built-in `node:sqlite`. Even with `disableHistory: true`, constructing `new Memory({ vectorStore: { provider: "memory", ... }, disableHistory: true })` throws `Error: Could not locate the bindings file` under `npm ci --ignore-scripts`. |
| Embedding model without new operator prerequisite | Conditional (not blocking) | Cardea's `llm.openai`, `llm.google`, and `llm.openai-compatible` adapters can share their configured API key for embeddings, whereas `llm.anthropic` has no embeddings API and would require a separate `embedding` wizard step (D45). Not reached because the native-addon install gate already failed. |
| Telemetry | Opt-out via env var | `mem0ai/oss` enables PostHog telemetry by default (`MEM0_TELEMETRY = true`, endpoint `https://us.i.posthog.com/i/v0/e/`), evaluated at module-load time from `process.env.MEM0_TELEMETRY === "false"`. Disabling it requires setting `MEM0_TELEMETRY=false` before importing `mem0ai/oss`. |

## Reproduction Evidence

Executed in an isolated scratch directory outside the repository:

1. `npm install --ignore-scripts mem0ai@3.3.1 && npm ci --ignore-scripts`
   - Installed 87 packages (`55M node_modules`).
   - `package-lock.json` inspection: `Packages with install scripts: [ 'node_modules/better-sqlite3' ]`.
2. `import { Memory } from "mem0ai/oss"` with default local history + local memory vector store:
   - Fails in `new SQLiteManager` (`node_modules/mem0ai/dist/oss/index.mjs:4853`) with `Error: Could not locate the bindings file` for `better_sqlite3.node`.
3. `import { Memory } from "mem0ai/oss"` with `disableHistory: true` and `vectorStore: { provider: "memory", ... }`:
   - Fails in `new _MemoryVectorStore` (`node_modules/mem0ai/dist/oss/index.mjs:826`) with `Error: Could not locate the bindings file` for `better_sqlite3.node`.

## Conclusion

Per the story's design decision ("a memory library that needs native code or a download at install does not fit the standalone-first rule and is not shipped") and step 1 gate rule, `memory.mem0` is **not shipped** in Epic 5. Operators who want external memory continue to use `memory.mcp` (shipped in `m5-memory-mcp-adapter`, PANT-2376). Revisit only if a future `mem0ai` release removes its hard `better-sqlite3` requirement in favour of `node:sqlite` or a pure-JS local store.
