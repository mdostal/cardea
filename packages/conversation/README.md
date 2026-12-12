# @cardea/conversation

Cardea's conversation engine: the back-and-forth conversation and its memory, kept as a separate, reusable package with no receptionist logic in it (D22). The receptionist application (`@cardea/receptionist`) builds on it; other products can too.

Today the package exports:

- `Secret`, a string wrapper whose `toString`, `toJSON` and `inspect` all read `[redacted]`; `reveal()` is the only way to read the value.
- The adapter mechanism's types: `AdapterDescriptor`, `RouteTemplate`, `Scope`, `ScopeStorage`, `ScopedSecrets`, and a registry skeleton, `createRegistry`, that rejects any descriptor whose `descriptorVersion` is not 1, naming the adapter. The selection hook `AdapterSelector` and `defaultSelector`, which always returns the configured adapter.
- The `Transport` port and the channel and turn types (`ChannelTraits`, `ContactRef`, `ContentPart`, `Turn`, `Reply`, `ReplyEvent`, `TurnHandler`). A `Turn` carries `origin: "party"` parts only.
- The shared wizard and doctor types (`WizardStep`, `WizardField`, `Answers`, `DoctorFinding`, `DoctorContext`), which the application imports from here.
- The conversation-safety contract (D38, D42):
  - trusted rules: `TrustedRules`, branded so that only a `RulesProvider` (`createRulesProvider`, fed from shipped code and operator settings) can make one, `rulesHash`, and `ModelInput` (`{ rules, context }`);
  - origin-tagged helpers `toolPart` and `memoryPart`, so a tool result or a memory value is data, never a party part or a rule;
  - limits: `ConversationLimits` (every member required and finite), `defaultLimits` (`maxToolCalls` 0), `validateLimits`, the engine's `LimitCounter` port, and the reserved per-receptionist `ReceptionistSessionLimits`;
  - the `OutputGuard` port with `GuardContext`, `GuardVerdict`, `GuardReasonCode`, `MonitorEvent` and `ConversationMonitor`;
  - `Action` (`forward` to an `OperatorTargetId` from `createOperatorTargets`, `take_message`, `end`) and the stop-only `RecordingControl` port;
  - the kill path: `Transport.terminate`, the reserved `VoiceRuntimeContract`, `TERMINATE_DEADLINE_MS` (500), and `runTurnWithSession`, which stops a turn when the session signal or the per-turn signal fires.

The `@cardea/conversation/testing` entry exports `guardPipeline`, a test pipeline that runs the `OutputGuard` on every reply and partial before a Transport stand-in sees it, holding partials in a small lookahead window.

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

The engine compiles with the `DOM` library so its types can name the web globals `AbortSignal` and `AbortController`, and with the `node` types so the allowlisted `node:crypto` import (used by `rulesHash`) type-checks. Both add types only; the identifier check above still fails on `fetch`, `WebSocket` and the other banned names.

This check is lint, not a sandbox. It reads source with the TypeScript compiler API and reads manifests; it does not stop code at run time. A dependency or a prototype trick (for example reaching `Function` through a constructor chain) can still reach the host, so review still matters.
