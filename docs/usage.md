# Usage facts

Every finished call and meeting keeps a usage record (PANT-2889): what each adapter did for it, in plain amounts. Cardea records facts only. It has no prices, rates, plans or billing (D8); the operator, or a wrapper product, prices the facts from `usage.list`.

## What is counted

| Capability | Unit | Adapter id | What it is |
| --- | --- | --- | --- |
| `carrier` | `ms` | the channel (`channel.phone-twilio`, `channel.phone-plivo`, the meeting channel) | How long the conversation was connected on the carrier or meeting service |
| `stt` | `ms` | the voice runtime | How long speech-to-text listened. Streaming STT listens for as long as the conversation is connected, so this is the connected time |
| `tts` | `chars` | the voice runtime | Characters text-to-speech spoke: the opening line, the model's replies and the operator's lines during a takeover |
| `model` | `input_tokens`, `output_tokens` | the model | Tokens the model took in and gave out, as the engine counted them |

Speech is counted under the voice runtime, which runs the STT and TTS for the call. A speech-to-speech runtime (Gemini Live) has no separate STT or TTS: its audio is in the model's tokens, so its calls have `carrier` and `model` items only. A typed conversation (`cardea talk`, a text channel) has no carrier and no speech. A conversation that was discarded instead of finished has no call record, and so no usage.

Amounts are whole, non-negative numbers. An id Cardea cannot name is left out for the carrier and the speech, and is `unknown` for the model.

## How it is recorded

When a conversation finishes, the host decorator publishes a `usage.recorded` event just before `session.ended` ([events](events.md)). Its `data.items` are `{ capability, adapterId, unit, amount }`; it carries no text. The end-of-call transaction writes the items into `call_usage` together with the call, so a call and its usage are written together or not at all. Deleting a call (erasing a person, [data handling](data-handling.md)) deletes its usage; trimming old transcripts and events keeps it, since it holds no caller text.

## Reading it

`usage.list` (`cardea usage list <slug> [--limit <n>]`, the operator API, MCP; scope `read`) returns the newest finished calls and meetings, newest first, each with `call_id`, `started_at`, `ended_at`, `channel_id`, `meeting_id` (null for a phone call) and its `items` as `{ capability, adapter_id, unit, amount }`. A call written before usage was kept has no items.
