# Grill Record — cardea-s42-own-note-taker, ways into Zoom, Teams and Webex

**Source draft:** `design-discussion.md`, section 7, with stories s42-dial-in, s42-zoom-feed, s42-ways-in, s42-zoom-guest
round_number: 1
unresolved_count: 0  # answered at the end of design-discussion.md
**Date:** 2026-12-29

Read from the code and the saved documents only; nothing was run or built. Paths are below `apps/receptionist/src/`. `TW` is
`adapters/channel/phone-twilio`, `PL` is `adapters/channel/phone-plivo`. "Zoom doc" is `rtms-full.txt` in the scratch folder, with its line.
What is said about Plivo's own rules comes from the installed Plivo skills, not from a call.

## Summary

- Vocabulary mismatches: 1 (W12)
- Hidden assumptions: 6 (W2, W3, W5, W6, W7, W11)
- Unresolved tensions: 3 (W4, W8, W10)
- Convention violations: 1 (W1)
- Posture mismatches: 1 (W9)

Most serious first.

## Findings

- **W1 — "Stop recording" by phone would not delete the sound, and the operator would be told that it did.** (convention violation)
  - Draft: s42-dial-in, "'stop recording' or an objection, then it acts as in every meeting"; "kept on this machine as for other meetings".
  - Deleting depends on a recorder that has `discard` (`recording/control.ts:226-229`). Only Cardea's own meeting recorder has it
    (`recording/meeting-sound.ts:82`). The Plivo recorder has none: its `stop` ends the recording and then fetches the file to this computer
    (`recording/plivo-recorder.ts`, `stop` and `collectSoon`). The Twilio recorder has none either.
  - `dropMeetingSound` skips a carrier's recording that has no file here yet (`meetings/sound.ts`), which is the case at that moment. The
    notice still says "The sound so far is deleted" whenever meeting sound is on (`meetings/sound.ts:73`, `core/meetings-live.ts:746`).
  - The meeting's recorder is the way in's own one if it has one, otherwise one made from sound it hands over (`core/meetings-live.ts:759`).
    The draft does not say which of the two the phone is.
  - Question: who records a meeting joined by phone, the phone company or Cardea from the stream, and what deletes that sound on an objection?

- **W2 — With two calls at once, one meeting by phone takes away putting callers through, not only the second caller.** (hidden assumption)
  - Draft: s42-dial-in, "one more would leave none for a caller"; "a caller goes first"; section 7 puts the phone first.
  - A meeting takes one call and a caller the second. Putting that caller through rings the operator on a further outgoing call
    (`PL/ring.ts`, `phone/ring-target.ts`). That one is refused as `line_full`, so the caller ends at a message. The criterion counts as if a
    caller needed one call.
  - Once the meeting runs, a caller can only go first if the meeting is left. No rule for that exists. A caller beyond the account's limit is
    turned away by the phone company, so Cardea may never hear of them and could not write them on the page.
  - The code's own limit is per receptionist and defaults to three (`PL/adapter.ts:65`, `:284`), above what the account holds. It counts
    neither outgoing rings nor another receptionist or install on the same account.
  - Question 5 of the draft has the default "no" for dialling with the business line's account while it holds two calls. Section 7 still
    gives this way order 1.
  - Question: which calls count against the limit, across every receptionist and install on the account, and is the phone way on or off for
    this operator until the limit is higher?

- **W3 — "Take notes in my meetings" never takes a meeting by phone.** (hidden assumption)
  - Draft: s42-dial-in, "whenever the invitation has a number"; its only dependency is s42-stay.
  - Without a Google Meet link the answer is `no_meet_link`, before anything else is looked at (`meetings/notes-for.ts:43-44`, `:51`), and the
    page says "Notes are only taken in Google Meet meetings" (`core/your-calendars.ts:193`). An event with a number and no link is dropped
    even earlier (`core/your-calendars.ts:260`). A finished dial-in would serve only meetings joined by hand or by inviting the receptionist.
  - None of the four stories names this rule. The approval given for the switch covered Google Meet, not calls that cost money.
  - Question: does the switch cover phone and feed meetings, in which story, and does the person who turned it on have to approve that again?

- **W4 — The phone's leaving rule contradicts the rule that is built.** (unresolved tension)
  - Draft: section 7 and s42-dial-in leave "at the scheduled end when nobody has spoken for five minutes, or at four hours".
  - Staying to the end needs a way in that said somebody else is there (`meetings/runner.ts:640`). A dialled call reports nobody
    (`TW/meeting.ts:736`). So the older rules hold: gone five minutes after the scheduled end even while people talk, and gone after five
    silent minutes at any time, long before the end (`meetings/behaviour/leave-rules.ts:36-44`).
  - The engine has a silence limit of its own. For notes it is already long (`core/meetings-live.ts:272`).
  - "At four hours always" also meets a stay the operator set shorter, which wins today (`core/meetings-live.ts`, `staysFor`).
  - A bridge that does not hang up when the people leave, or plays music, may be heard as speech, and the five silent minutes never come. Only listed English phrases count as the
    bridge's words (`TW/meeting-phrases.ts`).
  - Question: is the rule "scheduled end and five silent minutes" new for the phone only, and what do an early end, music and an overlapping
    next meeting do to it?

- **W5 — "The same feature from the shared parts" is mostly one Twilio state machine.** (hidden assumption)
  - Really shared: the number policy, the parser with its digits, the phrase lists as data, the joiner contract, the runner. The settle gate
    reads "prompt" frames, which Plivo's bridge also produces (`PL/media.ts`), so its idea carries over.
  - Twilio's: the table of legs, the TwiML answers, the relay, the tones as `<Play digits>`, the dialler, the account lookup and the doctor
    finding (`TW/meeting.ts`, `TW/twiml.ts`, `TW/meeting-dial.ts`, `phone/meeting-dial.ts`).
  - Every step of a leg is an address with `?leg=` (`TW/meeting.ts:454`). Plivo's signature check refuses any query (`PL/protocol.ts:6`, `:17`).
  - Nothing in Cardea sends digits on Plivo. The skills name two ways: a `<DTMF>` element, asynchronous by default, before the stream, or
    `sendDTMF` on the open stream. Twilio's gate starts when the last tone is out because its document runs in order. That does not hold for either way by itself.
  - Plivo's stream may go to a speech-to-speech runtime instead of the bridge (`PL/adapter.ts`, `connect`). That path has no gate and no
    phrases, so the assistant could talk to the menu.
  - Two boundary tests fix who may place a call (`test/boundary/operator-dial.test.ts`, `meeting-dial-only-from-join.test.ts`). The Plivo one
    allows three places, and none takes a number from an invitation. That is a decision (D141 and its neighbours), not a detail.
  - Question: which parts are lifted out of the Twilio folder first, which voice runtimes are allowed on a bridge, and who approves the fourth place that dials?

- **W6 — A phone meeting that is cut off is treated as over.** (hidden assumption)
  - Draft: s42-dial-in has no criterion for a dropped line or a killed service.
  - The one rejoin happens only when the way in says `lost` (`meetings/runner.ts:912-918`). The dial-in says `ended` when the line goes
    (`TW/meeting.ts:368-370`, `:778`), because it cannot tell a removal from a fault.
  - After a restart the runner does dial again (`meetings/unfinished.ts`, `goesOn`). The old call may still be up then, and with two calls at
    once the second try may be refused. The words survive, since the live transcript does not depend on the way in.
  - With the phone company recording, the sound would be there and not in the meeting's row, so "one meeting, one sound" would not hold.
  - Question: after a dropped line or a restart, is the bridge dialled again, how is the old call known to be gone, and how do the pieces of sound become one?

- **W7 — The feed does not simply "begin"; the criteria leave out what makes it begin.** (hidden assumption)
  - Draft: s42-zoom-feed starts at "a signed notice that a stream began".
  - Before that, sharing with apps must be on in the account, the app must be user-managed and added for that user (Zoom doc 6037, 9745 on),
    and auto-start must be chosen separately for own, internally hosted and externally hosted meetings.
  - For somebody else's meeting the host is asked, unless always-allow was given. The request cannot be sent before the host has joined (10028).
    Starting by request needs the host or the named alternate present (10654), and one page adds that the participant is on the invite list,
    not in by a shared link (6111).
  - The notice needs an address the internet can reach. The story names no public address, and which listener takes it is not said.
  - The stream ends when the app's user leaves (10739). The words then stop although the meeting goes on.
  - Needed are a paid plan and separate developer credits. Sound and transcript on two sockets count as two streams (13783).
  - Question: which start is meant for a meeting somebody else hosts, and what does the page say while it waits for the host, is denied, or the operator leaves early?

- **W8 — "Both sockets", "keep-alives" and "taken up again" hide the parts that lose or duplicate words.** (unresolved tension)
  - The documents name four different breaks (Zoom doc 6132 on): a second start notice for a stream already running, an interrupted notice,
    a media-only break and a stop with certain reasons. The windows are about a minute for the signalling socket and half of that for media. The advised waiting
    grows to thirty seconds, so a few tries use it up.
  - If Cardea itself was killed, no new start notice is promised. The stream's id and addresses would have to be on disk, which the live
    transcript does not hold.
  - A sentence is sent again when recognition changes it, with speaker and sentence id as its key (9555 on). The live transcript only adds
    lines and ignores a second write of the same one (`meetings/live-transcript.ts`, `on conflict ... do nothing`). "Writes each line" keeps the worst version or shows both.
  - Zoom can stop with the reason "revoked", which demands that all stored assets are deleted at once (2025, 2078). No criterion has it.
    It meets the rule that the transcript so far stays.
  - Pausing by the user or the host is a state of its own, neither a break nor an end.
  - The transcript stops when somebody moves to phone audio in a certain way (13878). That looks like silence, not like a gap.
  - The name is optional in a transcript message, so "each line with its speaker" is not promised.
  - Question: which of these states are criteria, and what happens to notes already sent when a stream is revoked?

- **W9 — A way in that only listens cannot keep the promise "always announced".** (posture mismatch)
  - Draft: s42-zoom-feed, "nothing is stored before the operator said how everyone is told"; D170 says always announced.
  - The feed has no voice. Zoom shows that content goes to an app. It does not say that notes and sound are kept, or how to object. The operator
    has to say it, in every meeting and to everyone who comes late, while auto-start runs without a press.
  - Zoom keeps up to a minute of sound from before the sockets open and delivers it afterwards (6576). That was said before anybody answered.
  - A spoken "stop recording" can be read in the transcript, but nobody can answer in the room. The story has no criterion for an objection, a removal or a host who disables the app.
  - By phone the opening is said once, on a line that sees no arrivals. Late people hear nothing. A participant with muted entry may not be heard at all, and Cardea would not know.
  - Question: what counts as "everyone was told" for each way, what is done with words from before it, and how does an objection by feed get an answer?

- **W10 — "One meeting with one set of notes" by phone and feed together has no place in the build.** (unresolved tension)
  - Draft: s42-zoom-feed, "Given the receptionist is also in the meeting by phone".
  - The runner tries joiners in order and stays with one (`meetings/runner.ts`). The kinds are `dial_in`, `browser` and `hosted`
    (`settings/schema.ts:459`). The contract's media can speak (`contracts/meeting.ts`), and a listen-only way in is none of them.
  - Two transcripts would describe the same words, one with names and one without. The feed would also carry Cardea's own voice as a
    participant with a phone number for a name. Both ways use a call or credits at the same time.
  - s42-ways-in shows one way per meeting, "and why no better one is used", with no order of better. It depends on the phone only, yet has to describe the feed.
  - Question: is the feed a joiner, a kind of local capture, or a second source of the same meeting, and which one writes the transcript when both run?

- **W11 — What can be proved without paying is not separated from what cannot.** (hidden assumption)
  - "Our own test bridge" for ten minutes is a paid call. If the bridge is a number on the same account it uses both calls, so it cannot test the case with a caller at the same time.
  - A bridge of our own does not say what Zoom's, Teams' or Webex's bridge says. The phrases were "not checked on a live bridge" (`TW/meeting-phrases.ts`). A missing one is taken for a person.
  - Free to test: the signature check without a query, digits, gate and leaving rules against a fake carrier and recorded frames; the feed
    against a fake server for all four breaks, wrong signatures, corrected sentences and a revoked stream. Zoom publishes a sample for reconnection.
  - Not free, or not clear: the saved pages contradict each other. A free trial with five streams is listed (13775), while a free account is
    "not supported" (13907). The forum question whether trial credits cover the feed has no answer I found in the saved copy.
  - Question: which criteria are met by the fake, which need a live call, and what does "done" mean for the feed if nobody pays?

- **W12 — The table states some things more firmly than its sources.** (vocabulary mismatch)
  - "Microsoft holds outside bots in the lobby": that is the default of a setting. A company can also block, or not detect at all, and Microsoft says some
    are missed. The pages speak of signals during the join. They do not say that a telephone caller is exempt, which "so by phone first" implies.
  - "Refused" and "held" look alike by phone. The bridge's words are all Cardea has, and `not_admitted` is only a time that ran out.
  - "Names: no" by phone fits, but "Hears: yes" and "Speaks: yes" depend on the host's rules for telephone callers, such as muted on entry.
  - For Zoom's March 2026 rule the saved questions-and-answers page `obffaq.md` holds only "Not found." The rule itself is in `obf.md`.
  - "Feed", "official feed", "stream" and "way in" are used for one thing. Zoom calls the feed an app of the user, not a participant.
  - Question: which cells of the table are documented, which are assumed, and which has somebody seen?

## Claims that hold

- Only Twilio, the browser and the hosted bot can join today; Plivo cannot (`meetings/joiner-ids.ts`).
- The number policy is shared, and is checked again right before the call. Without an own list only the country of the receptionist's own number is allowed.
- Digits for Zoom, Teams, Meet and Webex are read from the invitation in one place for every carrier (`meetings/invite/dial-in.ts`).
- Waiting for the host is bounded and told, for the phrases on the list. The dial-in reports neither people nor speakers.
- Plivo can ring out from Cardea and be cut at a set time, and a full account is recognised once it refuses (`adapters/numbers/plivo/adapter.ts`). A stream on an outgoing call exists
  already for calls to the operator (`PL/adapter.ts`, `operatorCall`).
- Zoom's Meeting SDK page says that it "does not support bots or AI notetakers" (`sdk.md`), and since 2 March 2026 an app outside its own account must be authorised (`obf.md`). Dropping s42-zoom-guest fits both.
- The feed gives sound per person and a transcript with names, adds no participant, and needs only websockets and signed messages, so an Arm device is no obstacle in the protocol.
- Keep-alives have to be answered: three missed ones end the connection.
- Not disguising the browser, and saying "not proven live", fit the project's rules.
