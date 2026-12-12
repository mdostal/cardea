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

- The S1 contracts (types, two schemas, no behaviour):
  - the model port: `LlmAdapter`, `LlmRequest` (rules arrive only in `input`, never in `history`; every request carries a `NoToolsMarker`), `LlmResponse`, `HistoryMessage`, and `LlmError` with a `kind` and `retryable`;
  - `DecisionAction` (`forward` to a target id, `take_message` with an optional capped message, `end` with a reason) and `TurnDecision`, with the strict Zod schemas `ActionSchema` and `TurnDecisionSchema` and their caps in `DECISION_CAPS`. A forward carries an id and never a number; any extra field is rejected;
  - the loop types `Clock`, `ConversationState`, `ConversationCounters`, `ConversationOutcome`, `ActionGate` and `TargetRef`.

- The S1 turn loop (see "Turn loop" below): `createConversation` with `ConversationConfig`, `ConversationMemory`, `ScriptedLines` and `Conversation`; the limit counter `createLimitCounter` (an `EngineLimitCounter` with `LimitTotals`), `costUnits` and `normaliseReply`; `buildModelInput` and `systemNotice`; `MEMORY_PART_MAX_CHARS` (2,000) and `DEFAULT_MODEL_TIMEOUT_MS` (8,000).

The `@cardea/conversation/testing` entry exports `guardPipeline`, a test pipeline that runs the `OutputGuard` on every reply and partial before a Transport stand-in sees it, holding partials in a small lookahead window.

## Turn loop

`createConversation(config, { sessionId, contact })` returns a `Conversation` whose `handler` is a `TurnHandler`. It takes text and DTMF turns; a turn with an audio part is rejected with a `TypeError`, and a turn for another session throws. Each turn yields one `reply` event and, when the turn ends the session, one `end` event. The rules:

- **Tool-free.** Every `llm.generate` call carries the `NoToolsMarker` and the `TurnDecisionSchema`, and nothing else the model could call. The model decides only a reply, an optional `DecisionAction` and caller-stated facts.
- **Rules are immutable.** `ModelInput.rules` is the configured `TrustedRules` object on every call, the same object with the same `rulesHash`. Party text, memory and engine notices go only into `context`, each tagged with its origin (`party`, `memory`, `system_notice`); history holds party and assistant lines only.
- **Memory is this contact's, read once, as data.** The `memoryKeys` are read at creation for this contact only; each value becomes one `origin: "memory"` part of at most 2,000 characters. A failed read is left out.
- **Guard before output.** The `OutputGuard` sees the whole reply before any event leaves the engine. `allow` lets it through; `refuse` swaps in the scripted refusal line and drops the action; `end`, `handoff` and `restart` close the conversation with a scripted line (`restart` is treated as a hand-off); a replacement text reply is used as given. A guard that throws, or returns anything else, fails closed: the refusal line, a `take_message` outcome with cause `guard`, and no more turns. Scripted lines come from the operator's `ScriptedLines` and do not pass through the guard.
- **Targets are ids.** A `forward` survives only when its `targetId` is one of `allowedTargets`; otherwise it becomes `take_message` and `counters.forwardsDowngraded` goes up. The optional `ActionGate` runs next and may downgrade, and its result is checked against the same list, so a gate cannot add a target. The model sees the target ids and labels in a system notice, never a number.
- **Model failure.** A malformed answer gets one repair call with a notice asking for the required format. A failed call (any `LlmError`, or any other error, counted as `unavailable`) speaks the apology line; a second failure in a row ends with the hand-off line, a `take_message` outcome and cause `model_failure`. A success resets the run.
- **Abort.** When the per-turn signal or the session signal fires during a turn, the model call is abandoned and the turn emits nothing and records nothing. `end(cause)` aborts the session signal; after the end, the handler yields nothing.
- **Interrupt.** `noteInterrupted(heard)` replaces the last assistant line in history with what the caller actually heard (or removes it when nothing was heard).

Limits are counted in code, outside the model, by the limit counter. Each breach ends the conversation with the scripted limit line, a `take_message` outcome, cause `limit` and the verdict `{ verdict: "end", reason }`:

| Limit | Counted as | Reason |
| --- | --- | --- |
| `maxTurns` | party turns, breached on the turn past the limit | `limit_turns` |
| `maxDurationMs` | time since creation, by the injected `Clock` | `limit_duration` |
| `maxRepeatedReplies` | replies whose normalised text (lower case, runs of non-letters and non-digits to one space, trimmed) was already said in this session | `limit_repeat` |
| `maxOutputCharsPerTurn` | characters of one reply | `limit_output` |
| `maxSilenceMs` | time since the last activity, checked by `tick()` when no turn is running | `limit_silence` |
| `maxTokensPerTurn` | output tokens of one model call; also sent as `maxOutputTokens` | `limit_tokens` |
| `maxCostUnits` | input tokens plus four times output tokens, summed over the session (a proxy until the cost study, D40) | `limit_cost` |
| `maxDtmfPerMinute` | DTMF digits in a sliding 60-second window | `limit_dtmf` |
| `maxToolCalls` | tool calls; the loop makes none, so any call breaches the default of 0 | `limit_tool_calls` |

A value equal to its limit is allowed; the next one breaches. `tick()` is for the channel's timer: it checks duration and silence and asks the monitor, and when it ends the conversation the line to speak is in `outcome().finalLine`. The `ConversationMonitor`, when configured, observes every turn, every DTMF part, every reply and, from `tick()`, silence; a terminal verdict closes the conversation with cause `guard`, and a `refuse` speaks the refusal line.

## Memory

The memory contract (R0.6, R0.8) is `MemoryCapability`: `put`, `get`, `entry` (the value with its visibility and provenance) and `public()`. It is marked unstable until the knowledge-graph epic. The root entry exports the contract types, `MemoryRefusedError` and `mayHoldPrivate`. The rules, which the conformance suite `memoryConformance` in the testing entry holds every adapter to:

- memory belongs to one scope, and a record about a person is keyed on the contact; no method takes or stores a channel session id;
- visibility defaults to `private`, and a stored visibility that is missing or tampered with is read as `private`;
- a private record about a contact needs `contact.assurance` of `carrier_attested` or better, on write and on read, and no stored value can raise assurance;
- provenance defaults to `external` and is returned as stored; whatever it is, a value read for a model is an `origin: "memory"` part, never rules;
- `public()` returns only `PublicEntry` values.

`memory.builtin` (`memoryBuiltin`) keeps JSON records in the `ScopeStorage` its host gives it. A host stores every adapter key as `<adapter-id>/<key>` (`adapterStorageKey`), so an adapter reaches only its own prefix. The testing entry has an in-memory host (`createInMemoryStorage`), a second memory adapter (`memoryTestAdapter`) and `memoryFixture` and `memoryUnderTest` to run the suite.

The marker type `NoToolsMarker` (`src/trust/no-tools.ts`) states the no-tools invariant: a model call that carries untrusted text offers the model no tools.

## Entries

- `@cardea/conversation`: the engine API.
- `@cardea/conversation/public`: optional. The public knowledge shape (`PublicEntry`, `PublicEntrySchema`, `PublicKnowledgeReader`) and the built-in memory adapter that serves it (`memoryBuiltin`, `createBuiltinMemory`). The root entry neither exports nor loads these, so a product that wants only the mechanism does not carry them.
- `@cardea/conversation/testing`: test helpers for engine consumers.

Both point into `dist/` with a `types` condition. Nothing else is exported, and the application may import the engine only through these two entries.

## Contracts

`DecisionAction` is what the model may decide in a turn; it is named so because the foundation's `Action` (forward to a branded `OperatorTargetId`) already holds that name. The model's `forward` names a target id, and the application resolves it against the operator's targets before anything dials. `src/seam/foundation-types.ts` holds the one foundation type not yet on `dev`, `NoToolsMarker`; it is deleted when f5-memory-contract-builtin lands. `test/contracts/seam.test.ts` checks that each foundation type is declared exactly once.

## The boundary

The engine does not touch the host. Its tests (`test/boundary.test.ts`) fail when:

- any import names a module other than a relative path inside `src/`, `zod`, `node:crypto` or `node:events`. Re-exports, type-only imports, `import x = require()`, import types, ambient module declarations and triple-slash references count as imports;
- the source names `process`, `globalThis`, `fetch`, `eval`, `Function`, `require`, `WebSocket`, `XMLHttpRequest` or another alias of the global object (`global`, `self`, `window`, `Deno`, `Bun`), or uses an `import(` expression or `import.meta`;
- any dependency field of `package.json`, or the engine's subtree of the root `package-lock.json`, names a package other than `zod`. `zod` is a peer dependency (Zod 4) and the engine has no `engines` field.

The built-in allowlist is exactly `node:crypto` and `node:events`. Widening it is a reviewed change in the same pull request as the code that needs it.

The engine compiles with the `DOM` library so its types can name the web globals `AbortSignal` and `AbortController`, and with the `node` types so the allowlisted `node:crypto` import (used by `rulesHash`) type-checks. Both add types only; the identifier check above still fails on `fetch`, `WebSocket` and the other banned names.

This check is lint, not a sandbox. It reads source with the TypeScript compiler API and reads manifests; it does not stop code at run time. A dependency or a prototype trick (for example reaching `Function` through a constructor chain) can still reach the host, so review still matters.
