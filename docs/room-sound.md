# Room sound

A receptionist can have a quiet room sound under its voice on calls and in meetings (D79), so the line does not sound dead between its sentences. It is off (`none`) unless you choose one.

## Choices

| Choice | What it sounds like |
| --- | --- |
| `none` | Nothing (the default). |
| `home` | A fan and a computer running. |
| `coffee_shop` | A light coffee shop. |
| `traffic` | Light traffic outside. |
| `music` | Very low background music. |
| `office` | An office with light chatter. |
| `call_centre` | A call centre with a lot of chatter. |
| `random` | One of the kinds you ticked, picked for each call. |

The setup wizard asks the choice once, with `none` taken on Enter. Afterwards:

```
cardea room_sound show <receptionist>
cardea room_sound set <receptionist> --choice office
cardea room_sound set <receptionist> --choice random --kinds home,office,coffee_shop
cardea room_sound set <receptionist> --level -36
cardea room_sound add ./my-room.wav --kind home
```

- The operations are `room_sound.show`, `room_sound.set` and `room_sound.add`, on the CLI, the operator API and the MCP server. Operation names hold no capital letter, so they are `room_sound.*`, not `roomSound.*`.
- `room_sound.set` changes the settings `room_sound.choice`, `room_sound.kinds` and `room_sound.level_dbfs`; `cardea settings set` changes the same keys. A change applies from the next call or meeting.
- The level is the loudness of the room sound in dBFS, from -60 to -20; the default is -30. The clip is scaled to that level whatever its own loudness.
- `room_sound.add` copies a clip of your own into the install (`<home>/room-sound/<kind>/`), never into the repository. It takes a 16-bit PCM WAV file of 2 to 60 seconds and needs a person's confirmation in the terminal (from the API or MCP it creates a pending approval). A kind with clips of yours plays those instead of the shipped one.

## How it plays

- The clip loops with a short crossfade over the seam and starts at a random point on each call.
- On a phone call the room sound is added to the voice samples. The voice is never scaled; the room sound gives way where the sum would clip. Between sentences the room sound plays alone.
- While Cardea rings your phones on a Plivo line, the caller keeps hearing the room sound, or quiet music when there is none.
- The room sound stops, with a short fade, when the call's audio stream ends, which is also what happens when the caller is put through to a person. In a meeting it stops while an operator has taken the conversation over, comes back if they hand it back, and stops when the receptionist leaves.
- Room sound changes nothing about what the receptionist says. When someone sincerely asks whether it is a person, the fixed rules still make it say it is not a person (D52).

## Where it plays and where it cannot

Room sound needs Cardea to make or handle the outgoing audio itself.

| Path | Room sound |
| --- | --- |
| Plivo phone calls with carrier speech or LiveKit | Yes. Cardea sends the call audio. |
| Google Meet through the browser bot (`channel.meet-browser`) | Yes. The page adds it to the meeting audio track. For each utterance the page limits the loop gain using the decoded voice and loop peaks. Full-scale speech silences the loop until the utterance ends. |
| Google Meet with `speech: voice_runtime` (LiveKit) | Yes. The Meet tab plays the agent's LiveKit track over the loop. It meters the voice 50 ms before playing it and holds the peak for 150 ms, so the loop drops before louder speech arrives and the voice is never turned down. Takeover pauses the loop in that meeting only; release brings it back. The live check is pending (PANT-3075). |
| Twilio phone calls with carrier speech | No. The carrier makes the voice from text and Cardea sends no audio. |
| The hosted meeting bot and joinly | No. The service makes the audio. |
| The local talk page | No. |

`cardea doctor` says the same for the `room_sound.clips` adapter.

## Checking a live meeting

With consent, record the second participant’s received audio during the scripted Meet run (PANT-2803). Compare `none` with `home` at -30 dBFS. Include quiet gaps, speech, takeover and release. Check whether the loop alone lights the speaking indicator, whether noise suppression removes it, whether speech stays clear and whether only the intended meeting goes quiet on takeover. Note the browser, suppression setting and redacted recording reference on the PR. The page tests cannot establish what Meet delivers to a listener.

## The clips

The six clips shipped with Cardea are in `apps/receptionist/src/room-sound/clips/`, with a `NOTICE` that names each file, its source and its licence. They are made by `scripts/make-room-sounds.mjs` (no recording and no outside material), six seconds each, 16 kHz mono. They are simple synthetic beds; replace any of them with a recording of your own through `cardea room_sound add`.

## The adapter

`room_sound` is a capability like the others ([adapters.md](adapters.md)); `room_sound.clips` is its adapter in this build and is used when no other is chosen. The wizard asks no adapter question for it. The mixer is `apps/receptionist/src/room-sound/mixer.ts`.
