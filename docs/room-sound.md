# Room sound

A receptionist can have a quiet room sound under its voice on calls and in meetings (D79), so the line does not sound dead between its sentences. It is off (`none`) unless you choose one.

## Choices

| Choice | What it sounds like |
| --- | --- |
| `none` | Nothing (the default). |
| `fan` | Soft fan: the air of a room and a fan turning in it. |
| `home` | Soft home: a quiet house, now and then a dull sound in another room. |
| `office` | Soft office: a few people far off, hands on keyboards. |
| `coffee_shop` | Soft coffee shop: the murmur of many people, a cup now and then. |
| `own` | A sound of your own. With several, one is picked for each call. |
| `random` | One of the kinds you ticked, picked for each call. |

On the **Customize** page of an assistant, under **Background sound**, every sound has a Play button. You hear it as a caller would: under the voice chosen on the page, through the same mixer and phone codec as a call. It plays only when you press, and stops on a second press or when you leave the page. Move the slider to hear another level. **Use this sound** saves it for the receptionist.

Listening is free when a WAV sample of the voice is already on this machine. Otherwise the page says so first and offers two buttons: the sound alone, free, or making the sample, which uses your voice service once for one short line. A sample kept only as MP3 cannot be used for this, so it asks then too.

The setup wizard asks the choice once, with `none` taken on Enter. From a terminal:

```
cardea room_sound show <receptionist>
cardea room_sound set <receptionist> --choice office
cardea room_sound set <receptionist> --choice random --kinds home,office,coffee_shop
cardea room_sound set <receptionist> --level -48
cardea room_sound preview <receptionist> coffee_shop
cardea room_sound add ./my-room.wav
cardea room_sound remove my-room
```

- The operations are `room_sound.show`, `room_sound.set`, `room_sound.preview`, `room_sound.add` and `room_sound.remove`, on the CLI, the operator API and the MCP server. `room_sound.upload`, which the page uses, is on the API only. Operation names hold no capital letter, so they are `room_sound.*`, not `roomSound.*`.
- `room_sound.set` changes the settings `room_sound.choice`, `room_sound.kinds` and `room_sound.level_dbfs`; `cardea settings set` changes the same keys. A change applies from the next call or meeting.
- The level is the loudness of the room sound in dBFS, from -60 to -36; the default is -46. About -36 suits only a busy sales floor. The sound is scaled to that level whatever its own loudness.
- `room_sound.preview` writes a WAV file and says where. It never uses the voice service unless you add `--make-voice`; `--alone` leaves the voice out.

## A sound of your own

On the page, choose a sound file or press **Record this room**. A minute or two in which nothing happens is right. Leave other people's voices out of it, and music and radio: callers would hear them.

- 10 seconds to 2 minutes; a longer file is cut at two minutes on the page. At most 60 MB on the page, 24 MB from a terminal, and ten sounds of a kind. A file that is no sound, or a silent one, is refused.
- It is made as quiet as the shipped ones, with sudden loud moments rounded off, and kept as 8-bit mono at 16 kHz or less.
- It stays on the machine Cardea runs on, in `<home>/room-sound/`. No public page serves it. `cardea receptionist backup` includes the sounds that receptionist can play, and `cardea where pack` includes all of them.
- The browser records only on the computer Cardea runs on or over https.
- `room_sound.add` takes a WAV file from the terminal and needs a person's confirmation there (from the API or MCP it creates a pending approval). With `--kind home` it plays in place of the shipped home. An upload from the page needs no approval: nobody hears it until a receptionist is set to it.
- Deleting asks once. A receptionist set to `own` with none left has no room sound, and the page says so.

## What an update does to an older install

The sounds were six seconds long and played at -30 dBFS. After the update, without a step from you:

- `traffic` and `music` become `fan`, and `call_centre` becomes `office`, also in the list `random` picks from. `home`, `office` and `coffee_shop` keep their names and get the new sound.
- A level above -36 comes down to -36. That includes the old default of -30 where it was stored. A lower level stays. Where no level was stored, the new default of -46 holds.
- Sounds you had added stay. Those under an old name play under the new one.
- The old names are still accepted by `room_sound.set`, `settings set` and the setup answers.

## How it plays

- The sound loops with a short crossfade over the seam and starts at a random point on each call.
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

With consent, record the second participant’s received audio during the scripted Meet run (PANT-2803). Compare `none` with `home` at -46 dBFS. Include quiet gaps, speech, takeover and release. Check whether the loop alone lights the speaking indicator, whether noise suppression removes it, whether speech stays clear and whether only the intended meeting goes quiet on takeover. Note the browser, suppression setting and redacted recording reference on the PR. The page tests cannot establish what Meet delivers to a listener.

## The clips

The four beds shipped with Cardea are in `apps/receptionist/src/room-sound/clips/`, with a `NOTICE` that names each file, its source and its licence. They are 60 seconds each, 8 kHz mono G.711 mu-law (under 2 MB together), and their end runs on into their start. `scripts/make-room-sounds.mjs` makes them from random numbers and arithmetic alone: no recording, no outside material and nobody's voice. Running it again writes the same files. `hold_music.wav` is the quiet music a caller hears while your phones ring and no room sound is on; it is not a choice.

The tests measure the beds: loudness, no peaks far above the bed, no step at the seam, and no part that comes back within the minute. How they sound on a real phone line is **not proven live**.

## The adapter

`room_sound` is a capability like the others ([adapters.md](adapters.md)); `room_sound.clips` is its adapter in this build and is used when no other is chosen. The wizard asks no adapter question for it. The mixer is `apps/receptionist/src/room-sound/mixer.ts`.
