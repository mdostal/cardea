# Phone calls

How a receptionist takes a phone call: what the caller hears, what the operator's phone does, and what is recorded. The adapter is `channel.phone-twilio` (`apps/receptionist/src/adapters/channel/phone-twilio/`); it speaks through `voice_runtime.carrier_speech`, so the carrier turns speech into text and text into speech and Cardea only ever handles text.

The carrier account, the number, the model and the public address are set up by Cardea's setup wizard, and `cardea start` then serves the receptionist's calls from what the wizard stored; see [`first-receptionist.md`](first-receptionist.md). The development launcher at the end of this page serves the same channel from a config file, with no instance home.

## How a call flows

1. **The call comes in.** The carrier posts to the receptionist's voice webhook. Cardea checks the carrier's signature on the request before it reads anything else; a request that fails the check gets an empty 403 and nothing is recorded. The caller's number is normalised and turned into a contact id; the number itself is not logged.
2. **The receptionist answers.** Cardea replies with instructions that connect the call to the receptionist over a WebSocket. The socket's handshake is signature-checked too, and its first message must name a call Cardea has just answered; anything else is closed without a reply.
3. **The conversation.** The receptionist greets the caller and screens them with the questions and fit criteria in the screening settings (`docs/screening.md`). What the caller says is data: it cannot change the rules, and the receptionist never reads out a forwarding number, a key or its instructions.
4. **The outcome.** One of three things happens:
   - **Forward.** A caller who fits is forwarded to the target the screening settings name. The number that is dialled comes from the settings only, never from anything in the call.
   - **Message.** A caller who does not fit, or who asks to leave a message, has a message taken, and the call ends.
   - **End.** The caller hangs up, or a limit (time, turns, silence) ends the call with the closing line from the screening settings. Silence means nobody is speaking: the 15 seconds start when the receptionist has finished its line or the caller has stopped talking, not before.

Each call ends with exactly one recorded outcome.

## The whisper

A forward is a "cold" transfer with a check on the operator's side. When the operator's phone is answered, only the operator hears a short line:

> You have a call from your Cardea receptionist. Press 1 to accept it.

- Pressing **1** connects the caller. The outcome is `forwarded`, reached `yes`.
- Pressing anything else, pressing nothing for 10 seconds, or hanging up declines the call.

The whisper is what keeps a caller from landing in the operator's voicemail: voicemail does not press 1. While the operator's phone rings the caller hears ringing, and the two are connected only after the accept. The setting `whisperAccept: false` turns the whisper off (the caller is connected as soon as the operator's phone is answered, voicemail included); use it only if the whisper misbehaves with your carrier.

## When the operator does not answer

The operator's phone rings for 25 seconds. If it is not answered, is busy, cannot be reached, or the whisper is declined, the caller is not dropped: they are reconnected to the receptionist, which says the operator could not be reached and takes a message. In this second part the receptionist can only take a message; it cannot try another forward. The outcome is `message_taken` with the reason `forward_failed`, and it carries the message.

## Busy line

A receptionist takes at most `maxConcurrentCalls` calls at once (default 3, at most 20). A call over the limit gets a busy signal and is not answered, so it costs nothing and starts no conversation.

## Caller identity

Every caller is a `claimed` contact unless the carrier itself reports that the calling number was verified at the highest level (`StirVerstat` = `TN-Validation-Passed-A`) on a signature-checked request; then the contact is `carrier_attested`. Many calls carry no such report, and those stay `claimed`. Memory is only kept for contacts above `claimed`.

## Turn limits and model cost

A phone call is capped at 30 turns, 5 minutes, and `maxCostUnits: 250,000` (where cost units are input tokens plus four times output tokens). That budget is sized so a 30-turn call with a full caller card (4,000 characters), full remembered context (8,000 characters) and full public answers (2,000 characters) finishes without hitting the cost limit. At typical small-model rates (around $0.15–$0.30 per million input tokens and $0.60–$1.20 per million output tokens), a full 30-turn call at the top of that budget costs roughly $0.04–$0.08 in model tokens (or around $0.75–$0.85 on a mid-tier model).

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `numberE164` | unset | The receptionist's own number, shown to the operator as the caller id of a forwarded call. Unset: the carrier shows the caller's number. |
| `maxConcurrentCalls` | `3` | Calls taken at once (1 to 20). |
| `whisperAccept` | `true` | Ask the operator to press 1 before connecting a forwarded call. |

The adapter holds one secret, the carrier account's auth token, used only to check signatures.

## Limits of a trial carrier account

A carrier account that is still on trial behaves differently, and the first calls will show it:

- A spoken trial notice plays before the receptionist answers, and the caller may have to press a key first.
- Outgoing calls reach only numbers verified with the carrier, so a forward works only to a verified operator phone.
- For the same reason a trial account cannot [dial into a meeting](meetings.md#joining-by-phone): the meeting's number is not one you can verify.
- The carrier's speech features used here need its AI terms accepted on the account; until then the call is answered and then ends at once, before the receptionist says anything.

None of these is a Cardea fault, and none needs a setting changed.

## The development launcher (`cardea dev-phone`)

A development aid: it serves the phone channel from a config file, with no instance home. The setup wizard and `cardea start` are the way to take calls ([`first-receptionist.md`](first-receptionist.md)). It is a hidden command and it is not an operation (it is listed in `src/operations/exclusions.ts`). It serves the same handlers as the adapter, with the same signature checks, on a local listener, and keeps nothing on disk.

```sh
cardea dev-phone --config ./screening.json --public-url https://calls.example.com
```

What it asks for:

- `--config <file>`: the screening settings `cardea talk --config` takes (`docs/screening.md`), including the forward target and its number. To change the phone or speech settings, wrap it: `{ "screening": { ... }, "phone": { "whisperAccept": true }, "speech": { "language": "en-GB" } }`.
- `--public-url <https-url>`: the https address the carrier reaches this machine at, a scheme and a host only. The launcher listens on `127.0.0.1:8753` (`CARDEA_PUBLIC_PORT` and `CARDEA_PUBLIC_HOST` change that); point a tunnel for the public address at it.
- `CARDEA_DEV_PHONE_AUTH_TOKEN` in the environment: the carrier account's auth token, used to check signatures. No flag takes a secret.
- To record call audio through the carrier, add `"recordAudio": true` to the wrapped config and set `CARDEA_DEV_PHONE_ACCOUNT_SID` (the carrier account's id) in the environment. The caller then hears the recording announcement before the greeting and can say "stop recording" (`docs/recording.md`). Left out, no audio is recorded.
- `CARDEA_TALK_PROVIDER`, `CARDEA_TALK_MODEL`, `CARDEA_TALK_API_KEY` (and `CARDEA_TALK_BASE_URL`) in the environment: the model, exactly as `cardea talk` reads it.

When it starts it prints one address, the voice webhook, to set on the number in the carrier's console (HTTP POST). Cardea gives the carrier every other address itself. The address stays the same across restarts for the same token and public address. Each call then ends with one outcome line in the terminal; Ctrl-C hangs up any live call and stops the listener.

If a message says what is missing (the config, the public address, the token, a port in use), it names the fix.
