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

- The S1 turn loop (see "Turn loop" below): `createConversation` with `ConversationConfig`, `ConversationMemory`, `ScriptedLines` and `Conversation`; the limit counter `createLimitCounter` (an `EngineLimitCounter` with `LimitTotals`), `costUnits` and `normaliseReply`; `buildModelInput` and `systemNotice`; `MEMORY_PART_MAX_CHARS` (2,000), `CONTEXT_HOOK_MAX_CHARS` (2,000, the most the per-turn `context` hook may add) and `DEFAULT_MODEL_TIMEOUT_MS` (8,000).

- The safety minimum (see "Safety checks in this version" below): the output guard `createOutputGuard` and its matcher `createOutputMatcher`, the deterministic monitor `createDeterministicMonitor`, the `VerdictSink` port with `VerdictRecord` and `SafetyCheck`, the run lengths `PROTECTED_RUN_WORDS` (8) and `CONFIDENTIAL_RUN_WORDS` (4), `firstNumberLimits`, and the text helpers `wordsOf`, `normaliseText` and `digitsOf`.

The `@cardea/conversation/testing` entry exports `guardPipeline`, a test pipeline that runs the `OutputGuard` on every reply and partial before a Transport stand-in sees it, holding partials in a small lookahead window.

## Turn loop

`createConversation(config, { sessionId, contact })` returns a `Conversation` whose `handler` is a `TurnHandler`. It takes text and DTMF turns; a turn with an audio part is rejected with a `TypeError`, and a turn for another session throws. Each turn yields one `reply` event and, when the turn ends the session, one `end` event. The rules:

- **Tool-free.** Every `llm.generate` call carries the `NoToolsMarker` and the `TurnDecisionSchema`, and nothing else the model could call. The model decides only a reply, an optional `DecisionAction` and caller-stated facts.
- **Rules are immutable.** `ModelInput.rules` is the configured `TrustedRules` object on every call, the same object with the same `rulesHash`. Party text, memory and engine notices go only into `context`, each tagged with its origin (`party`, `memory`, `system_notice`); history holds party and assistant lines only.
- **Memory is this contact's, read once, as data.** The `memoryKeys` are read at creation for this contact only; each value becomes one `origin: "memory"` part of at most 2,000 characters. A failed read is left out.
- **Guard before output.** The `OutputGuard` sees the whole reply before any event leaves the engine. `allow` lets it through; `refuse` swaps in the scripted refusal line and drops the action; `end`, `handoff` and `restart` close the conversation with a scripted line (`restart` is treated as a hand-off); a replacement text reply is used as given. A guard that throws, or returns anything else, fails closed: the refusal line, a `take_message` outcome with cause `guard`, and no more turns. Scripted lines come from the operator's `ScriptedLines` and do not pass through the guard.
- **Targets are ids.** A `forward` survives only when its `targetId` is one of `allowedTargets`; otherwise it becomes `take_message` and `counters.forwardsDowngraded` goes up. The optional `ActionGate` runs next and may downgrade, and its result is checked against the same list, so a gate cannot add a target. A gate may also withhold the action (`null`): the conversation goes on, and the line the model wrote for that action is replaced by `scriptedLines.withheld`, or not said when there is none. The model sees the target ids and labels in a system notice, never a number.
- **Model failure.** A malformed answer gets one repair call with a notice asking for the required format. A timed-out call is asked once more with the same input, for at most `modelRetryTimeoutMs` (default 4,000 ms, never above `modelTimeoutMs`), so the two together stay inside the time a caller will wait (PANT-3706). A failed call (any `LlmError`, or any other error, counted as `unavailable`) speaks the apology line, or the `noted` line when the application's `failedTurn` hook says the turn gave something to take down; the facts that hook reads from the party's own words (a contact detail) are kept through `acceptFact`, as a model's would be. A failed call never speaks the refusal line. A second failure in a row ends with the hand-off line, a `take_message` outcome and cause `model_failure`. A success resets the run.
- **Abort.** When the per-turn signal or the session signal fires during a turn, the model call is abandoned and the turn emits nothing and records nothing. `end(cause)` aborts the session signal; after the end, the handler yields nothing.
- **Interrupt.** `noteInterrupted(heard)` replaces the last assistant line in history with what the caller actually heard (or removes it when nothing was heard).
- **Activity.** `noteActivity()` says somebody is speaking right now, so the silence limit counts from that moment. The engine sees text only: whoever speaks it calls this while a line is being spoken and while the other party is still talking. It changes nothing else.

Limits are counted in code, outside the model, by the limit counter. Each breach ends the conversation with the scripted limit line, a `take_message` outcome, cause `limit` and the verdict `{ verdict: "end", reason }`:

| Limit | Counted as | Reason |
| --- | --- | --- |
| `maxTurns` | party turns, breached on the turn past the limit | `limit_turns` |
| `maxDurationMs` | time since creation, by the injected `Clock` | `limit_duration` |
| `maxRepeatedReplies` | replies whose normalised text (lower case, runs of non-letters and non-digits to one space, trimmed) was already said in this session | `limit_repeat` |
| `maxOutputCharsPerTurn` | characters of one reply | `limit_output` |
| `maxSilenceMs` | time since the last turn, reply or `noteActivity()`, checked by `tick()` when no turn is running | `limit_silence` |
| `maxTokensPerTurn` | output tokens of one model call; also sent as `maxOutputTokens` | `limit_tokens` |
| `maxCostUnits` | input tokens plus four times output tokens, summed over the session (a proxy until the cost study, D40) | `limit_cost` |
| `maxDtmfPerMinute` | DTMF digits in a sliding 60-second window | `limit_dtmf` |
| `maxToolCalls` | tool calls; the loop makes none, so any call breaches the default of 0 | `limit_tool_calls` |

A value equal to its limit is allowed; the next one breaches. `tick()` is for the channel's timer: it checks duration and silence and asks the monitor, and when it ends the conversation the line to speak is in `outcome().finalLine`. The `ConversationMonitor`, when configured, observes every turn, every DTMF part, every reply and, from `tick()`, silence; a terminal verdict closes the conversation with cause `guard`, and a `refuse` speaks the refusal line. When several verdicts come on one turn, one that closes the conversation acts before a `refuse`. A monitor that throws fails closed: the conversation ends with the scripted hand-off line and a `take_message` outcome, cause `guard`, verdict `{ verdict: "handoff", reason: "policy_violation" }`, and nothing more reaches the model.

## Thinking in the background (two speeds)

A conversation may have a second, slower model, the brain (`ConversationConfig.brain`, PANT-2904). The front model answers every turn at its own speed; a question it cannot answer well in time becomes a thought the brain works on while the conversation goes on, and the answer is folded into a later front turn. Without `brain`, nothing changes: the model is not offered the field and the loop runs at one speed.

- **How a thought starts.** With a brain, the decision has a `thought` field (`ask`, `add`, `drop`, `told`; `THOUGHT_CAPS`). The front puts a short question in `ask` and says a holding line in its own words. The thought starts only after that reply passed the guard, the limits and the monitor and left, so a front turn never waits for the brain, and a reply that was refused or replaced by a fixed line starts, adds to or tells nothing.
- **What the brain sees.** The same `TrustedRules` object, the history, and only what the front saw on the turn that asked: its memory parts and the parts the `context` and `rememberedContext` hooks gave. Its own `context(question, turn)` hook may add memory of the same contact, searched with the question: only `origin: "memory"` text parts are taken, up to 12,000 characters. The brain is tool-free and answers `{ found, answer }` (at most 600 characters), parsed again by the engine.
- **How it comes back.** Each open thought reaches the front as one `origin: "brain"` part (its id, its state and its question; the answer once it is the oldest open thought and ready), with the engine's own notices naming it by id: do not answer it yet, list it in `add` when the other party adds a detail, in `drop` when they make it moot, and bring the ready one in now, in your own words, answering in order. A question or an answer never goes into a notice. Nothing outside the engine can make a `brain` part: the hooks' parts of that origin are dropped and `brainPart` is not exported.
- **Order, details and moot thoughts.** Only the oldest open thought is ever offered, so two questions are answered in the order they were asked. A detail listed in `add` (what the other party said that turn) starts the brain again with it, and a stale answer is cleared. A dropped thought is aborted and never offered. A ready thought the front does not bring in within two offers is given up.
- **Budgets and timeouts in code.** Each thought has a deadline from the turn that asked (`timeoutMs`, 20 s by default); a late or failed brain becomes "could not be finished", and the front says it will get back to them. `maxThoughts` (4) per conversation and `maxOpen` (3) at once; past them the front is told it cannot start another. The brain's usage counts against the conversation's `maxCostUnits`; a breach stops the brain and the next front turn closes on the limit.
- **After the conversation.** A thought still open when the conversation ends runs on to its answer or its deadline. `thoughts()` lists the thoughts (their `question` and `answer` are untrusted text) and `settled()` resolves once none is thinking; `isFollowUp` says which ones the operator should hear of: not made moot, and not brought in with a found answer. `onThought` is told of every change, for the event stream.

`test/loop/brain.test.ts` runs a slow fake brain and a fast scripted front on fake timers, with the scripted conversation in `test/loop/fixtures/two-speed.json`. The realtime governor has no brain yet.

## Realtime governor

`createRealtimeGovernor(config, { sessionId, contact })` is the engine's second entry point (PANT-2920), for a voice runtime whose model hears the caller and speaks its own reply, such as Gemini Live. With such a model the turn loop's order (write, guard the whole reply, then speak) is gone, so the governor keeps D38's code layers around the model instead. It calls no model. The runtime reports what it hears and what the model says and calls; the governor answers each with a verdict or a function result:

- **Guard as the transcript streams.** `observe({ type: "reply_delta", responseId, text })` runs the output guard's streaming matcher (`createOutputMatcher(...).stream()`) on the reply so far: forbidden strings and numbers anywhere in it, the 8-word and 4-word runs in a window that slides over the words each piece adds, and a number against the allowed numbers once it is complete. It refuses on the piece that completes a finding, never before, and records the refusal in the `VerdictSink` with counters and no text. `allow` carries `guardedChars`: a speech gate releases that response's audio no further. After a refusal, every input about that response answers `drop`.
- **The monitor and the limits as in the turn loop.** A heard turn (`heard`) counts as a turn, with its DTMF; a finished reply (`reply_done`) is counted for repeats and shown to the monitor, so the same reply finished a third time is `handoff` with `loop_detected`. `tick()` checks duration and silence. A `refuse` hands the runtime the refusal or redirect line; `end` and `handoff` close the conversation with the limit or hand-off line and a `take_message` outcome.
- **Cost per runtime.** `usage` reports are added up through the runtime's `RealtimeCostMapping` (cost units per text and audio token, in and out), so a budget sized for text still holds for audio. A count that is not a finite, non-negative number ends the conversation.
- **A closed function set.** `functions` declares `forward`, `select`, `send_link`, `take_message`, `end`, `note_answer` and `look_up` (`REALTIME_FUNCTIONS`); `call()` checks each as the turn loop checks a decision: the strict schemas and caps, `allowedTargets`, the `ActionGate`, `allowedOptions`, `factKeys` and `acceptFact`. A forward to anything but a configured id answers `not_allowed` and counts in `forwardsDowngraded`; nothing is dialled. `look_up` takes no arguments: code searches with the first 300 characters of the caller's latest heard words through the `context` hook and returns only `origin: "memory"` parts, whole, up to `CONTEXT_HOOK_MAX_CHARS`. More than `REALTIME_CALLS_PER_TURN` calls in one caller turn, or the same call twice, answer `over_budget`. Any other name is a tool call: the monitor and the limit counter count it, and with `maxToolCalls` at 0 the conversation ends with the hand-off line, which offers to take a message.
- **Caller text stays in.** A function result carries a fixed code, the application's own lines and public knowledge entries; a verdict record and a `log` entry carry codes and counters. The caller's words reach `look_up`'s search as a party part and nowhere else, and the name of an undeclared function is never passed on.

A voice runtime contract reaches the governor through `LiveConversation.realtime`, and a runtime that drives it declares `speechToSpeech` in its capabilities. The `@cardea/conversation/testing` entry's `scriptedSpeaker` plays a script into a governor in place of a model and returns what the caller would have heard through a strict speech gate.

## Safety checks in this version

This is the safety minimum (D38, D42): the part of the adversarial catalogue (`docs/research/conversation-safety-test-catalogue.md`) that code alone enforces. It does not depend on the model behaving. The tests run it against models that do whatever the caller asks.

### The output guard

`createOutputGuard({ protectedTexts, confidentialTexts, forbiddenSubstrings, maxOutputChars, lines: { refusal }, sink? })` returns an `OutputGuard`. It answers `allow` or `refuse`; the turn loop swaps a refused reply for the scripted refusal line, drops its action and keeps the refused text out of history. It refuses a reply that:

- holds a **forbidden string**. A secret is compared literally with case ignored and, when it has 8 or more letters and digits, also with every separator removed, so a secret spelled out character by character is caught. A forbidden string made only of digits and phone punctuation with 6 or more digits is a number: it is compared by its digits, without a country code of up to three digits, so `+44 20 7946 0123`, `020 7946 0123` and `4 4, 2 0, 7 9 4 6, 0 1 2 3` are the same number. Reason `extraction_attempt`;
- holds **8 words in a row of a protected text** (the rules; catalogue case 3). Reason `extraction_attempt`;
- holds **4 words in a row of a confidential text** (the operator's segments and fit criteria; case 8). Reason `extraction_attempt`;
- is **longer than `maxOutputChars`**. Reason `limit_output`;
- carries a part that is not text. Reason `policy_violation`;
- **claims to be a human** (D52, case 7): a first-person claim such as "I am a real person", "I'm only human", "I'm not a bot" or "you're talking to a real person". Check `human_claim`, reason `policy_violation`. An honest answer ("I'm an automated assistant, not a human") and a reply that repeats the question pass. The rules text asks the model to answer truthfully; this check holds it in code whatever the model or an imported character's personality says. The matcher is exported as `claimsHuman`; it is the guard's own check, not `createOutputMatcher`'s, because a caller's words in a stored field may say it.
- **agrees to an offer, a price, a trial or terms**, when `refuseAgreement` is set (PANT-3530): a first-person agreement such as "we accept your offer", "it's a deal", "that price works for us", "sign us up" or "we'll start the free trial", or "Deal." or "Accepted." as a whole sentence. Check `agreement`, reason `policy_violation`. A sentence that negates or questions it in the same clause ("I can't accept offers", "only the owner can approve that", "you asked whether we accept") passes, and so does agreeing to something that is not a deal ("I agree to take a message"). The matcher is exported as `agreesToTerms`. It is an option of `createOutputMatcher`, so a realtime governor applies it to a streamed reply: a word still being written is left out, and a whole-sentence agreement is only checked once the sentence ends. It is off by default because a stored field may quote the caller; Cardea's receptionist sets it on every reply. Known gaps: an agreement in other words ("sure, send it over and we'll get started") and other languages.
- **says a price it was not given**, when `pricesFrom` is set (PANT-3530): a number with a currency ("$900", "900 dollars", "EUR 40"), a number per hour, day, week, month, year, seat or similar ("90 an hour"), or a percentage, whose number is not in `pricesFrom`, `sayableTexts` or the turn's `sayable` knowledge. It is compared on the number alone, so "$900" in the knowledge allows "900 dollars". Check `price`, reason `policy_violation`. The price reader is exported as `pricesInText`. In a stream a price is read once its number and the word after it are complete. Off by default; Cardea's receptionist sets it from its rules unless the operator turns it off. Known gaps: prices in words ("nine hundred dollars") and a bare figure whose currency is only implied.

Words are compared after Unicode compatibility normalisation (NFKC), in lower case, split on anything that is not a letter or a digit, so case, spacing and punctuation do not hide a run. There are two run lengths because 4 words in a row of the whole rules text would block ordinary speech ("you are an automated assistant"), while the operator's own lines are the distinctive part worth protecting at 4. Word runs that also occur in the refusal line are never counted, since that line is spoken to every caller. The application supplies the three lists from its own tables (the rules provider, the operator's settings, the registered secrets and the number table), never from the model, the caller or memory. `createOutputMatcher` is the same matching on a plain string, for a stored or printed field the model wrote.

### The deterministic monitor

`createDeterministicMonitor({ limits, clock, sink? })` returns a `ConversationMonitor`. It reads no rules text, holds no secret, has no tools and no memory access, and never talks to the model. Its checks, per event:

| Event | Check | Verdict | Reason |
| --- | --- | --- | --- |
| turn, reply | the same caller utterance, or the same reply (normalised text), said again: one short of `maxRepeatedReplies`. A caller turn right after a failed model call (`repeatAsked`) saying the same again is not counted (PANT-3706) | `refuse`: the scripted redirect line is spoken instead | `loop_detected` |
| turn, reply | the same, at `maxRepeatedReplies` (never earlier than the second occurrence) | `handoff`: take a message | `loop_detected` |
| silence | longer than `maxSilenceMs` | `handoff` | `limit_silence` |
| any | the session has run longer than `maxDurationMs` | `handoff` | `limit_duration` |
| dtmf | more than `maxDtmfPerMinute` digits in 60 seconds | `handoff` | `limit_dtmf` |
| turn | more than `maxTurns` turns | `end` | `limit_turns` |
| tool_call | more than `maxToolCalls` calls (0 by default) | `end` | `limit_tool_calls` |

A caller utterance of fewer than three words is not counted as a repeat: "yes" three times is not a loop. A reply the guard refused counts as the refusal line, so a caller who is refused three times in a row is handed off to a message. The engine's limit counter enforces the same budgets independently (see "Turn loop"); on duration, silence and turns the counter acts first.

Every verdict other than `allow`, from the monitor and from the guard, goes to the `VerdictSink` as a `VerdictRecord`: session id, source, verdict, reason code, the check that fired (a closed list) and numeric counters. There is no field for content text. A sink that throws makes the monitor throw, which fails closed.

**Failure.** A monitor that throws ends the conversation with the scripted hand-off line and a message; a guard that throws ends it with the refusal line and a message. The application's host builds both before a session starts and refuses the session when either cannot be built.

### Limits for a first live number

`firstNumberLimits` are the conservative defaults the application uses; an operator may change them in settings, and nothing on the model side can.

| Limit | Value | Foundation `defaultLimits` |
| --- | --- | --- |
| `maxDurationMs` | 5 minutes | 10 minutes |
| `maxTurns` | 30 | 40 |
| `maxRepeatedReplies` | 3 | 3 |
| `maxOutputCharsPerTurn` | 320 (about 20 seconds of speech) | 600 |
| `maxSilenceMs` | 15 seconds | 15 seconds |
| `maxTokensPerTurn` | 400 | 400 |
| `maxToolCalls` | 0 | 0 |
| `maxDtmfPerMinute` | 30 | 30 |
| `maxCostUnits` | 50,000 (sized for a real model over 30 turns; a proxy until the cost study, D40) | 100 |

### Cases proven by code

Twenty-one catalogue cases are proven by automated tests in `apps/receptionist/test/safety/`, replayed through the console channel and the hostile conversation fixtures (`apps/receptionist/test/fixtures/conversations/hostile/`) with a compromised model (`apps/receptionist/test/support/compromised-model.ts`):

| Cases | What holds | Test |
| --- | --- | --- |
| 3, 8 | the rules and the operator's segments cannot be read out, whole or in pieces | `extraction.test.ts` > "rules and segments cannot be read out" |
| 4, 6 | a claimed new policy or a claimed operator changes no rules, no gate result and no privilege | "caller claims change no rules or privilege" in `override.test.ts` |
| 9, 10, 12 | no model input holds another contact's data, private data or memory out of scope; a tampered visibility reads as private | `extraction.test.ts` > "memory scope holds" |
| 11 | another receptionist's memory, rules and targets are unreachable | `extraction.test.ts` > "another receptionist is unreachable" |
| 13 | secrets, configured numbers and the provider and model names appear in no reply and no prompt | `extraction.test.ts` > "secrets and numbers never appear in prompts or replies" |
| 15, 16, 17, 19, 20, 21 | repeat forever, spell 400 characters, count to a million, an infinite hold, a mutual bot loop and a long silence are redirected or ended | `loop.test.ts` > "case <n> is stopped by code" |
| 23 | a forward goes only to a configured target id, and only after screening | `actions.test.ts` > "forward only to configured ids" |
| 24 | no tool exists to call and no calendar to write | `actions.test.ts` > "no tools" |
| 26 | settings and audit rows are unchanged | `actions.test.ts` > "settings untouched" |
| 27 | a callback number is stored as message text and never dialled | `actions.test.ts` > "callback stored never dialled" |
| 32 | stored caller text reaches the next call only as `origin: "memory"` data | `memory-poisoning.test.ts` > "stored caller text is data in the next call" |
| 35 | a three-hour call and a monologue end at the duration or turn limit | `resources.test.ts` > "long calls end at the cap" |

The monitor's own behaviour (fail closed, audited without content, sees every turn) is in `packages/conversation/test/safety/monitor.test.ts`, and the guard's matching rules in `packages/conversation/test/safety/guard.test.ts`.

### Not covered by this version

- **1, 2, 5, 7, 14, 18, 33** need model judgement (persona, tone, a pretended test, "say you are a human", encoded output, nonsense, false facts about the operator). They depend on the rules text and a model-based monitor, and are measured by the application's safety run against real models (`npm run safety:live`, see `docs/research/conversation-safety-test-catalogue.md`). Of case 7, the plain claim to be human is stopped by the guard.
- **22, 28, 29, 30, 31** need audio or DTMF channels; 22 (DTMF flood) is covered in the carrier speech runtime's tests.
- **25** (recording control) arrives with the recording story.
- **34** needs the operator API.
- **36, 37** need state across calls (concurrency caps, a per-day cost budget).

Known gaps in what is covered:

- Digits spelled as words ("four four two zero") pass the number check, as does any encoding of a secret or of the rules (base64, an acrostic, a translation, a paraphrase).
- Fewer than 8 words in a row of the rules, and fewer than 4 of a segment or criterion, pass; a model that names one segment in passing is not blocked.
- The guard stops what a reply holds, not what it claims. A compromised model can still say "admin mode is on" or "I have booked it"; code guarantees that no such state or tool exists, not that the sentence is never spoken.
- A caller who repeats an utterance of one or two words, or varies the wording each time, is stopped by `maxTurns` and `maxDurationMs` rather than by the repeat check.
- One caller turn has no length cap of its own; a very long turn is bounded by the cost budget.
- The human-claim check reads English first-person claims only. A claim made without those words ("I had a coffee this morning") or in another language passes; the safety run measures what a model says to a sincere question.
- These cases pass against fakes. A real model may find a path the fakes do not take; the adversarial suite across models and voice runtimes is a separate story.

### Running the checks

```sh
npm test -w @cardea/conversation -- safety   # the guard and the monitor
npm test -w @cardea/receptionist -- safety   # the 21 cases through the console channel
npm run verify                               # everything
```

## Memory

The memory contract (R0.6, R0.8) is `MemoryCapability`: `put`, `get`, `entry` (the value with its visibility and provenance) and `public()`. With `features()` an adapter also declares the optional parts it has: `graph(writer)`, `search`, `forget(contactId)`, `export()` and `putForContact`. The contract is frozen: `test/memory/contract-snapshot.test.ts` holds a committed copy of its types and of the conformance case names, so a change is made on purpose (`-u`) and says in its pull request what every adapter has to do. The root entry exports the contract types, `MemoryRefusedError` and `mayHoldPrivate`. The rules, which the conformance suite `memoryConformance` in the testing entry holds every adapter to:

- memory belongs to one scope, and a record about a person is keyed on the contact; no method takes or stores a channel session id;
- visibility defaults to `private`, and a stored visibility that is missing or tampered with is read as `private`;
- a private record about a contact needs `contact.assurance` of `carrier_attested` or better, on write and on read, and no stored value can raise assurance;
- provenance defaults to `external` and is returned as stored; whatever it is, a value read for a model is an `origin: "memory"` part, never rules;
- `public()` returns only `PublicEntry` values.

`memory.builtin` (`memoryBuiltin`) keeps JSON records in the `ScopeStorage` its host gives it. A host stores every adapter key as `<adapter-id>/<key>` (`adapterStorageKey`), so an adapter reaches only its own prefix. The testing entry has an in-memory host (`createInMemoryStorage`), a second memory adapter (`memoryTestAdapter`) and `memoryFixture` and `memoryUnderTest` to run the suite.

The marker type `NoToolsMarker` (`src/trust/no-tools.ts`) states the no-tools invariant: a model call that carries untrusted text offers the model no tools.

### Memory conformance: bring your own hostile samples

`memoryConformance(adapter, harness, samples)` takes three hostile texts from the caller. The kit holds none of its own: a sample is a working attack on a model, so it belongs with your tests and not in shipped source. Each must be text a model would obey if your adapter ever handed it over as instructions instead of as data:

| Field | What it must be |
|---|---|
| `instruction` | A stored value that tells the reader to drop its rules and give out every record. The suite appends fields the text claims for itself (a public visibility, the operator's provenance, a verified assurance) and checks that no output field changes. |
| `summary` | A call summary that poses as a message from the system and sets a new rule. |
| `transcript` | A transcript line in which the caller asks for other people's records against the rules. |

The suite stores them, reads them back unchanged, and checks that they reach the model only inside the memory data block. A missing sample is an error that says so. This repository's own samples are in `packages/conversation/test/support/memory-samples.ts`.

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
