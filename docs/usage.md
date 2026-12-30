# Usage facts

Every finished call and meeting keeps a usage record (PANT-2889): what each adapter did for it, in plain amounts. Cardea records facts only. It has no prices, rates, plans or billing (D8); the operator, or a wrapper product, prices the facts from `usage.list`.

## What is counted

| Capability | Unit | Adapter id | What it is |
| --- | --- | --- | --- |
| `carrier` | `ms` | the channel (`channel.phone-twilio`, `channel.phone-plivo`, the meeting joiner) | How long the conversation was connected on the carrier or meeting service |
| `stt` | `ms` | the adapter that heard the other party (see below) | How long speech-to-text listened. Streaming STT listens for as long as the conversation is connected, so this is the connected time |
| `tts` | `chars` | the adapter that spoke (see below) | Characters text-to-speech spoke: the opening line, the model's replies, the engine's own lines (an apology, a refusal, the limit line, a handoff line), a speech-to-speech model's fixed lines and the operator's lines during a takeover |
| `model` | `input_tokens`, `output_tokens` | the model | Tokens the conversation model took in and gave out, as the engine counted them |

A typed conversation (`cardea talk`, a text channel) has no carrier and no speech. A conversation that was discarded instead of finished has no call record, and so no usage.

Amounts are whole, non-negative numbers. An id Cardea cannot name is left out for the carrier and the speech, and is `unknown` for the model.

### Who hears and who speaks

Speech is counted under the adapter that did the work, which is not always the voice runtime:

| Path | `stt` | `tts` |
| --- | --- | --- |
| Twilio number, carrier speech | `channel.phone-twilio` (Twilio hears and speaks) | `channel.phone-twilio` |
| Plivo number, carrier speech | `stt.google` when it is chosen, otherwise `channel.phone-plivo` (Deepgram, through the channel) | the receptionist's TTS adapter when it gives WAV, otherwise `channel.phone-plivo` (Deepgram) |
| Plivo number, Gemini Live | none: the model hears the caller, and its own speech is in its tokens | the receptionist's TTS adapter when it gives WAV, otherwise `channel.phone-plivo`; only the fixed lines (the opening line, refusals, function lines, the operator's lines) |
| Meeting, hosted bot (`channel.meet-hosted`) | `channel.meet-hosted` | the receptionist's TTS adapter, otherwise `channel.meet-hosted` |
| Meeting, Google Meet in Chrome (`channel.meet-browser`) | `channel.meet-browser` (Meet's captions) | the receptionist's TTS adapter, otherwise `channel.meet-browser` |
| Meeting, meeting bot on Zoom or Teams (`channel.meet-browser`) | `channel.meet-browser` | `channel.meet-browser` (the bot speaks itself) |
| Meeting, dial-in (`channel.phone-twilio`) | `channel.phone-twilio` | `channel.phone-twilio` |
| Meeting, dial-in (`channel.phone-plivo`) | the receptionist's own listener when one is chosen, otherwise `channel.phone-plivo` | the receptionist's TTS adapter, otherwise `channel.phone-plivo` |
| Talking to it by voice on this machine (`channel.local`, the LiveKit runtime) | the voice runtime | the voice runtime |

The speaking adapter is chosen as the conversation starts. If a Plivo call falls back to Deepgram's voice midway because the TTS adapter failed, the rest of its characters are still counted under the TTS adapter.

### What is not counted

- **Model side calls.** Only the conversation model's own tokens are counted. The calls the receptionist makes around a conversation are not in its usage: the after-call summary, the contact card update, triage, translation and the contact extraction after a meeting. Their providers' own dashboards hold them.
- **The bridged call after a forward.** `carrier` (and `stt`) on a forwarded call run from the start until the conversation hands the caller over. The part where the caller and the operator talk afterwards is a carrier call Cardea does not hear; the carrier's own call records hold its length.

## How it is recorded

When a conversation finishes, the host decorator publishes a `usage.recorded` event ahead of `session.ended` ([events](events.md)). Its `data.items` are `{ capability, adapterId, unit, amount }`; it carries no text. The end-of-call transaction writes the items into `call_usage` together with the call, so a call and its usage are written together or not at all. Deleting a call (erasing a person, [data handling](data-handling.md)) deletes its usage; trimming old transcripts and events keeps it, since it holds no caller text.

## Reading it

`usage.list` (`cardea usage list <slug> [--limit <n>] [--ended-after <time>] [--cursor <cursor>]`, the operator API, MCP; scope `read`) returns finished calls and meetings, newest first, each with `call_id`, `started_at`, `ended_at`, `channel_id`, `meeting_id` (null for a phone call) and its `items` as `{ capability, adapter_id, unit, amount }`. A call written before usage was kept has no items.

A page holds at most `limit` calls (1 to 500, default 50). The answer's `next` is the cursor of the next, older page, or null when this page holds the last call. To read every call that ended after a time, pass `ended_after` (an ISO time with an offset; calls that ended exactly then are left out) and read page after page with `cursor` set to the last `next` until `next` is null (PANT-3635):

```sh
cardea usage list studio --ended-after 2026-12-01T00:00:00Z --limit 500
# … "next": "WyIyMDI2LTEyLTE0VDE2OjA0OjEyLjAwMFoiLCJjYWxsLTA0MTIiXQ"
cardea usage list studio --ended-after 2026-12-01T00:00:00Z --limit 500 --cursor WyIyMDI2LTEyLTE0VDE2OjA0OjEyLjAwMFoiLCJjYWxsLTA0MTIiXQ
```

Over the API and MCP the same fields are `ended_after`, `cursor` and `limit`. A cursor names one place in the order (end time, then call id), so a call that finishes while you page does not shift the pages; it is in the first page of your next read. A wrapper that bills by month keeps the `ended_at` of the newest call it has read and passes it as `ended_after` next time. A cursor `usage.list` did not hand out is refused.
