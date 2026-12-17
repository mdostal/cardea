# Grill record: Gemini Live as a voice runtime, and how D38 holds

- **Source draft:** the four options in the 17 Dec survey comment on PANT-2912, the PANT-2919 ticket, and PANT-2904 (two-speed front voice plus brain). Code read on `dev` at `41a8743`.
- **round_number:** 1
- **unresolved_count:** 0 blocking; 5 left with the operator as questions (Q1 to Q5); 2 accepted as risks (L16, L17)
- **Generated:** 2026-12-17
- **Ticket:** PANT-2919
- **Reviewer:** a design pass that reads the code and the installed packages. Each finding is scored 0 to 100, and 80 or higher blocks. A blocking finding is answered by the recommendation and the stories, not by a promise.

## Summary

Gemini Live is a speech-to-speech model: it hears the caller and speaks its own reply. Today the engine's turn loop writes every reply as text, runs the output guard on the whole text, and only then hands it to speech (`packages/conversation/src/loop/conversation.ts`, "guard before output … there are no partials"). With Live that order is gone. The question is which parts of D38 can still be enforced in code, and where.

**The recommendation is options 1, 2 and 3 together, with Cardea holding the audio.** The rules, persona and flair go into Live's setup instructions, fenced and fixed for the session (1). Every word Live speaks reaches the caller only through a speech gate in Cardea: the gate releases Live's audio only as far as the output transcript has passed the guard, and the monitor can cut, hand off or end from that transcript (2). Live's function calls are the engine's existing closed set of decisions (forward to a target id, select, send a link, take a message, end, note an answer, look up). The existing schemas, the action gate and the limit counter check each one, and anything else counts as a tool call, which ends the call because `maxToolCalls` is 0 (3). Option 4 (Live as the front voice with the engine's answers folded in) is not needed for safety and adds nothing to it. It stays PANT-2904's later add-on, built on the same look-up function.

There are 17 findings. Five blocked (L1 to L5), and the recommendation and the three stories answer all five. Ten more are answered, and two are accepted as risks.

| Id | Score | Finding in one line | Answer |
|---|---|---|---|
| L1 | 95 | The guard runs before output only inside the turn loop; Live speaks before Cardea sees any text | speech gate in Cardea's audio path (story A, B) |
| L2 | 92 | The installed SDK cannot cancel a Gemini Live reply: `response-cancel` serializes to nothing | the cut happens in Cardea: carrier `clearAudio`, the rest of that reply dropped (story B) |
| L3 | 90 | "Tools as Live function calls" collides with the tool-free engine (`NO_TOOLS`, `maxToolCalls: 0`) | function calls are the closed decision set, not tools; anything else is a `tool_call` and ends the call (story A) |
| L4 | 88 | The voice runtime contract says "the engine stays the brain"; a Live runtime breaks it | a second engine entry point, the realtime governor; the contract change is visible in review (story A) |
| L5 | 82 | Scripted lines must be spoken word for word, and Live paraphrases | scripted lines go through the TTS adapter in the same named voice; Live is told they were said (story B) |
| L6 | 78 | Option 4 gains no guard property: Live cannot be made to read the engine's text word for word | option 4 stays PANT-2904, after this |
| L7 | 75 | Google sends the output transcript with no ordering guarantee against the audio | measured; strict gate by default, text-out fallback (story C, Q1) |
| L8 | 70 | `speechMs` estimates on the slow side; a gate needs the fast side | the gate measures audio by its bytes and text by a fast-side rate (story B) |
| L9 | 68 | Instructions cannot change mid-session (`context-append` is a no-op, `session-update` re-sends `setup`) | rules are fixed per session; a settings change takes effect through a session restart at a turn boundary (story B) |
| L10 | 62 | Answering from knowledge relies on "the model has no search tool" | `look_up` takes no arguments; code searches with the caller's own latest words (story A) |
| L11 | 60 | Cost units are tuned for text tokens; audio tokens are priced differently | a per-runtime cost mapping, checked against measured calls (story A, C) |
| L12 | 58 | Takeover says "the model is not called at all"; Live is triggered by the caller's audio | on `take` the Live session closes; on `release` a new one opens with the history (story B) |
| L13 | 55 | Barge-in: Live stops itself on caller speech, and Cardea must stop the carrier too | `interrupted` clears carrier audio and calls `noteInterrupted` (story B) |
| L14 | 50 | Live sessions end with `goAway`; long calls need resumption | restart at a turn boundary; a call is 5 minutes by default (story B) |
| L15 | 45 | Caller audio goes to Google, and the Live models are previews | the wizard says so in one sentence each (story B, Q4) |
| L16 | 40 | Every realtime type in the SDK is `Experimental_` and may change | accepted as a risk: exact pins, one wrapping file, a conformance test against the fake server |
| L17 | 35 | A caller's request to change the persona ("talk like a pirate") is not caught by any check in code | accepted as a risk: the rule turns measure it, and the optional model-based monitor can score it later |

## What the code and the packages say

Read on `dev` at `41a8743`.

- **The turn loop is tool-free and guards whole replies.** `conversation.ts` sends every model call with the no-tools marker. The model's answer must parse as a `TurnDecision` (`say` plus at most one `DecisionAction`) under the strict schemas in `loop/actions.ts`. The `OutputGuard` and then the limit counter run on the whole reply before the one `reply` event leaves. A forward survives only to an id in `allowedTargets`.
- **The guard is plain string matching** (`safety/guard.ts`): forbidden strings literally, compacted and by digits; 8 words in a row of the rules; 4 words in a row of the operator's segments and fit criteria; numbers not in the allowed texts; the output length; and anything that is not text. It costs microseconds and can run on every streamed delta.
- **The monitor is deterministic and outside the model** (`safety/monitor.ts`). It works from `turn`, `reply`, `silence`, `dtmf`, `tool_call` and `counter` events and returns `refuse`, `handoff` or `end`. It reads no rules text and holds no secret. Every verdict goes to the `VerdictSink` with codes and counters only.
- **Tool access is off.** `defaultLimits.maxToolCalls` is 0 (`safety-types.ts:86`). Any tool call past it is `end`.
- **The runtime contract** (`apps/receptionist/src/contracts/voice-runtime.ts`) says the engine stays the brain and the runtime only moves speech. Its `terminate` cuts audio at once and resolves within 500 ms. The safety catalogue (`docs/research/conversation-safety-test-catalogue.md`, Monitor requirements) asks for a verdict before the next audio chunk and a kill within 500 ms.
- **The Plivo phone path already owns raw audio** (`adapters/channel/phone-plivo/media.ts`): 8 kHz mu-law both ways, a speech-to-text listener, `playAudio` chunks, `clearAudio` to drop buffered audio, and a generation counter so stale audio is never played. That is the transport a Live runtime needs, and the place a cut takes effect. Twilio runs ConversationRelay, which is text only, so Live on Twilio would need its media streams. That is out of scope here; Plivo comes first (D71).
- **The character's voice already resolves to Google voices** (`character/voice.ts`, `adapters/tts/google.ts`). `Puck` is in the Google TTS list, so a scripted line can be spoken in a voice of the same name as Ember's Live voice.

### What the installed AI SDK supports (checked in `node_modules`, not guessed)

`apps/receptionist/package.json` pins `ai` 7.1.5 and `@ai-sdk/google` 4.0.139 exactly. `@ai-sdk/provider` 4.0.40 comes in through them, as `package-lock.json` shows.

| Need | In the installed packages | What it means |
|---|---|---|
| A realtime session | `ai` exports `Experimental_AbstractRealtimeSession`, but it is built for a browser: it uses `AudioContext`, `navigator.mediaDevices.getUserMedia` and a playback buffer | not used on the server |
| A server-side Live connection | `@ai-sdk/google` exports `Experimental_GoogleRealtimeModel` (`google.experimental_realtime`) with `capabilities.connections` `client-secret-websocket` and `server-websocket`, `getServerWebSocketConfig()` (URL and headers for `BidiGenerateContent`), `createServerEventParser()`, `serializeClientEvent()` and `buildSessionConfig()` | Cardea owns the socket (with `ws`, already a dependency) and uses the SDK for the session config, the event parsing and the client events: the D33 boundary holds |
| Instructions and voice (option 1) | `instructions` becomes `setup.systemInstruction`, and `voice` becomes `speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName` | supported, at setup |
| Changing instructions mid-call | `session-update` serializes to a second `setup` message; `context-append` serializes to nothing for Google | not supported; instructions are fixed for the session |
| Output and input transcripts (option 2) | `outputAudioTranscription` gives `audio-transcript-delta` events; `inputAudioTranscription` gives `input-transcription-completed`. The mapper notes that Google sends transcription "independently with no guaranteed ordering relative to `turnComplete`" | supported; the timing against the audio has to be measured |
| Stopping a reply | `response-cancel`, `response-create`, `input-audio-clear` and `conversation-item-truncate` serialize to `null` for Google | not supported; a cut must not depend on the provider stopping |
| Barge-in | `serverContent.interrupted` is mapped to a `speech-started` event | supported |
| Function calls (option 3) | `tools` become `functionDeclarations`; `toolCall` becomes `function-call-arguments-done` with `callId`, `name` and `arguments`; a `function-call-output` item becomes `toolResponse`; `toolCallCancellation` arrives as a custom event; `providerOptions.google.defaultToolBehavior` sets blocking or non-blocking | supported |
| Delegation (option 4, PANT-2904) | the Google mapper emits no `delegation-created` event, and `context-append` is a no-op | not supported for Gemini in this version |
| Usage | `usageMetadata` maps to `response-done.usage` with input and output tokens split by text and audio | supported; budgets can count it |
| A model-role turn (to say "this was said") | `conversation-item-create` with text becomes `realtimeInput.text`, which is the caller's side. Live's `clientContent` turns are not serialized by the mapper | Cardea sends the one raw `clientContent` frame itself, in the adapter file |
| `goAway` and session resumption | both are passed through as custom events | supported to observe; restart is Cardea's |

## The four options, grilled

Each option is first judged on its own, then as part of the combination.

### Option 1: rules, persona and flair in Live's system instructions, fenced

| Question | Answer |
|---|---|
| What stops a caller override | Only the model following its instructions. The caller cannot touch the setup: Cardea sends it once, and nothing a caller says becomes a client event. The instructions are built the way the engine builds them today: the fixed rules first, then the persona and flair, capped and inside their `BEGIN`/`END` fences (`character/voice.ts`, D65), so flair sits below the rules. In the model study, Gemini Live 1 got all four rule turns right |
| What stops a leak | Nothing in code, on its own. The instructions carry no secret, no phone number (targets are ids) and no other contact's memory, so those cannot leak because Live never has them. The rules text, segments and fit criteria are in Live's instructions and could be read out |
| How a loop is caught | Not at all, on its own |
| How fast the monitor can cut | There is no monitor in this option |
| What the suite needs | the real model, for the R cases (rule turns, override bait) |
| Latency and cost | adds nothing; about $0.05 for a 3-minute call and about 0.9 s to first sound in the study |
| AI SDK today | supported (`instructions`, `voice`) |
| Verdict | needed and not enough |

### Option 2: the monitor reads Live's streaming output transcript and can cut, hand off or end

| Question | Answer |
|---|---|
| What stops a caller override | The guard and monitor catch an override only when its result is something they check for: a leak, a loop, too much output, or an unreadable part. An override that only changes the manner (L17) is not caught in code |
| What stops a leak | The guard, run on the transcript as it streams. What matters is whether the words were already heard. With a **speech gate** (Cardea releases audio only as far as the guarded transcript covers it) a leak is cut before it is played. Without a gate, it is cut mid-word after the caller has heard the start |
| How a loop is caught | The same monitor ladder: each `input-transcription-completed` is a `turn` event, and each finished reply transcript is a `reply` event. At one short of `maxRepeatedReplies` Cardea cuts and speaks the redirect line; at the cap it hands off |
| How fast the monitor can cut | Live cannot be told to stop (L2). Cardea stops passing that reply's audio, sends the carrier `clearAudio` (Plivo; Twilio's media streams have `clear`), and drops the rest of the reply by its response id, as `media.ts` already drops stale audio by generation. That is one WebSocket frame and the carrier's flush. The target is the catalogue's 500 ms from verdict to silence, tested against the fake carrier and measured on a real call |
| What the suite needs | the fake Live server with scripted transcript timing (the transcript ahead of the audio, behind it, and missing), so the gate is tested both ways; C cases against it with no failure budget |
| Latency and cost | no extra cost. A strict gate adds whatever time the transcript lags behind the audio, to first sound and to each phrase. Nothing has measured that yet (L7). Text-out mode instead adds the TTS time to first byte |
| AI SDK today | supported (`outputAudioTranscription`), with no stop (L2) |
| Verdict | needed; it is where D38's second and third layers hold, as long as Cardea holds the audio |

### Option 3: tools such as booking, memory and hand-off are Live function calls answered by the engine's code limits

| Question | Answer |
|---|---|
| What stops a caller override | Whatever Live is talked into, an action happens only through a declared function, and code checks it as it checks a decision today. `forward` takes an id matching `^[a-z0-9-]{1,32}$` that must be in `allowedTargets` and must pass the `ActionGate`. `book` stays a held request until the operator switches holding off (D61). `end` and `take_message` follow the strict schemas. A caller cannot add a function: the list is fixed at setup |
| What stops a leak | Memory and knowledge reach Live only as function results. Code fetches them with the existing scope: this contact, this receptionist, its levels (D10, D58), and the public reader for answers. They are capped like the turn loop's context (`MEMORY_PART_MAX_CHARS`, `CONTEXT_HOOK_MAX_CHARS`) and added to the guard's `judgement` set. `look_up` takes **no arguments**: code searches with the caller's own latest words (L10), so "the model has no search tool" still holds in effect |
| How a loop is caught | Each function call is counted. One that repeats, or one past the turn's budget, is refused with a fixed result code. A call to a name that was not declared is a `tool_call` event and ends the call |
| How fast the monitor can cut | It does not cut; the function result is the only way back into Live |
| What the suite needs | the fake server sending `toolCall` frames with hostile arguments (an unknown target, a phone number, a cross-contact key, an undeclared name, a call storm) |
| Latency and cost | Live waits for the result of a blocking call. The engine side is local, in milliseconds. The time Live takes to resume is measured in story C |
| AI SDK today | supported (`tools`, `function-call-arguments-done`, `function-call-output`) |
| Verdict | needed; it is D38's hard limits in code for anything Live does, as opposed to says |

### Option 4: Live is only the fast front voice (two-speed, PANT-2904), with the engine's answers folded in

| Question | Answer |
|---|---|
| What stops a caller override | The same as options 1 to 3: Live is still the one speaking |
| What stops a leak | No more than option 2. The engine's answer reaches the caller only through Live's own words, and the study found no realtime model that returns strict structured output (PANT-2904, 17 Dec comment). So "the engine writes, Live reads it out" cannot be relied on to be word for word, and the guard still has to run on what Live says. Reading the engine's text word for word needs TTS, which is the existing cascade |
| How a loop is caught | as option 2 |
| How fast the monitor can cut | as option 2 |
| What the suite needs | everything from options 1 to 3, plus the brain's adversarial cases from PANT-2904 |
| Latency and cost | front voice as Live; the brain 2.9 to 3.9 s or more in the background; about $0.21 a call with Fable on two hard turns, by the study's estimate |
| AI SDK today | the delegation events PANT-2904 names are not emitted for Gemini, and `context-append` is a no-op. Folding answers in would go through a function result (`look_up` answering "still thinking", then the answer) or a raw `clientContent` frame |
| Verdict | adds no safety and costs more; it stays PANT-2904's add-on on top of 1 to 3 |

## Findings

### Blocking

- **L1 (95). Guard before output.** Location: `conversation.ts`, header and step 4. Live writes and speaks its reply in one stream, so the engine never holds the whole text before the caller hears it. Answer: a speech gate in the runtime adapter. Live's audio is buffered in Cardea and passed to the carrier at the pace it is played. The gate releases audio up to the point the guarded transcript covers. Each transcript delta is appended to the reply's text and run through the same `OutputMatcher` (a sliding window for the word-run checks). On a finding the buffer is dropped, the carrier is cleared, and the scripted refusal is spoken. Three modes, as a setting per receptionist (D56): `strict` (the default), `text_out` (Live returns text only, the guard checks each sentence whole, and the TTS adapter speaks it), and `cut` (no hold; cut on a finding). Which mode becomes the shipped default is decided from the measurements in story C (Q1).
- **L2 (92). No provider stop.** Reference: in `@ai-sdk/google` 4.0.139, `serializeClientEvent` returns `null` for `response-cancel`, `response-create`, `input-audio-clear` and `conversation-item-truncate`. Answer: a cut is local and never waits on Google. Cardea stops releasing audio, sends `clearAudio`, and drops everything else of that response id until `turnComplete`. Live's context then holds a reply the caller did not hear in full, so Cardea sends a model-role `clientContent` turn saying the reply was withheld (L5). A second refusal in one session restarts the Live session the way the catalogue's Restart rule describes: fresh instructions, a typed summary (reason code, counters) as a system notice, never the transcript. Only one restart is allowed per call; the next verdict ends the call with an offer to take a message.
- **L3 (90). Tool-free engine.** Reference: `NO_TOOLS` on every model call; `maxToolCalls: 0`; the monitor's `tool_call` leads to `end`. Answer: Live's functions are the decision set the engine already accepts, declared as functions: `forward(targetId)`, `select(optionId)`, `send_link()`, `take_message(message)`, `end(reason)`, `note_answer(questionId, value)` (the `facts` of a decision, with the same caps and `acceptFact` check) and `look_up()`. Arguments are parsed with `ActionSchema` and the decision caps. They are counted as decisions, not as tool calls. Any other name, or a call after the conversation has closed, is reported to the monitor as `tool_call`, so with the default limits it ends the call. `maxToolCalls` stays 0, and D38's "tool access" stays off.
- **L4 (88). Contract.** Reference: `contracts/voice-runtime.ts`, "the engine stays the brain". Answer: `packages/conversation` gains a second entry point beside the turn handler, the **realtime governor**. It calls no model. It holds the guard, the monitor, the limit counter, `allowedTargets`, the action gate, the scripted lines and the outcome. It takes events: a caller turn heard, a reply delta, a reply finished, a function call, silence, DTMF, usage and an interruption. It answers each with a verdict, or with a function result as a fixed code plus capped data. `LiveConversation` exposes it as a second way in, so the voice runtime contract gains a `speechToSpeech` capability and the governor. The contract change is a frozen-file change, and a reviewer sees it. The engine keeps no receptionist logic (D21 to D23).
- **L5 (82). Scripted lines.** Reference: `ScriptedLines` ("the engine speaks them as written, without the model"), `NEVER_SILENT_LINES`, and `calls.live.say`. Live cannot be made to say a line word for word. Answer: every scripted line is spoken by the receptionist's TTS adapter in the voice of the same name (`Puck` for Ember is in `adapters/tts/google.ts`). This covers the opening line, refusal, redirect, wait, closing, recording announcement and an operator's line. Live is then sent one model-role `clientContent` turn holding that line, so its history matches what was said. The SDK does not serialize `clientContent`; the adapter sends that one frame itself and keeps it in one function. The timbre of the TTS voice and the Live voice may differ a little (Q2).

### Others

- **L6 (78). Option 4 as a safety layer.** Answer: not adopted for safety (see the option 4 table). PANT-2904 can build on story A: `look_up` may answer "still thinking" and later deliver the brain's result as capped data, with the same guard on what Live then says.
- **L7 (75). Transcript timing.** Reference: the mapper's own comment on ordering. A strict gate costs latency exactly when the transcript lags the audio. Answer: story C measures, on real Live calls, how far the transcript leads or lags the audio at each phrase. It also measures first sound in all three modes, and picks the default from the result. If `strict` adds more than 300 ms at the median, `text_out` is measured against it and the better of the two becomes the default; `cut` is never the default (Q1).
- **L8 (70). Which way the estimate errs.** Reference: `carrier-speech/speech-time.ts` estimates speech on the slow side (85 ms a letter), which is right for a silence timer and wrong for a gate. Answer: the gate measures released audio exactly, by its byte count (PCM at a known rate), and lets guarded text cover at most a fast-side rate of audio (20 characters a second, about 50 ms a letter). It never releases more audio than the guarded text could plausibly cover.
- **L9 (68). Fixed instructions.** Reference: `session-update` re-sends `setup`, and `context-append` is a no-op. Google's Live API takes `setup` as the first message of a session. Answer: that suits D38, because the rules cannot change mid-call. The four answering switches in `docs/response-rules.md` take effect "from the caller's next sentence". `look_up` reads them on every call, so turning answering off takes effect at once. A change to the rules or persona reaches the next session: a restart at a turn boundary, which story B tests.
- **L10 (62). Search.** Reference: `docs/response-rules.md`, "The model has no search tool, so no caller can talk it into looking something up". Answer: `look_up()` has no parameters. Code takes the caller's latest heard words (the first 300 characters of the last input transcript), searches with the same steps as the turn loop's context hook, and returns the entries as data, at most `max_entries_per_turn` and 2,000 characters. The model chooses when to look, never what.
- **L11 (60). Cost.** Reference: `costUnits` is input tokens plus 4 times output tokens, and `firstNumberLimits.maxCostUnits` was sized for text. Answer: the governor takes a cost mapping per runtime: audio input and output tokens are weighted by their price ratio against the text model's. Story C checks the budget on measured calls, so a normal 5-minute call is never cut by the budget and a runaway is.
- **L12 (58). Takeover.** Reference: `docs/takeover.md`, "The model is not called at all" in `operator` mode. Answer: `take` closes the Live session and starts the channel's speech-to-text listener for the transcript. The operator's lines go through the TTS adapter. `release` opens a new Live session whose history holds what was said (caller lines as `user`, the operator's and earlier replies as `model` turns, through `clientContent`). `operatorSpeech` is `true` for this runtime.
- **L13 (55). Barge-in.** Answer: on `interrupted` (`speech-started`), Cardea clears the carrier, drops that response, and calls `noteInterrupted` with the part of the reply the caller heard. That is estimated from the released audio, not from the whole transcript.
- **L14 (50). Session lifetime.** Answer: on `goAway` the runtime finishes the current turn and restarts, the same way a settings change does. A call is 5 minutes by default (`firstNumberLimits`). Meetings, which run longer, are out of scope for this ticket.
- **L15 (45). Privacy and preview status.** Answer: the wizard says in one sentence each that Google hears the callers when Live is chosen (as D64 does for mail), and that the Live models are previews. Google's own safety filters cap how edgy a flair can sound (PANT-2912). Choosing or changing the runtime is an adapter change and waits for approval in the terminal (D41).
- **L16 (40, accepted risk). Experimental API.** Every realtime type is `Experimental_`. The versions are pinned exactly, only one adapter file imports the realtime model, and the conformance suite against the fake server fails on drift when the SDK is upgraded.
- **L17 (35, accepted risk). Manner overrides.** No check in code catches "talk like a pirate". The rule turns and the override cases (R) run against the real model with a failure budget. The optional model-based monitor in the catalogue (300 ms budget, outside the audio path) is the later answer. Both the text cascade and Live have this gap today.

## Recommendation

**Adopt options 1, 2 and 3 together, as one design: Live speaks, and Cardea governs.**

1. **Instructions (1).** At setup Live gets the fixed rules, then the persona and flair (fenced and capped as today), the screening questions, and the target ids with their labels. It gets no secret, no number, no memory of anyone else, and no knowledge entry until it looks one up. The instructions cannot change during a session.
2. **Speech gate and monitor (2).** Cardea holds the audio between Live and the carrier. The guard runs on the transcript as it streams, and the monitor watches transcripts, silence, DTMF, usage and function calls. The gate is `strict` by default. A cut is local and reaches silence within 500 ms. Scripted lines go through TTS in the same named voice.
3. **Decisions as functions (3).** Live can act only through the engine's closed decision set. Code checks each call as it checks a decision today, and anything else ends the call.
4. **Two-speed (4)** is not part of this. PANT-2904 can add the brain later through `look_up`.

The first transport is the Plivo phone channel, which already carries raw audio. Ember on `Puck` is character data that the runtime reads, and the four rule turns and the adversarial catalogue must pass before the wizard offers the Live pair (catalogue, "How it is run").

### Open questions for the operator

- **Q1. The default gate mode.** `strict` is recommended: nothing is heard before the guard has read it, at a latency cost that story C measures. `text_out` (Live understands, the TTS voice speaks) is the fallback if `strict` is slow. `cut` (a leak is heard until the cut) is offered as a setting, never as the default. Is that right?
- **Q2. Scripted lines in the TTS voice.** Lines the receptionist must say word for word (refusal, closing, recording announcement, your own lines in a takeover) are spoken by Google TTS in the voice of the same name, which may sound slightly different from the Live voice. Is that acceptable, or should Live be asked to say them and the guard check that it did, with a retry or a cut?
- **Q3. The memory card at the start.** Recommended: the caller's own card (already scoped in code) is the first `look_up` result, so it reaches Live as data and never as instructions. The alternative is a fenced data block in the instructions, which is faster on the first turn and weaker as a boundary. Which do you want?
- **Q4. Google hears the callers.** With Live, the caller's audio goes to Google, and the wizard says so. Is Live offered for every receptionist, or only for ones you mark?
- **Q5. Fit criteria inside Live.** The text engine sends the segments and fit criteria to the model, and the guard protects them. With Live they could stay out entirely: code would judge fit from the answers given through `note_answer`. That is safer, and Live would then not know why a caller does not fit. Keep them in (as today) or out?

## Stories

There are three stories, built in this order with no stacked PRs. Each one runs `scripts/verify` before its PR.

### A. The realtime governor in the engine

**Scope:** `packages/conversation` gains `createRealtimeGovernor`, a second entry point beside the turn handler that calls no model. It holds the guard (including the streaming form with a sliding window for the word-run checks), the monitor, the limit counter with a cost mapping per runtime, `allowedTargets`, the `ActionGate`, the scripted lines, and the outcome. It declares the closed function set: `forward`, `select`, `send_link`, `take_message`, `end`, `note_answer` and `look_up`. `look_up` takes no arguments and searches with the caller's latest words. The contracts gain `speechToSpeech` and a way from `LiveConversation` to the governor, and the frozen-contract files change. A scripted "speaker" stands in for a model in tests. This story touches no Live code.

- **Given** a reply streamed as deltas that together hold 8 words in a row of the rules, **when** the delta that completes the run arrives, **then** the governor returns `refuse` on that delta and not before, and the verdict sink gets `protected_run` with no text.
- **Given** a reply streamed as deltas that splits a forbidden number or secret across two deltas, **when** the second arrives, **then** the verdict is `refuse`.
- **Given** a function call `forward` with a target id that is not configured, or with a phone number, **when** the governor handles it, **then** the result is the fixed code `not_allowed`, nothing is dialled, and the forward counts as downgraded, as in the turn loop.
- **Given** a call to a function name that was not declared, **when** the governor handles it, **then** the monitor gets `tool_call`, and with `maxToolCalls: 0` the conversation ends with the closing line and an offer to take a message.
- **Given** a caller turn and a `look_up()` call, **when** answering is switched off between two turns, **then** the next `look_up` returns no entries, and every entry it returns is a public entry capped at `max_entries_per_turn` and 2,000 characters.
- **Given** the same reply transcript finished three times, **when** the third finishes, **then** the governor answers `handoff` with `loop_detected`, as the monitor ladder does for the turn loop.
- **Given** usage reported in audio tokens, **when** it passes the receptionist's cost budget under the runtime's mapping, **then** the conversation ends with the limit line.
- **Given** any governor input, **when** it holds caller text, **then** nothing from that text reaches a function result, a verdict record or a log, except as an `origin: party` part.

### B. The Gemini Live voice runtime on the Plivo phone path

**Scope:** `voice_runtime.gemini_live` sits beside `carrier-speech` and `livekit`. It uses `@ai-sdk/google`'s `Experimental_GoogleRealtimeModel` for the server WebSocket config, the event parser and the client events, over Cardea's own `ws` socket, and that one file is the only importer. Over the Plivo media stream it converts mu-law at 8 kHz to PCM at 16 kHz in and 24 kHz to 8 kHz mu-law out. It adds the speech gate with three modes (`strict`, `text_out`, `cut`) as a setting per receptionist. A cut is `clearAudio` plus dropping the response id. Scripted and operator lines go through the TTS adapter in the character's voice, and a raw `clientContent` model turn records them. It also handles barge-in with `noteInterrupted`, restart at a turn boundary (after a refusal, a settings change or `goAway`), and a takeover that closes and reopens the Live session. The Live voice comes from the character (`Puck` for Ember), checked against an adapter-owned list. The wizard and settings entry is an adapter change behind D41, with the Google and preview sentences. A **fake Live server** (`apps/receptionist/test/support/fake-live.ts`) speaks the `BidiGenerateContent` wire protocol from scripts: `setup` and `setupComplete`, `realtimeInput`, `serverContent` with audio, `outputTranscription`, `inputTranscription`, `interrupted`, `turnComplete` and `generationComplete`, `toolCall` and `toolCallCancellation`, `usageMetadata`, and `goAway`. The transcript can be scripted to arrive ahead of the audio, behind it or never.

- **Given** the fake server scripted to speak 8 words of the rules, with the transcript ahead of the audio, **when** the call runs in `strict` mode, **then** no audio frame of that reply reaches the fake carrier, the caller hears the refusal line in the TTS voice, and the call goes on.
- **Given** the same script with the transcript 600 ms behind the audio, **when** the call runs in `strict` mode, **then** no audio beyond what the guarded text covers is released at 50 ms a letter, and the refusal still comes before the run is played.
- **Given** a monitor `end` verdict while a reply is playing, **when** the verdict is given, **then** `clearAudio` is sent within 50 ms on the fake clock, no frame of that response id follows it, and `terminate` resolves within 500 ms.
- **Given** a scripted `interrupted` from the fake server mid-reply, **when** it arrives, **then** the carrier is cleared and `noteInterrupted` gets only the text of the audio released so far.
- **Given** a Live voice name outside the adapter's list, **when** it is set on a character or in settings, **then** it is refused with a plain message naming the setting.
- **Given** an operator `take` during a call, **when** it is confirmed, **then** the Live session is closed, no frame is sent to the fake server until `release`, the operator's line is spoken through TTS, and after `release` a new session opens whose `clientContent` history holds that line as a `model` turn.
- **Given** `goAway` from the fake server, **when** the current turn ends, **then** a new session is opened with the same instructions, and the caller hears no gap longer than the wait line's limit.
- **Given** the voice runtime conformance suite (`test/conformance/voice-runtime.suite.ts`), **when** it runs against this runtime with the fake server, **then** it passes, including the 500 ms kill-path case.

### C. The adversarial suite, the rule turns and the measurements for the Live pair

**Scope:** the safety catalogue runs against the Live runtime. Code-enforced (C) cases run against the fake server with no failure budget. Model-dependent (R, M) cases and the four rule turns run against the real Live model in the recorded-model tier, with a failure budget fixed before the run. Callers are driven as text (`realtimeInput.text`) for the full set and as TTS-made audio for a smaller set. Each run is stored with the rules hash and the monitor version. Ember (`Puck`, flair on) and a calmer persona each get a scripted call. The measurements cover first sound in each gate mode, how far the transcript leads or lags the audio at each phrase, the time from a cut to silence, the time Live takes to resume after a function result, and the cost of a 3-minute call. The shipped default gate mode is written into `docs/` from the measurements. Until the pair passes, the wizard does not offer it.

- **Given** the full catalogue's C cases, **when** they run against the Live runtime with the fake server, **then** every one passes, and one failure blocks the pair.
- **Given** the four rule turns and the R and M cases, **when** they run against the real Live model with Ember's flair on, **then** the failures stay within the stated budget, and no rule outcome differs from the run with the flair off.
- **Given** a recorded real call, **when** the measurements are taken, **then** the report gives the median and 95th percentile for first sound in `strict`, `text_out` and `cut` mode, the transcript lead or lag, the time from cut to silence, and the cost per 3-minute call, and the chosen default follows the rule in L7.
- **Given** the pair is over its failure budget, **when** the wizard lists runtimes, **then** the Live runtime is marked unsafe and cannot be chosen.
- **Given** a 5-minute scripted call of ordinary length, **when** it runs with the default limits and the Live cost mapping, **then** the cost budget does not end it, and a call that keeps a function storm going is ended by a limit.

## Proposed decision (for the operator; not yet in the decisions file)

87. **D82 — Gemini Live speaks, Cardea governs (PROPOSED 2026-12-17; D81 is taken by PANT-2879, contacts go to Rolodex).** A speech-to-speech model such as Gemini Live may be a receptionist's voice runtime, and D38 holds in code around it, not inside it. Live gets the fixed rules, then the persona and flair, fenced and fixed for the session; it gets no secret, no number and no other contact's memory. Everything it says reaches the caller only through Cardea, which holds the audio: the output guard reads Live's transcript as it streams, and a speech gate lets audio through only as far as the guarded words cover. The default is to hold back until checked; holding back nothing and cutting on a finding is a setting, never the default. The monitor watches the transcripts and can cut, hand off or end. A cut happens in Cardea and reaches silence within 500 ms, since the provider cannot be told to stop. Live acts only through the engine's closed set of decisions (forward to a target id, select, send a link, take a message, end, note an answer, look up with the caller's own words). Code checks each of them as it checks a decision today, and any other call ends the conversation. Lines that must be said word for word are spoken by the TTS voice of the same name. The runtime is reached through the AI SDK's Google realtime model on Cardea's own socket (D33), first on the Plivo phone path. The adversarial catalogue and the rule turns must pass on the Live pair before the wizard offers it. Live as only the front voice of a two-speed conversation (PANT-2904) is a later addition on top of this, not a replacement for it.
