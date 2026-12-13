# Translation

**Translation is optional and off by default.** A receptionist works fully without it, and a new receptionist has both switches off. When the operator turns it on, Cardea can:

- show each line of a call translated into the operator's language, under the original line in the live panel;
- answer a caller in the caller's own language, when the voice can speak it.

It uses the model the receptionist already has. There is no translation provider, key or account to set up. Each translated line or reply costs one more call to that model. The code is in `apps/receptionist/src/translation/` and `apps/receptionist/src/adapters/translation/`.

## Settings

`translation` is an adapter capability with one adapter, `translation.llm`. Its settings come from one wizard step, "Languages":

| Setting | Default | Meaning |
| --- | --- | --- |
| `operatorLanguage` | `en` | The language the operator reads calls in. |
| `translateTranscript` | off | Translate each caller line and each reply for the operator. |
| `translateReplies` | off | Speak replies in the caller's language when the voice supports it. |
| `callerLanguage` | `auto` | The caller's language, or `auto` to use the language the model detects in the caller's words. |

Languages are short codes such as `en`, `de` or `pt-br`. Anything else is refused, so a setting can never carry text into the model's instructions. The adapter declares no secret, and its doctor check makes no network call.

## Transcript translation for the operator

`startTranscriptTranslation` subscribes to one receptionist's event bus. For each `turn.heard` and `reply.spoken` with text, it queues a translation for after the event has been delivered, off the turn path. When the translation is ready, it publishes `translation.ready` with the original event's `seq` (`ofSeq`) and the language. The text goes under `untrusted` with source `translation` ([events](events.md)).

- The subscriber only queues work, so translation never delays a turn. The metric `translation.added_turn_latency_ms` is 0 over 20 scripted turns (`test/translation/subscriber.test.ts`).
- If a translation fails, times out (10 s, and the adapter's own 8 s timeout) or runs past its budget, nothing is published. The failure is counted (`stats().failed`) and nothing else changes.
- A line the model reports as already in the operator's language gets no translation line.

The live panel shows each translation under the line it translates (`apps/operator-ui/src/live/TranslationLine.tsx`). The translation is marked "Translation (language), untrusted data". It is rendered as plain text and has nothing to press. Once a call has translated lines, a "Show translations" switch hides or shows them; it changes only what the screen draws.

## Replies in the caller's language

`withReplyTranslation` wraps the host outside the event decorator:

```ts
const host = withReplyTranslation(composeEvents(...).host, {
  bus, settings, guard, limits, voiceSupports, translatorFor,
});
```

Because it sits outside, `reply.spoken` still records the original guarded reply. `reply.translated` records what was actually spoken:

| Case | Spoken | `reply.translated` |
| --- | --- | --- |
| Translated, and the guard allows the translated text | the translation | `spoken: translation`, the text under `untrusted` |
| The guard refuses the translated text, throws, or returns something other than a text reply | the original | `spoken: original`, `fallback: guard_refused` |
| The voice cannot speak the caller's language | the original | `fallback: unsupported_language` |
| The translation fails or times out, or the caller's language could not be told (`und`) | the original | `fallback: translation_failed` |
| The caller already speaks the reply's language | the original | `spoken: original`, no fallback |

The engine has already guarded the reply. The translation is new model output on text the caller influenced, so it passes the same `OutputGuard` a second time before anything is spoken. Partial replies are not passed on while reply translation is on: the caller hears the whole translated reply. With `callerLanguage: auto`, the language is detected from the caller's first turn, in parallel with the engine's own model call, and kept for the rest of the call.

## Trust

The text being translated came from the caller, so the translator treats it as data:

- It reaches the model only as untrusted context (origin `party`). The instructions are fixed in the code (`TRANSLATION_INSTRUCTION`). Only the checked language codes are added to them.
- The call has no tools, no conversation history, an output cap of 600 tokens, its own timeout and a budget of 200 calls per conversation. Source text longer than 2,000 characters is refused, not cut.
- The answer is parsed against a strict schema. An answer that repeats a line of the instructions is refused, so the instructions never reach an event.
- Everything translated is published under `untrusted`, and the panel renders it as text, never as markup.
- Nothing from translation is reachable from the public listener (`test/translation/public-listener.test.ts`).

## Wiring and what is still to come

The descriptor's `create` returns a binding: the parsed settings and `translator(llm)`. The composition root passes in the receptionist's resolved `LlmAdapter` and makes one translator per conversation. This change is written against the descriptor seam. Reading these settings from the settings document (f5) and running the "Languages" step in the wizard plan (f6) come with those stories, and the composition root starts translation from there.

Not in scope: speech-to-speech translation, a dedicated translation provider, translating the operator's typed lines, and language detection beyond what the model returns. A call detail screen that shows stored translations will come with the call detail screen itself; there is none yet.
