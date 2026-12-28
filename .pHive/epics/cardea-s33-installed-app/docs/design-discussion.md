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
- No migration. Old rows are sorted by their stored `channel_id`.

### 3.2 Being told (`s33-tell-me`)
Today, alerts are on by default (`settings/schema.ts:962`), yet nothing reaches anyone until a browser has pressed "Turn push on" on the Devices page. Proposal:

- **The missing path is shown.** When no device of this install is signed up for push, and no channel with `notify` runs for the receptionist, a quiet banner stands on every screen: "Nothing will tell you about a call. Alert this computer". The one press asks the browser's permission and subscribes, just as Devices does. A second link reads "Alert my phone" and opens Devices with the pairing steps. The banner can be closed for seven days, and closing it is stored per device.
- **A test alert.** Devices and the banner get "Send a test alert". It sends one push with a new kind `test` to this device only, and says if the push service did not accept it. It is an operation (`ui.push.test`) on CLI, API and MCP. The MCP form only sends to devices already signed up, which is harmless.
- **A finished call alerts.** There is a new push kind `call`: "A call ended: <outcome>", sent when a real call ends and none of `booking`, `message` or `missed` went. It is on by default like the others, and can be switched off in Settings › Alerts. So every real call makes exactly one push.
- **The page says it too.** `CallAlerts.tsx` already shows a banner at a call's start. It also shows "Call ended — message taken" and "New message" with a link, and puts a count in the tab title until the item is opened. It uses the same live stream the page already reads, with no new route.
- **A plain LAN address.** When the page is not a secure context, the banner says why the computer cannot be alerted ("this address is not secure; open Cardea on this computer or through its https link") and does not offer the press. That text exists on Devices already (`docs/operator-ui.md:264-270`). It is reused.
- What an alert carries does not change. The service worker shows a fixed title per kind and opens the item. No caller text is in the push (D38, `notify-sw.js:13`).

### 3.3 Putting callers through (`s33-put-through-page`)
Today the code can put a caller through to up to three numbers (s29-put-through, done). But the wizard only sets one, and nothing on the page sets or changes them. Proposal:

- **A card in Settings › Calls: "Put callers through to".** One to three rows: a label ("Me", "Front desk") and a number. It shows which one is first. Save, remove and reorder are all on the card.
- **"My phone" is one press.** When the operator's number was confirmed under D141 (`operator-call/number.ts`), the card offers "Use my phone (···1234)". That number has already answered a call that a signed-in person asked for, so nothing new needs proving and Cardea rings nothing extra. D141 stays as it is.
- **Any other number is proved by its first use.** Cardea does not ring it to test it, because D141 lets Cardea ring only the operator's number by itself. The card says plainly: "The first time a caller is put through, this number hears who is calling and presses 1 to take the call. If nobody presses 1, the caller leaves a message." That is what the Plivo dial already does (`phone-plivo/adapter.ts:419-445`).
- **Who may change it.** Today a change needs only a typed confirmation (`settings/screening-source.ts:69-75`). A number that callers are sent to is the one setting that could quietly send a caller to someone else, and a prompt-injected agent with an API token could do it. Proposal (**D152**): changing forward targets becomes approval-required under D41. A signed-in person's press on the card is the approval (D110). An API or MCP call (and the setup chat) only creates a pending approval with the old and new numbers masked. The terminal keeps `cardea settings screening --forward ...` with the same approval prompt.
- **Operations:** `settings.forward.list` (read, numbers masked unless `read_sensitive`), `settings.forward.set` (approval-required), on all three surfaces (D27).
- **Validation is unchanged:** at most three, unique ids, a label without a number, libphonenumber (`screening/config.ts`). A number Cardea itself answers on is refused, because putting a caller through to Cardea's own line would loop. A carrier trial account that rings only verified numbers gets the same hint as `docs/phone.md:353`.
- `TakeoverBar.tsx` already shows the first target. It also gets a small menu when there are two or three.

### 3.4 The sound of the call (`s33-call-sound`)
Today only the Twilio path can record, because the carrier records for it (`recording/paths.ts:31`). The Plivo path keeps transcripts only. But every sound of a Plivo call passes through Cardea: the caller arrives as `inbound` media frames, and Cardea's own voice leaves through `playAudio` (`phone-plivo/media.ts:123,282-294`). So Cardea can write the call itself, and no carrier recording is needed. Proposal:

- **A stream recorder.** It is a `CallRecorder` (`recording/host.ts:66-80`) for `channel.phone-plivo` that writes one file per call, `<receptionist dir>/recordings/<recordingId>.wav`. The file is stereo, 8 kHz, 16-bit: the caller on the left and Cardea on the right. It writes while the call runs, to a `.part` file renamed on stop, so a crash leaves a short file and never a broken one. `fetch` reads the file with ranges, so `recording/playback.ts` and the player work unchanged. `delete` removes the file. `data-handling/recordings.ts` already finds and erases files at that path.
- **Timing.** Caller frames are written as they arrive. Cardea's frames are written when the stream reports them played (the `playedStream` mark, `media.ts:287`), not when they are sent. Silence fills any gap on either side, so the two tracks stay in step. A barge-in that clears the queue writes only what was played. This part has the most risk, and the tests feed both sides with a fake clock.
- **Asking and announcing are unchanged (D51, D26, D42).** Recording follows `recording.audio_default`, which is asked in the wizard and is a D41 setting. When it is on, the call opens with the announcement.
- **The guard has to change first.** `phone-plivo/adapter.ts:627` (and `phone-sinch/adapter.ts:217`) turns a call away as missed when an announcement is due. That was right while Plivo could not record. Once a recorder is wired for Plivo, the announcement is spoken through the same speech as the greeting, before it. Sinch keeps its guard, because it has no recorder. A test proves a Plivo call with recording on is answered and announced, and a Sinch one is still refused.
- **Put through.** When the caller is put through, the Plivo `<Dial>` leaves the media stream. Cardea no longer hears the call, and the recording stops there. The call's page says "Recording ends when the call was put through." We do not record a call between the caller and the operator's phone (D152 point 3).
- **Where it is stored, and the docs.** `docs/recording.md:17` says "no audio is stored by Cardea" and must change. The file is on the operator's own computer, in the receptionist's directory, kept for `recording.retention_days`, erased with the call, and never sent anywhere. Proposal **D153**. s25's D130 (proposed: fetch the carrier's audio into a local package) is the same direction for Twilio. This epic does not build D130; it makes the Plivo file in the place D130 would use.
- **Before the stream ends.** If the line drops, the file is closed on the session's end. If Cardea stops mid-call, the next start renames any `.part` older than an hour to `.wav` and marks the call "recording cut short".
- **Size.** About 32 kB/s for stereo 8 kHz 16-bit, about 2 MB a minute. A short note on Settings › Recording gives the space used.

### 3.5 The installed app (`s33-desktop-app`, PANT-3570)
PANT-3570 is held "after the install walk and the first release". 0.1.0 is tagged, and this ticket asks for the app again, so the hold looks lifted. But only the operator can lift it (question Q1). The story is planned now and parked until then. Proposal (**D154**):

- **No new runtime.** It is a small launcher, not Electron or Tauri. The launcher makes sure the user service runs (`cardea where start`, through launchd or systemd), waits for `/healthz`, and opens `http://127.0.0.1:<port>/ui/` in an app window of the browser the operator already has. That is Chrome or Edge with `--app=`, or the installed web app (the manifest is already `standalone`). When neither is there, it opens a normal tab. Same-computer sign-in (D133, `this-computer.ts`) works because it is still loopback. No address bar means no port to see.
- **Per system:**
  - Linux: a `.desktop` file and icon, installed by `scripts/install`.
  - Mac: "Cardea.app" next to the existing "Install Cardea.app" (`packaging/mac/`). The installer opens it at its end, in place of the browser tab of D135.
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

The result is written to `docs/live-checks.md`.

## 4. Decisions to record (proposed; D142–D151 are taken or proposed elsewhere, so these may need renumbering)
- **D152 — Where callers are put through to is approval-required.** (1) Changing forward targets is a D41 operation. A signed-in person's press on the page counts (D110). API, MCP and the setup chat create a pending approval. (2) The operator's D141 number is offered as a target without a new call. Other numbers are proved by the press-1 whisper at first use, and Cardea never rings them to test. (3) Cardea does not record a call after it was put through.
- **D153 — Cardea may keep the sound of a call it carries as a file on the operator's computer.** Only when `recording.audio_default` is on, announced at the start (D51), kept for the retention days, erased with the call, never sent out. This replaces the "no audio is stored by Cardea" line in `docs/recording.md`.
- **D154 — The installed app is a launcher around the operator's own browser.** No embedded browser, no new runtime, no visible address. One local or one remote target.
- **D155 — Tests are not calls.** Talk, terminal and try-page conversations are kept and marked as tests. They are hidden from lists by default and never alert.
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
- **Q5.** Do the D-numbers proposed here stay as written? They may need renumbering if another epic takes them first.

## 8. Verification
Each story has its own tests and runs `scripts/verify`. Browser walks run headless, muted, with `--workers=2` and `--disable-gpu`. The proof call is the only live step. Its result goes in `docs/live-checks.md`, and the operator's own check of the icon is recorded there too.

## 9. Scale
One install, a few calls a day. A 2 MB-a-minute recording is about 1 GB for 500 minutes, which the default retention keeps bounded.

## 10. Answers to the grill
See `grill-record.md`.
