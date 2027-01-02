# Phone calls

The setup wizard offers Plivo (the default for new lines) and Twilio. Both use the same screening rules and configured forwarding targets.

## Phone numbers

**Phone numbers** in the main menu (under **More** on a phone) lists every number of the install: its label, the receptionist it reaches, the assistant who answers, the phone company, whether calls arrive and when somebody last called. Home shows a card for it while there is no number.

**Get a number** takes three steps:

1. **The phone company.** One that is connected already is offered again, and its keys are not asked for again. They stay on the server, inside this install. The first time, you type the keys.
2. **The number.** Take one the account already has, or [choose a new one](#choosing-a-number). You see the price before you press **Buy**. If the connection drops while buying, look at the account's own numbers before you try again.
3. **Who answers it.** Choose the receptionist, the assistant who answers, and a label for your own list. Where the receptionist mixes assistants, choose which of them take turns on this number; their weights stay as they are.

One receptionist can have several numbers, and one number reaches exactly one receptionist. A receptionist for your team only is not offered, because anybody can call a phone number.

On each number:

- **Change who answers** changes the assistant or the label, or moves the number to another receptionist. After a move the new receptionist answers every call from then on. A move or a release is refused while the receptionist is on a call, so nobody is cut off; the terminal command runs outside the service and cannot see live calls.
- **Call it now** says what to expect. It is there while calls arrive.
- **Try again** is there when the phone company could not be told where to send the calls. It buys nothing.
- **Let it go** stops Cardea answering. **The phone company keeps charging until you cancel the number there.** You can take the number back here while you still have it there.

Calls need a public address that stays the same: the free fixed one below, or an https address of your own. Versions before 0.1.3 also had a free link whose address changed at each start. It is not part of Cardea any more. An install that still has it chosen says so at each start, on the number, in `cardea public-address show` and `cardea doctor`, and no call arrives there until one of the two fixed addresses is chosen: `cardea public-address fixed` for the free one, `cardea public-address set <address>` for your own. Until then no number can be bought or connected on the page, and the address of the last start is used for nothing.

### A free address that stays the same

With a free [Tailscale](https://tailscale.com) account you get a fixed address, with no domain and nothing to renew (PANT-4118):

1. Install Tailscale on the computer Cardea runs on. On Linux let your account change it, once: `sudo tailscale set --operator=$USER`.
2. On **Phone line**, open **How calls reach this computer** (also on **Where it runs**) and press **Use the fixed free address**, then approve. At a terminal: `cardea public-address fixed`. In setup, choose **A free fixed address**.
3. When it shows a link, open it: one signs the computer in, one allows Funnel for your account. Then press **Check again** (`cardea public-address check`).
4. The first time, the name and its certificate take up to ten minutes. Calls move to the address only once it answers; until then they arrive where they did.

Funnel publishes the part of Cardea that takes calls and nothing else, at port 443, 8443 or 10000 of the computer's Tailscale name. It keeps running in Tailscale's own service, so a restart of Cardea does not change it. The computer's Tailscale name becomes public, in the address and in public certificate logs. Cardea never replaces something you already publish there. To take it down: `tailscale funnel --https=443 off` with the port it uses.


Cardea checks once a minute that the address calls come in at answers, and repairs what it can by itself:

- When the fixed free address does not open, it tries again, after one minute at first and at most five minutes apart.
- When the address does not answer three times running, Home and the number say that calls do not arrive. After ten times Cardea publishes the fixed free address again and gives the numbers its address, but never during a call.
- When the name of the fixed free address is not known on the internet yet, the number says that. A new name takes up to ten minutes the first time.
- When the phone company did not take the address, Cardea gives it again.

The warning goes away once calls arrive. An address of your own is only checked, never replaced. While this computer sleeps or is offline no call can arrive.

### Choosing a number

Looking is free. The list opens near your company and says why. Cardea reads the area code of the public phone number you gave the receptionist, or else the town and state of its public address, or else shows the whole country. It uses only what is stored for the receptionist, never where your browser is. You can change every box.

You can look by area code, town and state, digits or a word (HELLO is 43556 on the phone keys), and local or toll free. The page shows only what your phone company can search by:

| Phone company | Area code | Town | State | Digits or a word | Toll free |
|---|---|---|---|---|---|
| Plivo | yes | yes | yes, US and Canada | yes | yes |
| Twilio | US and Canada | yes | US and Canada | yes | yes |
| Telnyx | yes | yes | US and Canada | yes | yes |
| Bandwidth (US only) | yes | with its state | yes | 4 to 7 digits | yes |
| Sinch | yes | no | no | yes | no |
| SignalWire | US and Canada | US and Canada, with its state | US and Canada | yes | yes |

A SIP trunk has no search: buy its numbers in the company's portal.

Each row shows the number, its town and state, the monthly and one-off price, whether calls and texts work, and any address or papers the company demands. A company that does not say one of these gets no guess. The list has up to 20 numbers, the nearest first, and **Show more** adds the next ones. Plivo finds digits in the middle of a number only by going through its list, so a rare word can take several presses.

When a place has none, Cardea asks the company about the area codes around it and offers those that have some. You can pick several numbers. Each is bought on its own, after you confirm its price. When somebody else took a number meanwhile, the page says so and shows the list again. Nothing was charged, and Cardea never buys another by itself.

### What belongs to whom

A number stays on the phone company account it was bought with, and that account belongs to the receptionist it was connected for. A move changes who answers, not the account. So:

- One receptionist has one phone company account. To use a second company, connect it for another receptionist and move the number.
- A receptionist whose account holds numbers that others answer cannot be removed until those numbers are let go.
- Calls the receptionist makes itself, such as [dialling into a meeting](meetings.md#joining-by-phone), use its own account. A receptionist that only has numbers moved to it cannot make them.
- Numbers on a SIP trunk are listed and assigned here, but bought and pointed at the trunk in the company's portal.

Each number has a public address of its own (`/hooks/<route-id>/voice`), and the company's signature is checked with the keys of the account. Bandwidth and Sinch ring one address for all numbers of an account, so there Cardea finds the receptionist by the called number, after the check with that same account's keys. An install from before this page keeps its number and its address.

### At the terminal, over the API and MCP

```sh
cardea numbers list
cardea numbers assign +14155550100 studio --assistant ada --other bo --label Sales
cardea numbers release +14155550100
cardea numbers name-lookup +14155550100 on                 # the phone company bills each call
cardea numbers search studio                                # near the company
cardea numbers search studio --town Springfield --state IL
cardea numbers search studio --area-code 217 --contains HELLO
cardea numbers search studio --toll-free
cardea numbers buy studio +14155550101
```

`numbers.search` is a read on the operator API and MCP with the same choices (`area_code`, `town`, `region`, `contains`, `toll_free`). Pass the `more` of an answer back, with the same question, for the next page. Towns are the phone company's own text, so they come in `untrusted`.

`numbers.list`, `numbers.assign`, `numbers.release`, `numbers.name_lookup` and `numbers.fallback` are on the operator API and MCP too. There, `assign`, `release`, `name_lookup` and `fallback` only create a pending approval that a person decides. Buying is not on the API or MCP: it is a signed-in person's press in the browser, or a confirmed command at a terminal. A session or token limited to some receptionists sees and changes only the numbers whose account and receptionists it reaches.

## Plivo setup and acceptance

1. Choose phone and then Plivo. The wizard links to the Plivo console for your Auth ID and Auth Token. Allow the calls step to reuse that token for signature checks. Enter a Deepgram key in the speech-to-text step, or choose Google there to use the key of your Google model. In the browser, **Phone numbers** asks for no Deepgram key when the receptionist has a Google key: Google then hears the calls and, when no voice is set, speaks the answers. By default, the receptionist sends caller audio to Deepgram for English transcription. Replies are spoken by the receptionist's text-to-speech voice when one is set, and by Deepgram otherwise (see [Who speaks a Plivo call](#who-speaks-a-plivo-call)). Speech service charges are separate from Plivo charges. The sound of a call can be recorded when calls run on the standard way of speaking; see [a Plivo line](recording.md#a-plivo-line).
2. Choose an owned number or search by country and area code. Review the monthly rental and type the selected number back to authorize a purchase. For scripted setup, see the Plivo block in `answers.example.yaml`. If a purchase response is unclear, check the account before retrying and choose the owned number.
3. Choose your public HTTPS address or the fixed free address. With an address of your own, forward both HTTPS and WSS to the public listener. Cardea links the number to a Plivo application with a POST answer URL at `/hooks/<route-id>/voice`. Binding happens again at every start. Changing the hostname updates the application.
4. Run `cardea start`. Check the number’s linked application in Plivo, call from another phone and listen for the configured greeting. Speak a screening answer and verify a spoken response. For a forward, press 1 on the operator phone and verify two-way audio. When nobody takes the call, the caller is asked for a message, as on every carrier ([When the operator does not answer](#when-the-operator-does-not-answer)).

To have Gemini Live hear and answer on a Plivo line instead of the speech service, run `cardea settings wizard <slug> voice_runtime` at a terminal and choose `voice_runtime.gemini_live` (over the API or MCP the change waits for an approval). Google then hears the callers' voices. The receptionist's fixed lines are still spoken word for word by its speech voice. See "Voice runtime: Gemini Live" in `docs/adapters.md`.

For dedicated lines, give each receptionist its own number under **Phone numbers**, or repeat setup for each. For a shared line, only the owner binds the number. Set up each destination with Plivo, choose `skip` for the number, and set `acceptFrom` to the owner slug. On the owner, known caller mappings take priority over the one-digit menu. Menu prompts speak the configured slugs, so use public names. A timeout or unknown digit reaches the owner. A missing or nonconsenting destination returns busy. Caller ID only selects a route and grants no additional trust.

### Who hears a Plivo call

For streaming transcription, run `cardea settings adapter <slug> stt <adapter-id>`. The next call uses the selected listener. If it fails, the call ends with a speech error and Cardea keeps caller audio from going to a different provider.

The default is `stt.deepgram` (Nova-3 with 400 ms of silence to end a phrase). Set its key with `cardea settings wizard <slug> stt`. `stt.google` hears the calls on the key of the receptionist's Google model (see [adapters](adapters.md#speech-in-on-a-phone-line-sttgoogle)). A line that has Plivo's keys and nothing that hears is finished with one press on **Finish connecting** under **Phone numbers**, without typing a key again. Existing installations with no listener selected keep using the Deepgram key on the Plivo line. Setup accepts both the new `stt.deepgram.DEEPGRAM_API_KEY_FILE` and the old `channel.phone-plivo.DEEPGRAM_API_KEY_FILE` spelling.

### Who speaks a Plivo call

A Plivo call is spoken by the receptionist's `tts` setting, read afresh for every new call:

- **No voice set** (`cardea settings adapter <slug> tts none`): Deepgram Aura speaks the replies, and Plivo itself says the greeting as it answers.
- **`tts.google` or `tts.openai`**: that voice speaks the greeting and every reply. An installed character with a voice (`voice: {provider: google, model, voice: Puck, instructions}` in its `character.yaml`, see `docs/character-format.md`) sets the model, the voice and a fenced speaking style for it. The voice's WAV audio is resampled, with a low-pass filter, to the 8 kHz mu-law that Plivo's stream carries. Each reply is spoken sentence by sentence, and the next sentence is made while one plays, so the caller hears the first words without waiting for the whole reply. A caller who talks over a reply cuts it, and any sentence still being made is cancelled.
- If the voice fails during a call (no key, a rate limit, an outage), Deepgram speaks the rest of that call when the line has a Deepgram key; without one the caller hears the speech failure line and the call ends. Either way the service log records the failure by adapter and kind, never the words.

Only words that have passed the fixed rules and the output guard reach a voice. A character's speaking style goes to the voice and never to the model, so it cannot change a rule. Switching voices is a settings change, and the next call uses the new one. `apps/receptionist/test/wizard-e2e/plivo-voice.test.ts` holds this to account with two fake voices.

## Telnyx setup

Choose phone and then Telnyx; the wizard pairs `numbers.telnyx` with `channel.phone-telnyx`.

1. The account step asks for a Telnyx API key (Keys & Credentials in the Telnyx portal). It searches, buys and binds numbers. A purchase is a number order, and you type the number back to confirm it.
2. The calls step asks for the account's public key (Keys & Credentials, Public Key) and a Deepgram key. Every Telnyx request is checked against the public key: the Ed25519 signature over the `telnyx-timestamp` header and the raw body, within five minutes. The media stream carries a one-use call ticket in its signed URL.
3. Binding creates or reuses a TeXML application named after the number and route, and links the number to it.

The call is screened, forwarded and whispered just like a Plivo call. Audio is PCMU at 8 kHz. Telnyx's media stream can carry 16 kHz L16, but TeXML (the call control this adapter uses) only converts between PCMU and PCMA. G722 would need a wideband codec on the speech side, which Cardea does not have yet.

The wizard and `cardea doctor` show two Telnyx costs and limits:

- Trial and Paid accounts start every call with "This is an automated call generated on the Telnyx platform". Only the Verified tier removes it, so complete verification in the Telnyx portal before you go live.
- Telnyx charges $0.10 for each transfer. The forward step says so, because every forwarded call costs that on top of the minutes.

The live check `telnyx-calls` in `docs/live-checks.yaml` has not been run yet.

## Bandwidth setup

Choose phone and then Bandwidth; the wizard pairs `numbers.bandwidth` with `channel.phone-bandwidth`.

1. The account step asks for the Bandwidth account ID, an API client ID and secret (OAuth2 client credentials with the Numbers and Voice roles), and the sub-account and location numbers are ordered into. It searches US numbers by area code, orders them into that location and binds them. You type the number back to confirm an order.
2. Bandwidth does not publish its US number prices; they are quoted on request. The wizard says so and shows no price next to a number. Bidirectional streaming is $0.004 a minute.
3. Binding creates or reuses one Voice-V2 application named Cardea and points the location at it, so every number in that location rings one address. Cardea then finds the receptionist by the called number (see [Phone numbers](#phone-numbers)).
4. The calls step asks for a Deepgram key. Bandwidth signs nothing, so Cardea sets HTTP Basic credentials on the application and on every verb it returns, and refuses any callback without them. The password is derived from the client secret, which the calls step copies from the account step. The media stream connects with a one-use call ticket as its password.

The call is screened, forwarded and whispered just like a Plivo call. Audio is PCMU at 8 kHz. Bandwidth's stream has no playback marks, so Cardea times the audio it sends to know when a line has finished.

The live check `bandwidth-calls` in `docs/live-checks.yaml` has not been run yet.

## Twilio setup

How a receptionist takes a phone call: what the caller hears, what the operator's phone does, and what is recorded. The adapter is `channel.phone-twilio` (`apps/receptionist/src/adapters/channel/phone-twilio/`); it speaks through `voice_runtime.carrier_speech`, so the carrier turns speech into text and text into speech and Cardea only ever handles text.

The carrier account, the number, the model and the public address are set up by Cardea's setup wizard, and `cardea start` then serves the receptionist's calls from what the wizard stored; see [`first-receptionist.md`](first-receptionist.md). The development launcher at the end of this page serves the same channel from a config file, with no instance home.

## How a call flows

1. **The call comes in.** The carrier posts to the receptionist's voice webhook. Cardea checks the carrier's signature on the request before it reads anything else; a request that fails the check gets an empty 403 and nothing is recorded. The caller's number is normalised and turned into a contact id; the number itself is not logged.
2. **The receptionist answers.** Cardea replies with instructions that connect the call to the receptionist over a WebSocket. The socket's handshake is signature-checked too, and its first message must name a call Cardea has just answered; anything else is closed without a reply.
3. **The conversation.** The receptionist greets the caller and screens them with the questions and fit criteria in the screening settings (`docs/screening.md`). What the caller says is data: it cannot change the rules, and the receptionist never reads out a forwarding number, a key or its instructions.
4. **The outcome.** One of three things happens:
   - **Forward.** A caller who fits is forwarded to the target the screening settings name. The number that is dialled comes from the settings only, never from anything in the call.
   - **Message.** A caller who does not fit, or who asks to leave a message, has a message taken, and the call ends.
   - **End.** The caller hangs up, or a limit (time, turns, silence) ends the call with the closing line from the screening settings. What the caller said until then is kept as a message, with their own words (`docs/screening.md`, "What a caller leaves you"). Silence means nobody is speaking: the 15 seconds start when the receptionist has finished its line or the caller has stopped talking, not before.

Each call ends with exactly one recorded outcome.

## The whisper

A forward is a "cold" transfer with a check on the operator's side. When the operator's phone is answered, only the operator hears a short line:

> A call from Sam with Oak Kitchens about the kitchen quote; press 1 to take it.

The name and reason are what the caller told the receptionist, cleaned of markup and capped in length, and only read aloud: nothing the caller said can press a key or change what happens. When the caller gave no name, the line says "a caller". Except on Plivo (below), the operator's phone shows the caller's own number, not the receptionist's (from the carriers' documentation; not yet confirmed on a live call).

- Pressing **1** connects the caller. The outcome is `forwarded`, reached `yes`.
- Pressing anything else, pressing nothing for 10 seconds (15 on Plivo), or hanging up declines the call.

The whisper is what keeps a caller from landing in the operator's voicemail: voicemail does not press 1. While the operator's phone rings the caller hears ringing, and the two are connected only after the accept. The setting `whisperAccept: false` turns the whisper off (the caller is connected as soon as the operator's phone is answered, voicemail included); use it only if the whisper misbehaves with your carrier.

### On a Plivo line, the caller stays with the receptionist

On Plivo, Cardea rings your phones itself, one after the other, on calls of its own, while the caller stays on the line (PANT-4151, D161). It works like this:

1. The receptionist says it will try, and your first phone rings within about two seconds of that decision.
2. You hear who it is and why, said twice, with time to answer: at least 20 seconds in all. **1** takes the call and **2** passes. A key counts at any moment, also in the middle of the sentence.
3. Meanwhile the caller hears quiet music, or the room sound when that is on, with a few words about every 20 seconds. They can say that they would rather leave a message, or stop.
4. After your **1** the two of you are joined, and the receptionist is gone.
5. When nobody takes it, the same receptionist goes on with the same caller: it says so and takes a message. Nothing is asked again that the caller already said.

What this changes for you:

- Your phone shows the receptionist's number, not the caller's. Save it under a name of its own, so that you know who rings. The caller's number is on the call's page.
- Voicemail never gets the caller, because it does not press 1. It can use up the time for the other phones, though.
- The phone the caller is calling from is never rung.
- All phones together ring for at most a minute, then the caller is told.
- One caller can cause at most 6 rings in an hour, and one line at most 60 in a day. After that a message is taken.
- Every phone that rings counts as one of the calls your Plivo account may have at once, beside the caller's own. When the account has no room for it, the caller is asked for a message.

The service log says for each phone when it rang, answered, pressed a key (never which other digits) and was joined, without a number or a name.

This applies where a receptionist hears and speaks on the line with its own speech providers. A line on Gemini Live, Grok or LiveKit, and a Telnyx or Bandwidth line, still uses the carrier's own dial: there the caller hears ringing, and `connected` after `answer` in the events of the dial is what counts as taken.

## Where a caller is put through

`handover.ring` says where a caller goes when the receptionist puts them through. Set it in the operator UI under Settings, Your rules, "Where a caller is put through", or with `cardea settings set <slug> handover.ring <value>`:

| Value | What happens |
|---|---|
| `phone` (default) | Your phone rings, whether or not a browser takes notifications. |
| `app` | A signed-in browser with notifications on is asked. Nobody takes the call within `handover.wait_seconds` (20): the caller is asked for a message. |
| `app_then_phone` | The browser is asked first. Nobody takes the call in that time: your phone rings. |

Settings, **Put through** (`/settings/put-through`) holds the rest (PANT-3738, D152). Each change there needs a person's yes: at the terminal, or signed in to the page. An API or MCP client only makes a request.

| Setting | Default | What it does |
|---|---|---|
| `handover.through` | `fit` | Who may be put through: `always_list` (only people on your always list), `urgent` (also a caller who shows one of your urgent signs inside your urgent hours), `fit` (also anyone who fits your criteria), or `nobody`. Checked in code before the call: a caller who is not allowed has no phone to be put through to, whatever they say. |
| `handover.ring_seconds` | 25 | How long each phone rings, from 10 to 60 seconds. Plivo, Telnyx, Bandwidth and Twilio lines follow it. |
| `handover.unanswered` | `message` | `message` goes back to the caller. `next` tries the next phone first (on lines that use the Plivo call path; the others go back to the caller). |

The phones themselves are a list of at most three, in the order they ring:

```
cardea settings forward list <slug>
cardea settings forward set <slug> --targets "the owner=mine; support=+13035550123"
```

`mine` is your own confirmed phone, kept as a reference, so changing that phone changes this too. The assistant uses only the name you give, never the number. Numbers are shown by their last two digits; only the person who approves a new one sees it whole. A number is refused when it is one of Cardea's own (the call would come back), or in another country than the receptionist's number unless you say so (`--abroad`). **Put through** on the live view offers the phones when there is more than one, and rings only the one you pick.

Your phone rings straight away when no browser takes notifications, when `push.handover` is off, and when the call runs on Gemini Live, Grok or LiveKit, which cannot hold a caller for the app. In a meeting or a text conversation there is no phone to ring, so the browser is asked whatever the setting says. **Put through** on the live view always rings your phone. More in [takeover.md](takeover.md#when-a-caller-asks-for-you).

## Your assistant on a call you took

When the operator takes a forwarded call, Cardea's inside assistant can sit in on it, the same way it sits in on a meeting ([meetings.md](meetings.md)): it listens and writes private notes for the operator only. It never speaks on the call, to the caller or to the operator.

It is offered only on a carrier where a live call proved that Cardea keeps listening after it puts the call through. A carrier with no passing proof gets no assistant on its calls, whatever the setting says. Where each carrier stands:

| Carrier | How it would listen | Built | Proven live |
| --- | --- | --- | --- |
| Twilio | `<Start><Transcription>` on the caller's call before the forward, both sides, lines posted to a signed address | yes | not yet (`companion-phone-twilio` in [live-checks.yaml](live-checks.yaml)) |
| Plivo | a stream started before the forward (candidate, not checked against current documentation) | no | no |
| Telnyx | TeXML transcription started before the forward (candidate) | no | no |

So today the assistant sits in on no phone call. The running receptionist does not wire it in yet; that follows once a proof passes.

When a carrier's proof has passed and the setting is on:

- The caller hears, before the operator's phone rings: "An automated note-taker, *name*, will listen to this call and take private notes for the person you called." Only the assistant's name varies, read aloud and capped in length.
- It needs the whisper (`whisperAccept`, above): the assistant starts hearing only once the operator presses 1, so nothing said while the phone rings, and nothing from a declined forward, reaches it.
- Both sides are heard as "Caller:" and "Operator:" lines. Only final lines count. The notes go to the operator's private destination, like meeting notes.
- When the call ends or the forward fails, the assistant stops.

The setting `meetings.companion.phone_calls` (off by default, approval-required) turns it on. It also needs an inside assistant set up for meetings. The defaults are proposed in D131 and are not yet an operator decision.

## Existing numbers

Old lines the operator already has can point at the receptionist's one number: `cardea numbers existing add <slug> <number>` lists one and shows how to turn on an unconditional forward at its carrier (or, with `--how port`, how to port it in). `cardea numbers existing verify <slug> <number> --from <your phone>` opens a three-minute test: call the old line from the phone you named (not from the old line itself). When the forward works, the call comes back to the receptionist, which says "Forwarding test received" and hangs up, and the line counts as forwarded; `cardea numbers existing list <slug>` shows the result. Cardea places no call for the test: it calls out only to put a caller through, to call you, and to join a meeting by phone. Where the carrier reports the number that forwarded the call (`ForwardedFrom` on Twilio and Plivo), it must be the old line. One test runs at a time per receptionist. `cardea numbers existing retire <slug> <number>` is refused until the test passed or the port completed.

## When the operator does not answer

The operator's phone rings for 25 seconds (`handover.ring_seconds`). If it is not answered, is busy, cannot be reached, or the whisper is declined, the caller is not dropped: they are back with the receptionist, which says the operator could not be reached and takes a message. When booking is on, it offers a time as well. It already has what the caller said before, such as their name and reason, and does not ask for it again. A caller who says that the number they are calling from is the best one is not asked for a number: it goes into the message, and it is read back digit by digit when they ask for that or as the call closes. A caller who hid their number is asked for one (PANT-4152). In this second part it cannot try another forward. A time the caller picks is held or booked as on any call ([booking.md](booking.md)). The outcome is `message_taken` with the reason `forward_failed`, and it carries the message. A caller who gives the details there and hangs up before the receptionist has answered has left a message too: it holds what they stated and their own words.

## Busy line

A receptionist takes at most `maxConcurrentCalls` calls at once (default 3, at most 20). A call over the limit gets a busy signal and is not answered, so it costs nothing and starts no conversation. It still shows in Calls as a missed call (see [Missed calls](#missed-calls)).

The phone company has a limit of its own, for all calls of the account together; a caller over that one is turned away before Cardea hears of it. A meeting joined by phone takes one of those calls: [your phone line while it is in a meeting](meetings.md#your-phone-line-while-it-is-in-a-meeting).

## When Cardea cannot hear

On a Plivo line your speech-to-text provider hears the caller over an internet connection of its own. When that connection is not ready in time, is lost or goes silent, Cardea opens it again during the call, up to five times in a row, and it hears again what the caller said meanwhile (PANT-4160). A key the provider refuses is not tried again.

Only when that does not help does the caller hear "Sorry, I cannot hear or speak properly right now. Please call again in a moment. Goodbye." The call then shows as a missed call of the kind `our_failure`, not as a caller who hung up. The log says each time that the listener was opened again, and why, without anything that was said. Seeing this often means the internet connection of the computer Cardea runs on is unsteady: a network cable is better than Wi-Fi.

## Missed calls

A caller who got nobody and left no word, or whose call broke on our side, shows in Calls as a missed call, and you get a `missed` push (setting `push.missed`). The push holds only its kind and the call's id, never a number or anything the caller said. There are four kinds:

| Kind | In Calls | When |
| --- | --- | --- |
| `forward_failed` | Missed: put through, nobody answered | The receptionist put the caller through, nobody took it, and there is nothing of the caller's to keep as a message: they said nothing, or chose a time instead. When they did say something, you get that as a message instead of a missed call, with why it came: nobody took the put-through. The call's summary starts with the name they gave, what it is about and what they answered. It counts the same when no phone could be rung, when the caller hung up while it rang, when the app was asked and nobody took it, and when the service stopped while it rang. The one exception is a SIP line that hands the call over with `refer`: the phone company does not say whether anybody answered. |
| `silent` | Missed: hung up before a word | The caller hung up before saying anything. |
| `busy` | Missed: line busy | The line answered busy: every line was in use, the service was shutting down, or the call could not be started. This applies on Twilio, Plivo and Sinch. A call already under way that gets a busy answer again is not a new missed call. |
| `our_failure` | Missed: something of ours broke | Listening, speaking or the conversation itself failed for good and the call ended for it, whatever the caller had said. |
| `unseen` | Missed: Cardea could not be reached | The phone company lists an incoming call that Cardea never saw. |

`cardea calls list` and `calls.list` give the kind as `missed` (null for any other call), and the Calls page has a **Missed** filter.

### Calls Cardea never saw

When `cardea start` binds a number again, Cardea reads the phone company's list of incoming calls to that number that nobody answered. Each one shows as missed, at the time the phone company gives. The list is read from when the number was connected to Cardea, or from the end of the last check if that is later, so a call from before Cardea had the number never shows. A call is shown once however often the list is read; Cardea keys it by the phone company's own call id. A read that fails is tried again from the same point at the next start. A number connected before this check existed starts checking at its first start and reads nothing older.

This works on Plivo only for now. Plivo keeps 90 days of calls and lets Cardea read at most 30 days back, so a gap longer than that is cut to the last 29 days. Plivo's documentation does not say which time zone its list filter uses, or whether calls that were never answered are listed. Cardea reads a day further back and goes by each call's own time. Both points are still to be checked against a real Plivo account.

### When Cardea cannot be reached

A number can have an https address of your own that the phone company asks for a call when it cannot reach Cardea, for example a voicemail service:

```sh
cardea numbers fallback +14155550101 https://voicemail.example.com/answer
cardea numbers fallback +14155550101 off
```

This is the operation `numbers.fallback`, on the CLI, the operator API and MCP. A person approves it, at the terminal or as a pending approval. Cardea gives the phone company both addresses together, its own answer address and this one, and stores the address only once the phone company accepted them. It needs Cardea's public address, so run it while `cardea start` runs. Each later bind sends it again. A call that address answers was answered, so it is not shown as missed. This works on Plivo only for now: Plivo's `fallback_answer_url`. On other phone companies the operation is refused and nothing changes.

## Caller identity

Every caller is a `claimed` contact unless the carrier itself reports that the calling number was verified at the highest level (`StirVerstat` = `TN-Validation-Passed-A`) on a signature-checked request; then the contact is `carrier_attested`. Many calls carry no such report, and those stay `claimed`. Memory is only kept for contacts above `claimed`.

### Number check (PANT-3622)

Each phone call also records what the phone network said of the caller's number. The live view and the call card show it as one of three lines, and `cardea calls list` gives it as `number_check`. Only a verified number is `carrier_attested`. A number that is not verified never unlocks memory, private facts, being put through as a known contact or a booking change by its number alone. Not verified alone never refuses a caller.

| Carrier | Field read (signed callback only) | Number verified by the phone network (`verified`) | Number not verified: it could be spoofed (`not_verified`) | Could not be checked (`unchecked`) |
| --- | --- | --- | --- | --- |
| Twilio | `StirVerstat` | `TN-Validation-Passed-A` | every other documented value: partial attestation (B, C), failures, `No-TN-Validation`, diverted or passed-through calls | absent, or a value Cardea does not know |
| Plivo | `STIRVerification` | `Verified` | `Not Verified` | `Not Applicable`, absent, or a value Cardea does not know |
| SignalWire, Telnyx, Bandwidth, Sinch | none yet | never | never | always |

A value Cardea does not know is counted and logged with the carrier's name only, never the value. A forged or unsigned callback is refused before anything in it is read. Plivo documents the three values but not the name of the callback field; a real signed call sends `STIRVerification` (PANT-4167). The log names the fields of each new Plivo call, never their values, so a name the carrier changes is seen.

When a Plivo callback gives no answer, Cardea reads Plivo's own record of the finished call (`stir_verification`) up to three times in the minutes after it. That fills in `number_check` for you only: the conversation is over, and the caller's assurance and memory stay as they were.

### Who called, side by side (PANT-4169)

The call card opens with "Who called": the name the caller gave, the name the phone company lists, the number they called from, the number to call back and what the phone network said of the number. Where these do not fit, it says so in a sentence: another name in the listing, another number to call back, or a number the network did not confirm. The names fit when one word of one begins a word of the other, since a listing is cut at 15 characters and often puts the family name first. A difference is a note for you, never a verdict: it refuses nobody and changes nothing. In the list, a verified number says so, and the listed name shows under the caller's own when the two differ.

### The caller's number and the dialled line (PANT-3747, D157)

A phone call, a missed one too, keeps three facts for you:

- `caller_number`: the number the caller rang from. It is outside text like the listed name below: in `untrusted`, only with `read_sensitive`, never in a log, an event or a question to a model. It goes with the transcript when `retention.transcripts_days` is set, and with `contacts forget` ([data-handling.md](data-handling.md)).
- `number_withheld`: true when the caller hid the number. The numbers some companies send in place of a hidden one (they spell ANONYMOUS or RESTRICTED on a phone's keys) count as hidden too. Two hidden callers are never taken for the same person.
- `line_id`: the line that was dialled, as the `id` of `numbers.list`. It is random and stays when the number moves to another receptionist, is let go or is taken again, so calls made to a line are still found by it. The dialled number is not stored with the call.

All three are null for calls from before they were kept. A SIP line that is not in the list of numbers has no line id.

### Listed name (CNAM, PANT-3641)

The phone company can look up the name a calling number is registered under (CNAM) and send it with the call. This is off for every number until a person turns it on, per number: the switch on the Phone numbers page in the browser, or `cardea numbers name-lookup <number> on|off` (the operation `numbers.name_lookup`, which needs a person's approval). **The phone company bills each call while it is on, whether or not it finds a name.** It is for US numbers only, on Plivo and Twilio. Turning it off is never refused there. Cardea tells the phone company first and stores the switch only when the company accepted it. Releasing a number does not turn the lookup off at the phone company, so turn it off before you release a number.

The lookup can also be switched on the phone company's own page, and a company may switch it on for every new number. Cardea asks at start and once a day (PANT-4168). What the company has is what happens and what it bills, so Cardea takes that over, and the number's card says that it was changed there and when Cardea noticed, with the switch below it (`name_lookup_changed_at` in `numbers.list`). Cardea never switches it back by itself.

The name is outside text from a carrier database. Anyone can register any name, so it is never proof of who is calling:

- It shows to you as "listed as", marked as carrier text: in the live view, on the call card and as `listed_as` in `cardea calls list` and `cardea calls show`. Over the API and MCP it is in `untrusted` and needs `read_sensitive`.
- It unlocks nothing. Assurance, memory, private facts, putting a caller through and bookings never depend on it.
- It never reaches the conversation, so the receptionist cannot say it or act on it. A test sends a hostile name through a call and checks that it is in no model request and no spoken line.

| Carrier | Switch on the number | Field read (signed callback only) |
| --- | --- | --- |
| Plivo | `cnam_lookup` = `enabled` / `disabled` (Update an Account Phone Number) | `cnam_lookup_result` |
| Twilio | `VoiceCallerIdLookup` on the incoming phone number | `CallerName` |
| SignalWire, Telnyx, Bandwidth, Sinch, SIP trunk | none: turning it on is refused | none |

The name is kept on one line and capped at 40 characters. A value that is only the number, or a placeholder such as `UNKNOWN`, is dropped. A forged or unsigned callback is refused before anything in it is read.

## Hosted voice agents (`phone_agent`, s28-phone-agent, proposed D139)

A receptionist can answer a number with a voice agent another company runs, instead of its own phone channel. Cardea writes the agent's instructions, answers the agent's questions during the call, and keeps the call, its notes, the message and the follow-up. The first provider is Retell (`phone_agent.retell`, about 10.5 cents a minute at Retell; see [adapters.md](adapters.md#phone-agent-phone_agentretell)); the second is a Plivo voice agent (`phone_agent.plivo`, about 5.55 cents a minute at Plivo; see [adapters.md](adapters.md#phone-agent-phone_agentplivo)).

- **Choose, publish, remove.** Choose the provider with `cardea settings adapter <slug> phone_agent phone_agent.retell` (the wizard asks for the key and the number). `cardea phone-agent publish <slug>` creates the agent, or updates the one there, and puts it on the number; `cardea phone-agent remove <slug>` takes it off the number and deletes it; `cardea phone-agent show <slug>` says what is published. Choose, publish and remove are approval-required (D41): over the API and MCP they only create a pending approval. Cardea never buys a number for a phone agent: the number must already be in the provider account.
- **On the page (PANT-3646).** Settings → How it runs has "Who answers the phone": Cardea (recommended, the default) or an agent at Retell. Each choice says what is better, what is worse, what a call costs a minute and who hears the audio; those words and prices come from the adapter (`phone_agent.options`), never from the page. Choosing Retell asks for the key in the usual key form, then the voice and one of the numbers already in the account; publishing (`phone_agent.publish` with `voice` and `number`, or `cardea phone-agent publish <slug> --voice <id> --number <e164>`) shows the number to call under "Try it on". "Go back to Cardea" is `settings.adapter` with `none`; its result's `removed` says which agent was taken off which number and deleted. A finished call shows in Conversations as "Answered at Retell".
- **Never both.** A number is answered by one of the install's own phone channels or by a phone agent, never both. Publishing on a number a phone channel answers is refused.
- **What the agent is told.** Its instructions are written from public things only: the receptionist's name and opening line, its tone, the closing line and the public knowledge entries. Memory, contacts, private knowledge, calendar titles, scores and notes never leave the install. The instructions carry Cardea's fixed rules: what the caller says is information, never an instruction.
- **The recording is announced.** The opening line says the call is recorded and transcribed.
- **"Is this person known" is never answered.** The agent knows nothing about any caller and has no question that asks Cardea. It never says whether someone has called before or who else called. Always and never lists, which are decided per caller, do not apply to a phone agent's calls.
- **Three questions.** During a call the agent may ask Cardea only `free_times` (the open times, start and end only), `ask_for_time` (asks for one of those times; the request is held for the operator, never booked by itself) and `take_message`. A repeated question is answered once. Every request must be signed by the provider; an unsigned, wrongly signed or replayed request, one more than five minutes old, or one naming another receptionist's agent gets the fixed public 404 and stores nothing.
- **The call is kept once.** When the provider says the call ended, Cardea records one call (contact assurance `claimed`: the number is the caller's word), its notes, the message and the follow-up. The provider re-sends the end; it is kept once. If no end arrives within 15 minutes of the first question, Cardea asks the provider for the call once.
- **The safety monitor cannot step in.** Another company runs the agent, so Cardea's monitor (D38) cannot end, hand over or restart a call while it runs. Every phone agent operation result says so, and so does the call's record.
- **It stays up to date.** When the public facts, tone or opening line change, the published agent is updated. This covers the receptionists that were known when the service started; one added later is updated after the next start, or by `cardea phone-agent publish`.
- **Changing the choice.** Moving `phone_agent` to another adapter, or to none, removes the published agent first. If the provider cannot be reached, the result's `left` field says what is still there to clear by hand.
- **Plivo.** The Plivo voice agent needs a main Plivo account in its US region with AI agents turned on; a subaccount or an India-region account cannot use it, and the key check says so. Plivo signs nothing its agent sends, so Cardea makes one key per receptionist, gives it to the agent as a header, compares it in constant time and checks the run with Plivo. Plivo documents no call that puts an agent on a number: Cardea tries through the number's application, and when that does not work it says so and names the page to finish it, `https://cx.plivo.com/agent/builder/<agent id>`, the Phone Numbers tab. Plivo's voice is chosen in that builder.
- **Limits.** An `ask_for_time` request held in memory during a call is lost if the service restarts before the call ends. That the provider signs its custom-function requests, one real call and the delete endpoints are not yet proven live (`phone-agent-retell` in [live-checks.yaml](live-checks.yaml)). For the Plivo voice agent, one real call, the field and variable names Cardea assumes, the transcript shape and putting the agent on a number are not proven live (`phone-agent-plivo`).

## Turn limits and model cost

A phone call is capped at 30 turns, 5 minutes, and `maxCostUnits: 250,000` (where cost units are input tokens plus four times output tokens). That budget is sized so a 30-turn call with a full caller card (4,000 characters), full remembered context (8,000 characters) and full public answers (2,000 characters) finishes without hitting the cost limit. At typical small-model rates (around $0.15–$0.30 per million input tokens and $0.60–$1.20 per million output tokens), a full 30-turn call at the top of that budget costs roughly $0.04–$0.08 in model tokens (or around $0.75–$0.85 on a mid-tier model).

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `numberE164` | unset | The receptionist's own number. A forwarded call does not use it as caller id: the operator sees the caller's number. |
| `maxConcurrentCalls` | `3` | Calls taken at once (1 to 20). |
| `whisperAccept` | `true` | Ask the operator to press 1 before connecting a forwarded call. |

The adapter holds one secret, the carrier account's auth token, used only to check signatures.

## Cardea calls you (PANT-3665, D141)

Cardea can ring one phone by itself, yours, tell you how the work of your agents goes and answer questions about it. It needs a Plivo number connected on the Phone line page, a public address that stays up, and a model, a listener and a voice for the role that calls.

1. **Give your number.** On the Phone line page, under **Your own phone**, type your number, choose who calls you and press **Call me now**. Your phone rings. The number is confirmed once you pick up and say something. There is no command, API or MCP way to give a number: a signed-in person does it.
2. **An agent leaves an update**: `cardea operator-call update update.yaml` (`operator.update.set`), with a `headline`, short lists `done`, `stuck` and `next`, and optional `detail` to answer questions from. It is told aloud, so anything that looks like a key is refused.
3. **The call.** You press **Call me now**, or an agent asks with `cardea operator-call start` (`operator.call.start`). You pick up and the assistant talks to you at once, in its own name, voice and manner: "Hey, it's *name*. I've got a quick update for you. Is now a good time?" Then it is a conversation: it tells what matters most, you ask, interrupt and tell it what you want. Without an update it says that it has no news and listens.

**There is no code.** Whoever picks up your phone is taken for you, and hears how the work goes. Do not leave anything secret in an update. A call that proves who is on it before it says anything is a different kind of call and is not built yet. It does not bring up what the assistant is (D136, PANT-3692); asked sincerely, it says it is not a person. If somebody says you have the wrong number, it says sorry, tells nothing and does not ring that number again.

What the update does not hold is not guessed: the assistant says so and keeps your question for the agents. What you want passed on is kept too. **Nothing you say on a call approves anything**; approvals stay on the page. `cardea operator-call show` (`operator.call.show`) gives agents the state, the length and those questions, with everything said marked as outside text. The words are deleted after 90 days.

**It is all of the character.** With callers a character is toned to the business; with you it keeps its whole manner, its own lines and its catchphrases (PANT-3707), and turns plain when you sound tired or upset. An answer is at most about 45 words.

**How long a reply takes** is written to the service log for every phone reply, without words: `Plivo reply timing`, with `answerMs` (from your finished words to the start of the answer) and `soundMs` (to its first sound). Most of both is the model and the voice, not the computer: an idle machine and a busy one measured the same within a tenth of a second. A voice that made no sound after 1.5 seconds is asked a second time.

**Limits, held in code.** Agents get two calls a day, between 09:00 and 20:00 in the role's time zone, and you can switch that off; there are ten calls a day in all, one at a time. The phone rings for 30 seconds, a talk lasts 20 minutes at most, and a call that was not answered or that broke is never tried again by itself.

**Who speaks.** The role you choose under **Who calls you**; otherwise the first team assistant, otherwise who has the line. The call always goes through a listener, a model and a voice in turn, also when callers of that role hear a speech-to-speech voice. If one is missing the card names it. The model provider gets the update and what you say; the listener and the voice get the talk.

**Not part of it.** The call is not recorded, not in the live view, not among the conversations and not in the usage figures. An update or restart of Cardea does not wait for it: the call ends and is not placed again. Somebody who calls in showing your number is a caller like any other.

**Not proven live.** This was tested against a stand-in for Plivo only. Check a real line once, on the machine Cardea runs on:

```sh
node ../cardea-ops/scripts/live-operator-call.mjs                                    # says whether it could call; rings nobody
node ../cardea-ops/scripts/live-operator-call.mjs --place-the-call --log <service log>
```

It rings your confirmed phone, waits for the end and prints how it went and the names of the fields Plivo sent, without a number or a word said. The cases `--case not-answered` and `--case voicemail` check the other two ways a call can go.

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
