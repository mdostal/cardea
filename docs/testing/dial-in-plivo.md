# Live check: joining a meeting by phone on a Plivo line

The run sheet of the live check `meeting-dial-in-plivo` in [live-checks.yaml](../live-checks.yaml) (PANT-4256). It uses a conference bridge of your own, so nobody else's meeting is needed. **Nobody has recorded a run yet**: until then joining by phone on Plivo is not proven live.

The first run alone takes about ten minutes and shows the essentials. All that fits an account of two calls takes about an hour. It costs a few phone calls, the model, the listener and the voice.

## Read this first: it takes your phone lines

**Both sides of the test meeting are calls on your Plivo account.** The receptionist calls out, the bridge's number is called, and both are billed. On an account that holds two calls that is all of them: while a run is up, **everybody else who rings any number on that account is turned away**, with no ring and no message, on every receptionist and every other product that uses the account. So:

- Choose a quiet hour, and only start when every line on the account is idle. The bridge says at its start how many calls are up; it has to be 0.
- Do not start a run when somebody is about to ring you.
- Stop when a real caller matters more: `Ctrl+C` on the bridge, then end the calls that are left in the Plivo console.

| Runs | Calls the account must hold | With two calls |
|---|---|---|
| 1 to 8 | two | Do them |
| 9 and 10 | **three** | **Skip them** and record them as not run |
| 11 | two, and an install that takes no real calls | Skip it unless you have such an install |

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

**Write these down first. You put them back at the end.**

| What | Where to read it | It was |
|---|---|---|
| The application of the **second** number, the one you lend to the bridge | Plivo console, Phone Numbers, that number | |
| `phone_calls_at_once` | `cardea settings install show` | |
| `meetings.dial_in.allowed` | `cardea settings show studio` | |
| `meetings.record_audio` | `cardea settings show studio` | |

You need:

- A receptionist with a Plivo number, and a second Plivo number for the bridge that nobody rings.
- The number of calls your account holds at once: in Plivo, Organization settings, Account limits.
- An https address that reaches port 8799 of the computer the bridge runs on, for example a temporary Cloudflare tunnel.
- A file with the Plivo auth id on the first line and the auth token on the second, readable by you only. Delete it afterwards.

**This ends calls in progress**, a real caller's too: each of these settings builds the phone line anew. Run `--calls` first; it must say 0. Do all of them one after the other, before anybody rings.

```sh
node scripts/live/dial-in-bridge.mjs --calls --auth <the file>
```

```sh
cardea settings install set phone_calls_at_once <the number your account holds>
cardea settings set studio meetings.dial_in.allowed true
cardea settings set studio meetings.record_audio true
cardea doctor
```

Start the bridge for the first run, with the name your receptionist listens to:

```sh
node scripts/live/dial-in-bridge.mjs --base https://<the address> --auth <the file> \
  --host-after 20 --name "<its name>" --minutes 7 --stop-at 6
```

It prints an answer address, the digits, and how many calls are up. In Plivo, make an application with that answer address (POST) and put the second number on it. **The address is new at every start of the bridge**, so change it in the application each time.

## The runs that fit two calls

Write down for each: passed or not, the time, and what was odd. Never write down a number, a digit string or what a real person said.

Every run is `cardea meetings join studio --notes`, with `<second number>,,0000000000#,,4815162342#`. The bridge's own voices call the receptionist by its name, ask to stop recording and say that the host has ended the meeting, so you ring nobody and no third call is needed.

**Run 1 is the one that counts.** If there is time for one only, do this one.

| | Bridge, and what you do | It passes when |
|---|---|---|
| 1 | As started above. Only watch, for about eight minutes. | **Joins, digits**: the bridge logs `id`, `code` and `member` once each. **Opening**: Cardea says nothing before "The host has joined", then who it is, that it takes notes and that the sound is recorded, and nothing cuts it off. **Name**: it answers both times the log says `its name said`, and at no other time. **Stop recording**: after `the request to stop recording said` the sound is gone from the meeting's page and you are told. **Leaving**: after `the end said` it leaves by itself; the log says `whoever came in has left` or goes straight to the count, not `it is still in`. **Nothing left up**: the last line says 0 calls. **Notes**: every remark before the request is in the transcript, nothing after it is (the green curtain is not), and the notes hold the order, the decision and the open question. |
| 2 | `--host-after 20 --name "<its name>" --minutes 12`. Press **Leave** after ten minutes. | It is still there after ten minutes. After about five it says once more, in a pause, what it keeps. After Leave its call is over. Every remark logged as `said` is in the transcript, the sound plays both voices and Cardea's, and Plivo's console holds **no** recording of the call. |
| 3 | Any. Join with a wrong passcode. | The bridge refuses it. Cardea says nothing to the machine, ends as `bad_target` within a minute, and the call is over. |
| 4 | `--host-after 600` | It waits `meetings.admit_wait_seconds`, leaves, and you get a message that it was not let in. |
| 5 | `--minutes 12`. When it is in, end Cardea's call in Plivo's console. | It is back within a minute, in the same meeting on the page. |
| 6 | `--minutes 12 --quiet-from 0`. When it is in, end Cardea's call in Plivo's console. | It dials again, hears nobody, and leaves after about three minutes. |
| 7 | Run `--calls` first, it must say 0: a settings change ends calls in progress. `cardea settings install set phone_calls_at_once 1`, then join without `--last-call`. The bridge: `--minutes 5` | It is refused and says why, and nothing is dialled. With `--last-call` it goes. Then **Leave**, run `--calls` until it says 0, and only then set the number back to what your account holds. |
| 8 | Only when the account holds exactly two. `--minutes 5`. When it is in, ring the receptionist from another phone. | Write down what the caller hears (Plivo says: no ring, no connection), and that Cardea shows nothing of it. |

The remarks are numbered. A number is missing where a voice called the receptionist by its name or asked to stop recording; the log shows which.

## The runs that need three calls

With an account of two calls these cannot be done: skip them and write "not run, two calls". Do not raise `phone_calls_at_once` above what the account holds to get past that.

| | Do | It passes when |
|---|---|---|
| 9 | `--minutes 12`. Call the second number yourself, enter the digits and say the receptionist's name. | It answers, and only then. Your own words are in the transcript. |
| 10 | `--minutes 12`. When it is in, ring the receptionist from another phone and ask to be put through. | It answers, cannot ring you, says that the line is full and takes a message, and you are told. |

## Killing Cardea: only where no real calls come in

**Never do this on an install that answers real callers.** Whoever is on the phone is cut off, and nobody is answered until it runs again.

| | Do | It passes when |
|---|---|---|
| 11 | `--minutes 12`. When it is in, kill the Cardea process and start it again. | Plivo's console shows the first call ended before the second began, never both. One transcript, with the gap marked. |

## Afterwards

In this order:

1. Stop the bridge. Check that nothing is left up: it has to say 0. If it does not, end the calls in the Plivo console.

   ```sh
   node scripts/live/dial-in-bridge.mjs --calls --auth <the file>
   ```

2. **Put the second number back on the application you wrote down**, then delete the test application.
3. Put the three settings back to what you wrote down. One that was not chosen before is set to `false`: nothing is called and no sound is kept, as before (the Meetings page then no longer asks about the sound). **This ends calls in progress**, a real caller's too: run `--calls` as in step 1 again first; it must say 0.

   ```sh
   cardea settings install set phone_calls_at_once <what it was>
   cardea settings set studio meetings.dial_in.allowed <what it was>
   cardea settings set studio meetings.record_audio <what it was>
   ```

4. Ring your receptionist's own number once: it answers.
5. Stop the tunnel and delete the file with the keys.

Put the result in `docs/live-checks.yaml` in the pull request that records the run, with the runs that were skipped and why. Only a run that shows all of the criterion makes it `passed`; the story stays open until then. A phrase of the bridge that Cardea answered as if a person had said it belongs in `apps/receptionist/src/adapters/channel/phone-meeting/phrases.ts`.

A real meeting service comes after this: its prompts and its timing are its own.
