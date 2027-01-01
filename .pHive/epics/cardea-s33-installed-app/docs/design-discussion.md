# Design discussion: an installed app that tells you what happened, puts callers through and plays the call

Epic `cardea-s33-installed-app`, ticket PANT-3735. Facts and line numbers are in `research-brief.md`. This is a plan only; nothing is built before the operator has read it.

## 1. What are we doing?
On 28 December the first real call on the line went well, and the operator learnt of it only by opening the page. Five things should be true after this epic:

1. **Cardea says that something happened.** A finished real call, a taken message and a call that needs them reach the operator's phone and computer. When nothing can reach them, every screen says so and offers a fix that takes one press.
2. **Callers can be put through to a number set on the page.** Up to three numbers. The operator's own confirmed number is one press away. Nothing new rings by itself.
3. **The call can be heard again.** A Plivo call with recording on keeps the sound of both sides as a file on the operator's own computer. The call's page plays it.
4. **Tests stay out of the way.** Calls, Home and Messages show real calls by default. Test talks behind a switch. Nothing typed in a test sends an alert.
5. **Cardea opens like a program.** An icon starts the service and opens the page in its own window, with no address or port to see (PANT-3570).

The meeting part (`s33-start-meeting`, PANT-3740) is already done and merged in PR #717.

## 2. The story list

| Story | What the operator sees | Complexity |
|---|---|---|
| `s33-start-meeting` | done (PANT-3740) | — |
| `s33-real-calls-only` | Calls, Home and Messages show real calls; tests behind a switch; tests send no alert | medium |
| `s33-tell-me` | Alerts reach a device or a banner says why not; a test alert; the page says a call ended or a message came | medium |
| `s33-put-through-page` | A "Put callers through to" card in Settings | medium |
| `s33-call-sound` | A Plivo call's sound is kept on this computer and plays on its page | high |
| `s33-desktop-app` | An icon opens Cardea in its own window (PANT-3570) | high |
| `s33-proof` | One real call: phone alerted, caller put through, sound played back | low |

Each one is sliced by what the operator sees. Each is merged and checked by itself.

## 3. The points

### 3.1 Real calls first (`s33-real-calls-only`)
There is no practice column. One is not needed, because the channel says it all. `callPathOf` (`calls/records.ts:104-113`) already gives `phone`, `meeting`, `terminal`, `browser_voice` or `null`. Proposal:

- A call is **real** when its channel is a carrier (`channel.phone-*`), a phone agent, a meeting, or a message channel the operator connected (Slack, Gmail and so on). A call is **a test** when its channel is `channel.local` (Talk, typed or by voice), `channel.console` (terminal) or `channel.try` (the try page).
- One function, `isTestChannel(channelId)`, sits in `calls/records.ts`. The store and the push code both use it. `calls.list` and `messages.list` get a `tests: 'hide' | 'only' | 'include'` filter, default `hide` on the page. The operation's default stays `include` so the CLI and MCP do not change under anyone (D27). Each record carries `test: true|false`.
- Calls, Home (counts and "latest") and Messages get one switch: "Show test talks". The switch remembers its last value in the browser only. Test rows keep the "Test talk" label they already have.
- **Alerts:** a session ended on a test channel sends no push, no channel notice and no in-page alert. Today it does, because `push/notify.ts:89-103` and `channels/notices.ts` do not look at the channel. The one exception is the "Send a test alert" button of 3.2, which says it is a test.
- **An explicit mark, not only a list (G11).** The session carries `test: true` wherever a practice run starts today (`core/stored-talk.ts:91`, `core/stored-try.ts:73`, `core/talk-google.ts:223`, the console). It is stored in a new nullable `test` column on `calls`. Rows stored before the change have no mark and are sorted by their stored `channel_id` (`channel.local`, `channel.console`, `channel.try` count as tests). Every other channel counts as real, which errs toward alerting.
- The D141 call to the operator (`core/operator-call.ts:172`, on `channel.phone-plivo`) is not a caller's call. The story first checks whether it emits a `session.ended` that would push or list. If it does, that run is marked `test: false, kind: operator_call` and kept off Calls and alerts.

### 3.2 Being told (`s33-tell-me`)
Today, alerts are on by default (`settings/schema.ts:962`), yet nothing reaches anyone until a browser has pressed "Turn push on" on the Devices page. Proposal:

- **The missing path is shown.** A new read operation, `ui.push.reach`, on all three surfaces (D27), answers from the server: the number of push subscriptions for this receptionist, the running channels with `notify`, and whether VAPID keys exist (G10). When no device of this install is signed up for push, and no channel with `notify` runs for the receptionist, a quiet banner stands on every screen: "Nothing will tell you about a call. Alert this computer". The one press asks the browser's permission and subscribes, just as Devices does. A second link reads "Alert my phone" and opens Devices with the pairing steps. The banner can be closed for seven days, and closing it is stored per device.
- **A test alert.** Devices and the banner get "Send a test alert". It sends one push of a new kind `test` to this device only, and says if the push service did not accept it. It is the operation `ui.push.test`. Only a signed-in browser session may call it, for its own subscription. The CLI, API and MCP get a written exclusion in `control/exclusions.ts`, so no agent can make the operator's phone buzz (G13).
- **A finished call alerts.** There is a new push kind `call` with a fixed title, "A call ended". The screen it opens shows the outcome; the push carries only `{kind, id}` (D77, `notify-sw.js:13`; G9). It is sent when a real call ends and none of `booking`, `message`, `missed` or `handover` went for that session, and only when `deliversNow` (house_rules.delivery) allows. It is on by default like the others, and can be switched off in Settings › Alerts. So every real call makes exactly one push.
- **The page says it too.** `CallAlerts.tsx` already shows a banner at a call's start. It also shows "Call ended — message taken" and "New message" with a link, and puts a count in the tab title until the item is opened. It uses the same live stream the page already reads, with no new route.
- **A plain LAN address.** When the page is not a secure context, the banner says why the computer cannot be alerted ("this address is not secure; open Cardea on this computer or through its https link") and does not offer the press. That text exists on Devices already (`docs/operator-ui.md:264-270`). It is reused.
- What an alert carries does not change. The service worker shows a fixed title per kind and opens the item. No caller text is in the push (D38, `notify-sw.js:13`).

### 3.3 Putting callers through (`s33-put-through-page`)
Today the code can put a caller through to up to three numbers (s29-put-through, done). But the wizard only sets one, and nothing on the page sets or changes them. Proposal:

- **A card in Settings › Calls: "Put callers through to".** One to three rows: a label ("Me", "Front desk") and a number. It shows which one is first. Save, remove and reorder are all on the card.
- **"My phone" is one press.** When the operator's number was confirmed under D141 (`operator-call/number.ts`), the card offers "Use my phone", with the number masked as `masked()` does. The target stores a reference (`{ref: 'operator'}`), not a copy, and is looked up at dial time. When the number is forgotten (`forgetNumber`), the target shows as "not set" and is skipped (G8). That number has already answered a call that a signed-in person asked for, so nothing new needs proving and Cardea rings nothing extra. D141 stays as it is.
- **Any other number is proved by its first use.** Cardea does not ring it to test it, because D141 lets Cardea ring only the operator's number by itself. The card says plainly: "The first time a caller is put through, this number hears who is calling and presses 1 to take the call. If nobody presses 1, the caller leaves a message." That is what the Plivo dial already does (`phone-plivo/adapter.ts:419-445`).
- **This is new work, not a new screen on old work (G7).** No CLI command sets targets today: nothing under `cli/commands` names screening or `--forward`, and `settingsConfigSource.save` has no callers. The story builds the protected key, the operations, the pending approval, and the entries a browser approval needs (`person-route.ts`, `BROWSER_ASKS_AS` in `browser-operations.ts:354`, `docs/browser-approvals.md`).
- **Who may change it.** Today a change needs only a typed confirmation (`settings/screening-source.ts:69-75`). A number that callers are sent to is the one setting that could quietly send a caller to someone else, and a prompt-injected agent with an API token could do it. Proposal (**D152**): changing forward targets becomes approval-required under D41. A signed-in person's press on the card is the approval (D110). An API or MCP call (and the setup chat) only creates a pending approval with the old and new numbers masked. A new terminal command, `cardea settings forward`, asks the same approval.
- **Operations:** `settings.forward.list` (read, numbers masked unless `read_sensitive`), `settings.forward.set` (approval-required), on all three surfaces (D27).
- **Validation is unchanged:** at most three, unique ids, a label without a number, libphonenumber (`screening/config.ts`). A number that any receptionist of this install answers on is refused, because putting a caller through to Cardea's own line would loop. By default a target must be in the line's own country, and another country needs a ticked box. Premium-rate and short numbers are refused (libphonenumber `getNumberType`), against toll fraud by an approved but mistaken change (G8). A carrier trial account that rings only verified numbers gets the same hint as `docs/phone.md:353`.
- `TakeoverBar.tsx` already shows the first target. It also gets a small menu when there are two or three.

### 3.4 The sound of the call (`s33-call-sound`)
Today only the Twilio path can record, because the carrier records for it (`recording/paths.ts:31`). The Plivo path keeps transcripts only. But every sound of a Plivo call passes through Cardea: the caller arrives as `inbound` media frames, and Cardea's own voice leaves through `playAudio` (`phone-plivo/media.ts:123,282-294`). So, on the carrier-speech path, Cardea can write the call itself, and no carrier recording is needed. Proposal:

- **A stream recorder.** It is a `CallRecorder` (`recording/host.ts:66-80`) for `channel.phone-plivo` that writes one file per call, `<receptionist dir>/recordings/<recordingId>.wav`. The file is stereo, 8 kHz, 16-bit: the caller on the left and Cardea on the right. It writes while the call runs, to a `.part` file renamed on stop, so a crash leaves a short file and never a broken one. `fetch` reads the file with ranges, so `recording/playback.ts` and the player need no change once the recorder is chosen per call (below). `delete` removes the file. `data-handling/recordings.ts` already finds and erases files at that path.
- **Timing (G1).** The `playedStream` mark is not per frame: `play()` sends each part in 8000-byte bursts faster than real time, with one checkpoint at the end, and `clearAudio` does not say how much was played. So Cardea's track is laid by wall clock. A part starts at the later of its send time and the end of the previous part, and runs at 8 bytes per ms. The checkpoint confirms its end, and a `clearAudio` cuts it at that moment. The room-sound bed is laid by its own clock (it is sent 200 ms ahead). The caller's track is placed by the inbound frames' payload timestamps, which are ignored today. Silence fills any gap. This part has the most risk, and the tests feed both sides with a fake clock.
- **Which calls (G2).** Only the carrier-speech path goes through `mediaBridge`. Gemini Live and LiveKit take the socket raw (`heldMedia`, `adapter.ts:249,280`) and report `audioRecording: false`. This story records the carrier-speech path. A raw runtime stays transcript-only, and the call's page says why. `runtimeAudioRecording` (`phone/stored.ts:275`, Twilio only today) is computed per channel and runtime, and `channel.phone-plivo` joins `AUDIO_CAPABLE_CHANNELS` only for that pair.
- **The recorder is chosen per call (G3).** Today `phone/stored.ts:249` and `storedRecorder` (113-118) build only the Twilio recorder for the receptionist, and playback (`core/main.ts:568-588`) and erase (`core/data-handling.ts:66`) pick it per receptionist. All three sites choose by the call's `channelId`, in the shape `ErasersByChannel` already has. Otherwise a Plivo recording id would go to Twilio or answer `no_player`.
- **From the first word (G5).** `recording/host.ts:260` starts audio at the first handled turn. The stream recorder starts when the announcement has finished playing, so the caller's first words are kept.
- **Asking and announcing are unchanged (D51, D26, D42).** Recording follows `recording.audio_default`, which is asked in the wizard and is a D41 setting. When it is on, the call opens with the announcement.
- **The guard has to change first.** `phone-plivo/adapter.ts:627` (and `phone-sinch/adapter.ts:217`) turns a call away as missed when an announcement is due. That was right while Plivo could not record. Once a recorder is wired for Plivo, the announcement goes in front of the greeting by the path that greeting takes (G4). When the voice does not greet itself (the default `deepgram()`), it goes inside the carrier's `<Speak>` (`streamXml`, 333-353). When the voice greets, it goes through `session.speak`, as `announcedGreeting` already does. Sinch keeps its guard, because it has no recorder. `test/adapters/phone/busy-missed.test.ts:54`, which today proves a recorded Plivo call is refused busy, is rewritten: Plivo is answered and announced on both greeting paths, and Sinch is still refused.
- **Stop, second stream, wording (G6).** A caller's stop request (`detectStopRequest`) closes the file at once and keeps what came before, as the Twilio path does. When a put-through fails and the call comes back for a message (`adapter.ts` ~555-560, a second stream), the same file goes on, after a marked gap. `RECORDING_PATH_STATEMENTS.phone` ("recorded by your phone company") gets a Plivo variant: "recorded by Cardea on this computer".
- **Put through.** When the caller is put through, the Plivo `<Dial>` leaves the media stream. Cardea no longer hears the call, and the recording stops there. The call's page says "Recording ends when the call was put through." We do not record a call between the caller and the operator's phone (D152 point 3).
- **Where it is stored, and the docs.** `docs/recording.md:17` says "no audio is stored by Cardea" and must change. The file is on the operator's own computer, in the receptionist's directory, kept for `recording.retention_days`, erased with the call, and never sent anywhere. Proposal **D153**. s25's D130 (proposed: fetch the carrier's audio into a local package) is the same direction for Twilio. This epic does not build D130; it makes the Plivo file in the place D130 would use.
- **Before the stream ends.** If the line drops, the file is closed on the session's end. If Cardea stops mid-call, the next start renames any `.part` older than an hour to `.wav` and marks the call "recording cut short".
- **Size.** About 32 kB/s for stereo 8 kHz 16-bit, about 2 MB a minute. A short note on Settings › Recording gives the space used.

### 3.5 The installed app (`s33-desktop-app`, PANT-3570)
PANT-3570 is held "after the install walk and the first release". 0.1.0 is tagged, and this ticket asks for the app again, so the hold looks lifted. But only the operator can lift it (question Q1). The story is planned now and parked until then. Proposal (**D154**):

- **No new runtime.** It is a small launcher, not Electron or Tauri. The launcher makes sure the user service runs (`cardea where start`, through launchd or systemd), waits for `/health` (`http/routes/health.ts:6`), and opens `http://127.0.0.1:<port>/ui/` in an app window of the browser the operator already has. That is Chrome or Edge with `--app=`, or the installed web app (the manifest is already `standalone`). When neither is there, it opens a normal tab. Same-computer sign-in (D133, `this-computer.ts`) works because it is still loopback. On Windows the peer check still gives the code screen until PANT-3717's follow-up, and the story says so. No address bar means no port to see. The open step reuses `cardea setup browser --open` (`scripts/install:525-544`) instead of a second opener, and reads each install's own port (D140, several installs) (G12). This is the PWA of D77 opened by an icon; it adds no app store and no service.
- **Per system:**
  - Linux: a `.desktop` file and icon, installed by `scripts/install`.
  - Mac: "Cardea.app" next to the existing "Install Cardea.app" (`cardea-ops:packaging/mac/`). The installer opens it at its end, in place of the browser tab of D135.
  - Windows: in s32, through the same launcher.
- **A Cardea somewhere else.** The launcher remembers one target: this computer (default) or one https address. For a remote target it opens that address and signs in there as usual. It never stores a token.
- **No signing or admin password** in this story. Signing the Mac app belongs to the double-click release of D151.
- **Tests never open a window** (the level zero rule). The launcher's "open" step is a function given in by the caller. Tests check the command it would run, and that the service is started and waited for. The live check is done by the operator, by double-clicking the icon.

### 3.6 Proof (`s33-proof`)
One real call on the line, from a phone that is not the operator's, with recording on and an alert device signed up:
- the operator's phone gets the push;
- the caller asks for the operator and is put through to the number set on the page, and presses 1 there;
- the call's page plays both sides up to the put-through;
- a typed test talk afterwards sends no alert and is not on the Calls list until the switch is on.

The result is written to `docs/live-checks.yaml`, as other live checks are.

## 4. Decisions to record (proposed; D142–D151 are taken or proposed elsewhere, so these may need renumbering)
- **D152 — Where callers are put through to is approval-required.** (1) Changing forward targets is a D41 operation. A signed-in person's press on the page counts (D110). API, MCP and the setup chat create a pending approval. (2) The operator's D141 number is offered as a target by reference, without a new call. Targets in another country need a tick; premium-rate numbers are refused. Other numbers are proved by the press-1 whisper at first use, and Cardea never rings them to test. (3) Cardea does not record a call after it was put through.
- **D153 — A recorded Plivo call is kept as a file on the operator's computer: fetched from the carrier after the call, or written by Cardea when the carrier cannot keep the sides apart (section 11.1).** Only when `recording.audio_default` is on, announced at the start (D51), kept for the retention days, erased with the call, never sent out. This replaces the "no audio is stored by Cardea" line in `docs/recording.md`.
- **D154 — The installed app is a launcher around the operator's own browser.** No embedded browser, no new runtime, no visible address. One local or one remote target.
- **D155 — Tests are not calls.** Talk, terminal and try-page conversations are kept and marked as tests by an explicit flag on the session. They are hidden from lists by default and never alert.
- **D156 — Every finished real call makes one alert.** It is a new `call` kind, on by default. When no alert can reach anyone, every screen says so.

## 5. What could go wrong
- The two tracks of the recording drift apart. Mitigation: write by the played mark, fill silence, and test with a fake clock and a 20-minute call.
- An announcement before the greeting makes the start slower. Mitigation: it is one sentence from the same cached speech, and it is measured in the proof call.
- Disk fills. Mitigation: retention days, a space note, and no recording at all when `audio_default` is off.
- A change of forward target sent by an injected agent. Mitigation: D152 makes it approval-required, with numbers masked.
- The banner annoys people who chose not to be alerted. Mitigation: closed for seven days, and gone for good when every alert kind is switched off on purpose.
- Hiding tests hides a real call that arrived on `channel.local`. That cannot happen: only the operator's own page and terminal reach `channel.local`.
- The launcher opens the wrong browser or none. Mitigation: a normal tab as the fallback, and an `open` step that is tested without a window.

## 6. Dependencies and constraints
- Line and put-through code: s29 (done). D141 number: s30 (`operator-call/number.ts`, merged).
- `s33-call-sound` and `s33-put-through-page` both touch the Plivo adapter. Merge put-through first.
- `s33-desktop-app` waits for the operator to lift PANT-3570's hold. The Windows part of it is in s32.
- `s33-proof` needs all the others except `s33-desktop-app`.
- Level zero: no test opens a window, and no script takes over the desktop.

## 7. Questions, with the default used
- **Q1.** Does this ticket lift PANT-3570's hold? Default: yes for planning. The story stays in backlog until the operator says go.
- **Q2.** Does recording stop at the put-through? Default: yes (D152 point 3).
- **Q3.** Is a `call` push for every finished call too many? Default: on, and it can be switched off.
- **Q4.** Should tests be hidden on the CLI and MCP by default too? Default: no, so nothing changes under existing scripts. Only the page hides them.
- **Q5.** An operator talking to their own receptionist through an operator-only channel (Slack, Telegram): real or test? Default: shown as real with the channel's name, since it is a real channel. No alert goes to the same channel it came from.
- **Q6.** Do the D-numbers proposed here stay as written? They may need renumbering if another epic takes them first.

## 8. Verification
Each story has its own tests and runs `scripts/verify`. Browser walks run headless, muted, with `--workers=2` and `--disable-gpu`. The proof call is the only live step. Its result goes in `docs/live-checks.yaml`, and the operator's own check of the icon is recorded there too.

## 9. Scale
One install, a few calls a day. A 2 MB-a-minute recording is about 1 GB for 500 minutes, which the default retention keeps bounded.

## 10. Answers to the grill
The grill is in `grill-record.md`. All thirteen findings were taken. Sections 3.1–3.5 were changed for G1–G12 above, and the call-sound story is built in three commits (timing, recorder choice, announcement and guard) for G13. D151 is the last decision in the decisions doc, so D152–D156 look free (checked with grep and the open pull requests' titles).

## 11. The operator's tickets (PANT-3736 to PANT-3739)

The operator wrote four tickets for this epic on 28 December. They were found after the grill, and they are the operator's own words, so they win over this plan wherever the two differ. Each story now carries its ticket, so no new tickets are made for them.

| Story | Ticket | What the ticket adds or changes |
|---|---|---|
| `s33-real-calls-only` | PANT-3739 | The ticket also covers **Contacts**: a made-up caller from a typed test must not stand among real contacts. Tests are left out of Home, the counts, alerts and contacts by default. There is a **Clear tests** press that deletes only records flagged as tests, and the contacts that only tests made. It is a signed-in press with a confirmation; over the API or MCP it makes a pending approval, because it deletes data. |
| `s33-tell-me` | PANT-3737 | There is **one Alerts place** on the page, listing this computer (one press), my phone, text message, Slack and mail. Each has a **Test** button and says what it is told about. The operator is told **who called and why**. **Home says so after the first call** when nobody is signed up, not on every screen from the start. For the phone, three ways are weighed (below). |
| `s33-put-through-page` | PANT-3738 | Besides the targets, the page sets **who gets through** (the always list, urgent callers, those who fit, nobody), **the hours**, **how long it rings** and **what happens when nobody answers**. It also has a **Try it** button that rings only the confirmed own phone (D141). |
| `s33-call-sound` | PANT-3736 | The ticket says to record **at the carrier**: both sides apart, after the announcement, stopped when the caller asks, played like a Twilio recording and deleted with the record. The settings page says plainly what callers hear first and **what the phone company charges**. A live check on the real line is part of the story. |

### 11.1 Recording at the carrier (changes 3.4 and D153)
- **First choice: Plivo records.**
  - Cardea starts Plivo's call recording when the announcement has finished (G5), asks for the two sides on two channels, and stops it on the caller's stop request (G6).
  - After the call, Cardea fetches the file into the receptionist's recordings directory, the same place as proposed D130 (1).
  - The carrier's copy is then deleted or kept by the D130 setting.
  - Playback, erase and export then use the local-file path chosen per call's `channelId` (G3).
  - This also records Gemini Live and LiveKit calls, which the stream recorder could not hear (G2).
- **Not verified yet:** Plivo's own documentation, for two things:
  - whether a recording started over the API can keep the two sides on separate channels;
  - its price per minute and for storage.

  Three pages of Plivo's documentation answered 404 on 28 December. **The story's first step checks both** against the documentation and one fake call, before any code.
- **Fallback:** if Plivo keeps only a mixed file, Cardea's stream recorder (3.4, with G1's timing) records the carrier-speech path and the page says the call was recorded by Cardea on this computer. Either way, the operator chooses between the two (question Q7).
- **The price:** shown only as the carrier states it. A carrier that does not state it gets a link to its price page and no guessed number, as on the numbers list (`docs/phone.md:51`).
- **D153 changes to:** "A recorded Plivo call is kept as a file on the operator's computer, fetched from the carrier after the call, or written by Cardea when the carrier cannot keep the sides apart."

### 11.2 Being told who and why (changes 3.2 and G9)
- **What the push carries:** still only `{kind, id}`, so no caller text passes through the browser's push service (D77).
- **What the device shows:** the service worker asks the operator listener for the item's short summary, with the device's own session, and shows who and why. When that fetch fails it shows the fixed title, "A call ended".
- **Other channels:** Slack, mail and text message are the operator's own channels; there the summary is sent as the channel's notice (the existing `notify`). Caller text in it is plain text, never markup.
- **The phone, three ways:**
  1. **The installed app over a private address.** This needs https: through the receptionist's tunnel or a private network.
  2. **A text message from the Cardea number to the operator's confirmed number.** This costs money and is off until the operator turns it on, with the carrier's price shown as in 11.1. US numbers need a sender registration first; the page says how long it takes and what it costs, as the carrier states them.
  3. **A call from the assistant for urgent callers.** This already exists (D141).

  The default is (1), with (2) offered.
- **What is new:** the text-message notice, as a `notify` adapter on the numbers capability, which already reports `sms` (`contracts/numbers.ts:28`). Mail needs an outgoing mail adapter; the story's first step checks whether one exists.

### 11.3 Who gets through, hours, ring time, nobody answers (adds to 3.3)
- **Already there:** the house rules (PANT-3530, `settings/house-rules.ts:38-64`) already store `always_through`, `never_through`, `urgent_signs` and `urgent_hours`. The page edits those; it does not build a second set.
- **New:**
  - a choice of who gets through: always list, urgent, those who fit, nobody;
  - the ring time, which is fixed today at `<Dial timeout="25">` (`phone-plivo/adapter.ts:514`), settable from 10 to 60 seconds;
  - what happens when nobody answers: take a message (as today), or try the next target first.
- **Approval:** each of these is approval-required, as the targets are (D152), because each one changes who reaches the operator.
- **Try it** rings only the confirmed own number, also when the operator has just edited a target, and never rings a typed number (D141).

### 11.4 New questions
- **Q7.** If Plivo cannot keep the two sides apart: record a mixed file at the carrier, or record both sides apart through Cardea on the carrier-speech path only? Default: Cardea's recorder, since the ticket asks for both sides apart.
- **Q8.** The device's notice fetches who and why from the operator listener, so it needs that listener reachable from the device. Is a "call ended" notice, with no who or why, acceptable when it is not reachable? Default: yes.
