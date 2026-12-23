# LiveKit carries calls and meetings, with D79 room sound (PANT-2729)

Plan written 2026-12-19 against `dev` at `82c6ca92` and the room sound PR #247 (PANT-2719) at `2e87b7a4`, which is not merged yet. Stories: `s1-livekit-phone`, `s1-livekit-meetings`, `s1-livekit-live-acceptance`.

## Where things stand

- `voice_runtime.livekit` serves the local talk page only (`docs/adapters.md`, "Voice runtime: LiveKit"). The worker (`livekit/worker.ts`) does speech to text, voice activity and text to speech in a LiveKit room; the engine answers over the loopback link (`link.ts`). Its supervisor runs `livekit-server --dev` on loopback.
- Phone wiring refuses it. `phone/stored.ts` accepts carrier speech, or Gemini Live on a Plivo line, and names the command that sets carrier speech back for anything else.
- The Plivo channel already has a seam for a runtime that takes the raw stream: `takesMedia(runtime)` makes the channel hand the socket over with `runtime.bindMedia(sessionId, { socket, streamId, speech })` (`adapters/channel/phone-plivo/adapter.ts:121`, `:147`) instead of running the Deepgram bridge. Gemini Live uses it, and `gemini-live/audio.ts` has the mu-law and resampling code.
- Meetings use no voice runtime. `channel.meet-browser` listens through Meet's captions and speaks through the receptionist's `tts` adapter into a page `AudioContext` that feeds the bot's microphone (`meet-browser/meet-page.ts`). PR #247 adds room sound to that page.
- Room sound (D79, PR #247) is a mixer on 16-bit mono samples (`room-sound/mixer.ts`: `bed`, `mix`, `stop`, `loop`) plus the clips and settings. Plivo carrier speech mixes it in `phone-plivo/media.ts`; the Meet page loops it under the voice. `ROOM_SOUND_PATHS` in `adapters/room-sound/clips.ts` is what `cardea doctor` prints, and lists LiveKit as silent.

## Decisions taken here (operator may overrule on the PR)

1. **Phone through the Plivo media stream, not LiveKit SIP.** LiveKit SIP needs a second server (`livekit-sip`) with Redis and a SIP trunk the wizard does not set up; the story that built the runtime put SIP out of scope. The Plivo stream seam already exists and the receptionist keeps its number, wizard step and forward path. LiveKit SIP stays a later adapter.
   - Cardea joins the call's room as the caller with `@livekit/rtc-node` (already a dependency at 1.2.4): the caller's 8 kHz mu-law becomes a 16 kHz `AudioSource` track; the agent's track is read with an `AudioStream`, taken down to 8 kHz, mixed with room sound and sent to Plivo as `playAudio`. Only the new `livekit/phone-leg.ts` imports `@livekit/rtc-node`; the boundary test is widened to name it.
   - The worker's job, link, session, silence limit and terminate stay as they are. The room is named from the session id; the runtime binds the link when the job for that room connects, as it does for the talk page.
   - `phone/stored.ts` accepts `voice_runtime.livekit` on a Plivo line and still refuses it on Twilio (ConversationRelay sends text, not audio).
2. **Room sound on the LiveKit phone leg is mixed in Cardea, after the agent's audio.** The agent's track is speech or silence, so the leg mixes every 20 ms frame: `mix` where the frame holds speech, `bed` where it is silent. The voice is never scaled; the bed gives way where the sum would clip (the mixer's own guarantee). The worker never sees the bed, so speech to text and barge-in are unaffected.
   - `none` sends the agent's audio untouched, byte for byte (a test compares).
   - Handover: a forward ends the Plivo stream, which stops the bed with the same fade as carrier speech (`stopBed` on close in PR #247's `media.ts`). An operator takeover on a phone call follows whatever rule the Plivo carrier speech path has when #247 merges (at `2e87b7a4` it stops the bed only when the stream closes); the leg reuses that rule rather than making a second one.
3. **Meetings through LiveKit: the Meet page joins the room.** Behind a new `channel.meet-browser` setting `speech: captions | voice_runtime` (default `captions`, today's path), the bot page loads the `livekit-client` bundle the talk page already serves, publishes the meeting's incoming audio (the page's remote audio elements, mixed) as the caller track, and plays the agent's track into the same `AudioContext` destination that feeds the bot's microphone, with the room sound loop under it as PR #247 already does for TTS lines. Captions are still read for the transcript and speaker names; turns come from the worker. Takeover pauses the loop for that meeting only and release brings it back (the PR #247 rule, per meeting, not per receptionist: grill finding on PANT-2719).
   - This is the larger story and has the open risk that Meet's echo cancellation or the bot's own voice reaches the worker as caller speech. The page publishes only remote participants' audio, never its own destination.
4. **Support matrix and doctor follow verified coverage only.** `ROOM_SOUND_PATHS`, `docs/room-sound.md` and `docs/adapters.md` move LiveKit from "cannot" to "plays" per path only in the PR whose tests cover that path, and the live check is noted as pending until the operator records it.

## Order and dependencies

| Story | Needs | Can start |
| --- | --- | --- |
| `s1-livekit-phone` | PR #247 merged (mixer, clips, settings) | Leg and wiring now; the room sound part after #247 |
| `s1-livekit-meetings` | `s1-livekit-phone` (shared room and leg code), PR #247 | After the phone story merges |
| `s1-livekit-live-acceptance` | both, and the operator's setup session (D45) | Operator only |

None of this blocks PANT-2719.

## Grill

- *Why not mix room sound in the worker?* The worker's output is also what LiveKit counts as the agent speaking; a bed in it would hold `AgentStateChanged` at speaking and stop the silence limit, and the talk page would get room sound nobody chose.
- *Why rtc-node in the Cardea process and not a second worker?* The Plivo socket arrives at Cardea's public listener; moving it to another process adds a hop and a second place where call audio lives.
- *Clipping:* the mixer's tests hold "the sum never clips" on 16 kHz; the leg's tests run it at 8 kHz on full-scale speech and on silence.
- *Latency:* the extra hop (Plivo, Cardea, LiveKit on loopback, Cardea, Plivo) is measured in the live acceptance against carrier speech, median over five turns.
