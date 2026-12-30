# Live check: joining a meeting by phone on a Plivo line

The run sheet of the live check `meeting-dial-in-plivo` in [live-checks.yaml](../live-checks.yaml) (PANT-4256). It uses a conference bridge of your own, so nobody else's meeting is needed. **Nobody has recorded a run yet**: until then joining by phone on Plivo is not proven live.

It takes about 40 minutes and costs a few phone calls, the model, the listener and the voice.

## What only this check can show

Cardea's own tests play Plivo's side from its documentation, read on 29 December 2026. These rest on that reading alone:

| What Cardea relies on | Where it goes wrong if it is not so |
|---|---|
| `<DTMF async="false">` in the answer sends the keys, `W` waits a second, `w` half a second, and what follows waits for the last key | The bridge misses digits, or the stream opens too early |
| `<Stream keepCallAlive="true">` keeps the call until the stream closes, and `<Hangup/>` after it ends the call | The call stays up, or ends at once |
| `sendDTMF` on the open stream presses a key the bridge hears | A bridge that asks again, or asks to unmute, is not answered |
| `DELETE Call/{id}/` ends a call that is up, `DELETE Request/{id}/` one that still rings | An old call stays in the meeting after a restart |
| `GET Call/?status=live` lists the calls of the whole account, the ringing ones too | A meeting takes the last call without asking |
| Over the limit an API call gets HTTP 403, and an incoming call is turned away with no ring and no message to Cardea | The page says the wrong thing about callers |
| `time_limit` ends a call after so many seconds | A call outlives a computer that was switched off |

## Before you start

- A receptionist with a Plivo number that answers calls, and a **second** Plivo number for the bridge.
- The number of calls your account holds at once: in Plivo, Organization settings, Account limits. The bridge's side counts as well, so this check needs **two calls for Cardea in the meeting**, and three to have a caller ring meanwhile.
- An https address that reaches port 8799 of the computer the bridge runs on, for example a temporary Cloudflare tunnel.
- A file with the Plivo auth id on the first line and the auth token on the second, readable by you only. Delete it afterwards.

```sh
node scripts/live/dial-in-bridge.mjs --base https://<the address> --auth <the file> --host-after 20
```

It prints an answer address and the digits. In Plivo, make an application with that answer address (POST) and put the second number on it.

```sh
cardea settings install set phone_calls_at_once <the number your account holds>
cardea settings set studio meetings.dial_in.allowed true
cardea settings set studio meetings.record_audio true
cardea doctor
```

## The runs

Write down for each: passed or not, the time, and what was odd. Never write down a number, a digit string or what a real person said.

| | Do | It passes when |
|---|---|---|
| 1 | `cardea meetings join studio --notes`, with `<second number>,,0000000000#,,4815162342#` | The bridge logs `id`, `code`, `member` once each. Cardea says nothing before "The host has joined", then says who it is, that it takes notes and that the sound is recorded, and nothing cuts it off. |
| 2 | Let it stay the ten minutes | It is still there at the end. After about five minutes it says once more, in a pause, what it keeps. |
| 3 | Call the second number yourself, enter the digits and say its name | It answers, and only then. Your own words are in the transcript. |
| 4 | Look at the meeting's page after it has left (press Leave) | Every remark the bridge logged as `said` is in the transcript, the notes hold the order, the decision and the open question, the sound plays both voices and Cardea's, and Plivo's console holds **no** recording of the call. |
| 5 | Join again with a wrong passcode | It ends as `bad_target` within half a minute, and the call is over. |
| 6 | Join again, with the bridge started with `--host-after 600` | It waits `meetings.admit_wait_seconds`, leaves, and you get a message that it was not let in. |
| 7 | Join again; in Plivo's console, end Cardea's call | It is back within a minute, in the same meeting on the page. |
| 8 | Join again; kill the Cardea process, start it again | Plivo's console shows the first call ended before the second began, never both. One transcript, with the gap marked. |
| 9 | With `phone_calls_at_once` set to 1, join without `--last-call` | It is refused and says why. With `--last-call` it goes. |
| 10 | While it is in the meeting and the account is full, ring the receptionist from another phone | Write down what the caller hears (Plivo says: no ring, no connection), and that Cardea shows nothing of it. Then with one call free: the receptionist answers, cannot ring you, says that the line is full, takes a message, and you are told. |
| 11 | Say "stop recording" in the meeting | The sound is deleted, you are told, and nothing said after it is in the transcript. |

## Afterwards

Stop the bridge and the tunnel, take the second number off the application, delete the application and the file with the keys, and set `phone_calls_at_once` back. Put the result in `docs/live-checks.yaml` in the pull request that records the run. A phrase of the bridge that Cardea answered as if a person had said it belongs in `apps/receptionist/src/adapters/channel/phone-meeting/phrases.ts`.

A real meeting service comes after this: its prompts and its timing are its own.
