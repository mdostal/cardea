# Grill Record — cardea-s42-own-note-taker

**Source draft:** .pHive/epics/cardea-s42-own-note-taker/docs/design-discussion.md
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 1
**unresolved_count:** 14
**Generated:** 2026-12-29T22:58:51Z

Read from the code only; nothing was run. Paths are below `apps/receptionist/src/` unless they start elsewhere; `MB` is `adapters/channel/meet-browser`. "Draft" is the source draft, "decisions" is `docs/deep-dive/02-decisions-and-open-questions.md`.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 7 findings
- Unresolved tensions: 4 findings
- Convention violations: 2 findings
- Posture mismatches: clean

Most important first: **H1, H2, H3, U1, H4, C1, U2, H5, H6, C2, U3, H7, U4, V1.**

## Vocabulary mismatches

- **V1** — "The recording question that was answered in setup" is taken to cover meetings. For a Google Meet join, that question was never asked.
  - Draft location: line 27 ("It follows the recording question that was answered in setup"), line 82 ("as the setup answer says")
  - Reference: calls and meetings have separate settings. `meetings.record_audio` "does not follow the setting for calls" (`docs/meetings.md:944`) and is `false` until set (`settings/schema.ts:1201`). The wizard asks it only where the way in can record, which today means dial-in with Twilio (`recording/paths.ts:34`, `docs/recording.md:46`). For a browser joiner "the question is not asked". The operator would therefore read that they already said yes to something nobody asked them.
  - Question for planner: Is the operator asked anew about the sound of meetings, and what is kept until they answer?

## Hidden assumptions

- **H1** — "Every meeting" is assumed to be limited only by the machine. One receptionist can be in one Google Meet at a time, whatever the settings say.
  - Draft location: line 17, line 21 ("Two meetings at once: up to the limit of the machine")
  - Why this matters:
    - Each receptionist has one Chrome profile (`MB/chrome.ts:33`). A second Chrome on it is refused as in use (`MB/attach.ts:208`, `:294`). Raising `meetings.max_concurrent_meetings` (default 1, `settings/schema.ts:549`) therefore changes nothing for Meet.
    - An event that overlaps a scheduled one is skipped as `busy` when the calendar is read (`meetings/policy.ts:59-62`). The ninth join of a day is held (`settings/schema.ts:548`, `meetings/policy.ts:63`).
    - Staying past the scheduled end makes it worse. The next meeting waits for the seat, and is `missed` ten minutes after its start (`meetings/scheduler.ts:68`, `:75-77`). Back-to-back meetings with one overrun lose the second one.
    - The draft does not say which receptionist holds the switch. Two receptionists with the same calendar would both go.
  - Question for planner: How many overlapping and back-to-back meetings must be covered, and by how many signed-in Google accounts?

- **H2** — "Written while the meeting runs, so a crash costs at most the last seconds" is said of the sound. In Google Meet, the transcript is lost completely in a crash, and the draft does not mention it.
  - Draft location: line 27
  - Why this matters: the words of a joined meeting are held in memory (`recording/control.ts:263`) and stored only when the conversation ends; "nothing is written while the call is live" (`events/sqlite-event-store.ts:3`). After a crash the meeting is closed as `failed` and `lost` (`meetings/store.ts:511-519`) and is not joined again (`docs/meetings.md`, "When Cardea was off"). What is left is sound with no transcript, no notes and no line to press on. The draft promises notes after a crash only for local capture, where segments are already in the file. A meeting that dropped and was rejoined becomes two conversations (`meetings/runner.ts:946`), so two sets of notes; a second drop is not rejoined.
  - Question for planner: What must survive a crash or restart in the middle of a Google Meet, and is a rejoined meeting one record for the notes, the message and the trial?

- **H3** — The sound of the others is assumed to be there to record in Google Meet. By default it is not, and where it is, it can stop halfway.
  - Draft location: line 27; research brief line 7 ("the sound of the others as frames")
  - Why this matters:
    - The page's receivers are installed only when a speech recognizer is chosen and LiveKit does not hear the meeting (`MB/google-meet.ts:509`, `MB/meet-page.ts:1400-1406`). The default is captions (`settings/schema.ts:1202`), where no frame exists. With LiveKit the frames do not come this way either.
    - When recognition fails, the capture is switched off for the rest of the conversation and captions go on (`MB/ears.ts:139-146`). That also happens with more than 16 voices at once (`MB/ears.ts:167`) or a machine about five seconds behind (`MB/remote-audio.ts:70`, `:142`). The sound would end there without anybody noticing.
    - The frames are one stream per receiver, not a mix. Cardea's own voice is left out by design (`MB/remote-audio.ts:1`).
  - Question for planner: In which hearing modes is sound promised, does it cost a speech service, and what does the page show when sound stops but the transcript goes on?

- **H4** — "Not joined: meetings the operator declined, meetings marked private" assumes that Cardea can see both. It is given neither.
  - Draft location: line 17
  - Why this matters: a guest in the calendar contract is an address and nothing else (`contracts/calendar.ts:14-16`), and an event has no field for visibility (`contracts/calendar.ts:51-64`). The Google reader keeps only the email of a guest and drops the answer and the privacy mark (`adapters/calendar/google/events.ts:11`, `:33-49`, `:128`). The feed reader also gives addresses only (`adapters/calendar/ics-feed/parse.ts:115`). As the code is, a declined or private meeting looks like any other, and an assistant in a private one is the worst failure of this feature. The research brief does not list this as missing.
  - Question for planner: Which calendars can give these two facts, and what happens to an event for which they are unknown?

- **H5** — "Dial-in with the phone company the install already has (Plivo)" is offered as a way in. That way does not exist.
  - Draft location: line 47, line 45 ("Two ways, both without a new company")
  - Why this matters: only the Twilio channel can join a meeting by phone (`meetings/joiner-ids.ts:8-9`, `adapters/channel/phone-twilio/adapter.ts:37`); Plivo has no such part. The research brief says only that Plivo has no meeting *sound*. A dialled-in line also cannot report who is there (`adapters/channel/phone-twilio/meeting.ts:736`). So "leaves when the others have gone" and "silence alone does not send it away while somebody else is there" (draft line 19) cannot be decided by phone: it either leaves in a long silence or stays, and pays, for up to four hours. I found nothing in the repository that confirms the limit of two calls.
  - Question for planner: Is Plivo dial-in counted as new work, and what ends such a call when nobody can say who is left?

- **H6** — "Written in parts and put together; nothing is dropped" is about the input. The output is capped, and unproven items are thrown away on purpose.
  - Draft location: line 37
  - Why this matters: besides the 120,000 characters of transcript (`calls/notes.ts:86`), code cuts to 12 topics of 8 points, 60 actions, 20 decisions and a summary of 1,200 characters (`calls/notes.ts:72-77`, `:263-268`). One answer has 8,000 tokens and 90 seconds (`:84-85`). A decision whose words are not found in one line is dropped (`:233-238`), and captions may split a sentence over lines. The message has limits too: Discord takes 2,000 characters, Slack is set to 4,000, Telegram 4,096 (`adapters/channel/chat-sdk/discord.ts:11`, `index.ts:56`, `telegram.ts:25`), and `notify` sends the text as it is, without splitting (`index.ts:299-302`).
  - Question for planner: Which of these limits stay, and is the operator told when something was left out of the notes or of the message?

- **H7** — The trial is assumed to be measurable with what compares notes today. That code cannot answer most of its questions, and it changes one side.
  - Draft location: line 62
  - Why this matters:
    - It adds the action items only the other tool found to Cardea's own list (`core/compare-notes.ts:146-160`), marked as coming from there. After a comparison, Cardea's notes no longer show what Cardea missed, unless the page takes the marked ones out again.
    - It looks for one hour after the end only (`core/compare-notes.ts:96`), and needs a shared name or address and a start within ten minutes (`adapters/notes-source/circleback.ts:20`, `:72-73`). A meeting that Cardea did not get into has no call, so it is never compared: exactly the misses the trial is for.
    - Both whole transcripts go into one request with 30 seconds and 2,400 tokens (`core/compare-notes.ts:48-49`). One of the ten meetings is longer than an hour.
    - "Joined to the end" and "within ten minutes" are not recorded by it, and "agreed action item" has no judge named.
  - Question for planner: Who decides that an item was agreed and missed, and where do the meetings come from that Cardea did not attend?

## Unresolved tensions

- **U1** — The switch joins every event on the operator's calendar, and other people can put events there.
  - Draft location: line 17; line 87 (D170)
  - Tension: D50 (decisions, file line 92) opened joining to anyone who invites the *receptionist*. This widens it to everything on the *operator's* calendars, where a calendar service may add a stranger's invitation without a yes. `every_event` keeps all events without a look at who made them (`calendar/select.ts:48-50`), and a new receptionist joins for anyone (`settings/schema.ts:1193`). A stranger's event can then bring the assistant into a room of their choice, use up the eight joins of the day, or make a real meeting `busy`, since the one already scheduled wins (`meetings/policy.ts:59-62`). Whatever is said there is mailed to the operator as notes. Today nobody goes unless Send is pressed (`docs/meetings.md`, "Your own calendars").
  - Question for planner: Which events count as "a meeting of mine" (accepted, organised by the operator, known people), and which one wins when two overlap?

- **U2** — The plan keeps sound as files, deletes it on objection and adds full-text search. Epic s25 already plans all three, and the draft never names it.
  - Draft location: lines 25-41
  - Tension: s25 has stories for recordings as files (meetings with `meetings.record_audio` included), for an objection that deletes everywhere, and for search "over person, company, notes" on an index of its own (`.pHive/epics/cardea-s25-library/docs/plan.md`, sections 4.2, 4.3, 7 and 9). It is planned, not reviewed by the operator, and says to build nothing until D130 is agreed (its line 4). The research brief lists D130 as a risk, but the draft gives no answer. Two folders, two indexes and two deletion rules are the likely result, and the operator would be asked the same question twice.
  - Question for planner: Which epic owns the files, the deletion rule and the index, and does agreeing to D170 also agree to part of D130?

- **U3** — The goal is that the operator cancels, but the order, the defaults and the trial do not lead there.
  - Draft location: lines 7, 62, 66, 84
  - Tension: "1, 3 and 2 first: they are enough for Google Meet". The trial, however, needs every service the operator uses, all ten joined to the end. With the defaults, dial-in is off (line 84), and the way "on this computer" hears only the computer Cardea runs on (`meetings/capture/sources.ts`, Linux only), which line 56 moves to a small device without a screen. If one of the ten is on Zoom or Teams, the trial cannot pass. On the other hand, sound, search and the import are not measured by the trial at all, yet sound is in the first group. The research brief knows of two short real joins and no full notes of a real meeting (its line 23), so "nearly there" (line 11) is not proven.
  - Question for planner: Which services does the operator really use, and which parts must be there before cancelling, as opposed to pleasant to have?

- **U4** — "Weeks later" and "goes with the meeting after `keep_days`" pull against each other.
  - Draft location: lines 7, 29, 41, 54
  - Tension: after `meetings.keep_days` (30 by default, `settings/schema.ts:550`) the meeting is deleted with its title, organiser, chat and captured segments (`meetings/store.ts:531-532`, `store/migrations/receptionist/0043_meeting_capture.sql:9`). The call with its transcript and notes stays, without a period unless one is set (`settings/schema.ts:1278-1280`). So from day 31 the search finds a line in a meeting without a title or a page of its own, and without its sound. Imported old meetings, if kept as meetings, are past the period on the day they arrive and go with the next sweep (`data-handling/retention.ts:95-96`, `:243`).
  - Question for planner: How long are title, transcript, notes and sound each kept, and from which date does the period of an imported meeting run?

## Convention violations

- **C1** — An objection now destroys more, and it is heard in fewer cases than the draft says.
  - Draft location: line 19 ("'stop recording' still stops it"), line 29, line 73
  - Convention: D51, D97 and D42 (decisions, file lines 94, 180, 76); proposed D130 (4)
    - In a joined meeting the phrases are matched in everything anybody says, addressed to Cardea or not (`recording/host.ts:267`, `recording/stop-detector.ts`). "Stop recording" about a demo or a screen share ends the transcript for good, and with this plan also deletes the hour before it. Anybody in the room can do so.
    - In local capture nobody listens for the phrase: neither `meetings/capture/` nor `core/meetings-capture.ts` uses the detector. Only the operator's press counts, so a spoken objection keeps the sound.
    - The draft does not say what happens to the notes that were sent already, or to the transcript.
    - D97 wants the operator to confirm how everybody was told. A question that appears with "one press" (line 48) has to carry that confirmation to count.
  - Question for planner: Is deleting at once, with no way back, meant for a phrase said to somebody else, and how is an objection noticed in local capture?

- **C2** — The switch and the sending change protected things, and the draft names no approval for either.
  - Draft location: lines 17, 35, 83, 87
  - Convention: D41 and D110 (decisions, file lines 74, 205); the brief's own rule
    - What the switch needs is protected today: `meetings.select`, `meetings.auto_join`, `meetings.stance`, `meetings.max_minutes`, `meetings.record_audio` (`settings/protected.ts:52-69`). Showing calendars is not: `meetings.yours.choose` needs an approval only when it frees busy time (`operations/ops/meetings-yours.ts:220`). If the switch reuses that list, an AI client could widen what is joined.
    - Notes are words from outside. Today's notice holds "counts and a link only, never a line of the notes" (`calls/notes.ts:271-274`), and the morning brief carries outside text only with `include_text`, a protected choice (`brief/daily.ts:4`, `:15`). "The same choice as the morning brief" would send full notes to a place that was chosen for a brief without them.
  - Question for planner: Which approvals does a person give for the switch, and for sending full notes, and does an existing brief destination count as a yes?

## Posture mismatches

Clean.

## Notes

- Claims that hold: only one calendar is read for `every_event`; the page's form has no "only take notes"; `max_minutes` reaches four hours; scheduled end plus five minutes and five minutes of silence end a meeting today (`meetings/behaviour/leave-rules.ts:9-11`); talk that is not meant for the assistant uses up no turns, so the limit on turns does not end a long meeting in the stance `notes`; `install-server` does not install the separate display (`scripts/install-server:126`).
- "One it cannot join is reported before it starts" (draft line 21) is new work: a skipped meeting is only an event `cancelled` today (`meetings/state-events.ts:17`), and lack of memory is known only at the join (`core/meetings-live.ts:408-430`).

## Out of scope (this pass)

No solutions, scores or priorities for the work; each finding ends with a question for the planner.
