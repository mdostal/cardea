# Grill Record — cardea-s48-meeting-manners

**Source draft:** `.pHive/epics/cardea-s48-meeting-manners/docs/design-discussion.md` (as of 70720f772, with the eleven stories and the rehearsal)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 1
**unresolved_count:** 0  (15 when written; answered in section 16 of design-discussion.md)
**Generated:** 2026-12-30T11:49:15-06:00

Read in the code only; nothing was run. "Draft" is the design discussion, "brief" the research brief. Code paths are below `apps/receptionist/src/` unless they begin with `test/` or `docs/`. The order that stands above the plan: *when the operator is in the meeting themselves, the assistant only listens and takes notes, and speaks only when addressed by name.*

## Summary

From most to least serious. The number is the rank; the letter is the category.

| Rank | ID | Finding |
|---|---|---|
| 1 | H1 | The signs that say "the operator is there" are empty in the ordinary cases, probably also in the one that went wrong |
| 2 | U1 | "Only by name" has an exception that code itself opens after an answer |
| 3 | H2 | Most text rules do not run in a spoken runtime that answers by itself |
| 4 | U2 | Listening from the start switches Cover for me off, and "take part" later does not bring it back to talking |
| 5 | V1 | "A stance chosen for the receptionist wins" puts an old general setting above the order |
| 6 | H3 | s48-all-heard needs to know who spoke, which comes much later, and one loss of words is still in the code |
| 7 | U3 | "Not a word after it" collides with the duty to tell newcomers, and two of its "fixed answers" are not there |
| 8 | H4 | No track has an owner on the present sound path, and a track is not a person |
| 9 | H5 | Setup interviews and calls the assistant is meant to run are not mentioned |
| 10 | P1 | A shown name, which anybody can type, would mark lines as the operator's own |
| 11 | H6 | "Operator attends" is also read by three other features |
| 12 | U4 | Every sentence without an end mark gets slower, and only the others are measured |
| 13 | V2 | "Once" has three meanings, one breaks two tests, and a direct question about languages gets silence |
| 14 | C1 | The first rehearsal gates the next real call, but the order of the stories does not allow it |
| 15 | C2 | "One migration at most" does not hold |

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 6 findings
- Unresolved tensions: 4 findings
- Convention violations: 2 findings
- Posture mismatches: 1 finding

## Vocabulary mismatches

- **V1 (rank 5)** — "Chosen" means two things: a choice for this meeting, and a general setting made long ago.
  - Draft location: line 15 ("With `stance` on `auto` it is then `notes` ... A stance chosen for the meeting, its calendar or the receptionist wins"); s48-with-me line 14; D198 in epic.yaml line 14.
  - Code: `meetings/stance-choice.ts:99-106` returns the receptionist's `meetings.stance` as the last step; `settings/schema.ts:1314` turns "never set" into `auto`, so after reading nobody can tell a chosen `auto` from none. `docs/meetings.md:531` says an earlier choice stays.
  - Why this matters: a receptionist once set to `host` or `meeting` goes on running every meeting the operator sits in. The order is broken by a setting that never spoke about the operator being there. And an `auto` chosen for one meeting by hand is, by the same sentence, both "wins" and "becomes `notes`".
  - Question for planner: does only a choice for this meeting or its calendar beat the order, with the general one below it? What does a chosen `auto` mean, and what happens to installs that have `host` stored today?

- **V2 (rank 13)** — "Once" is "per meeting and person's script" in the draft, "once in the meeting" in the story and "once" in D199. "What the model says about languages" also covers an answer somebody asked for.
  - Draft location: line 38 ("Said once per meeting and person's script"); s48-language-once lines 12-13.
  - Code: today's line is already once per script (`meetings/behaviour/behaviour.ts:535-538`, `777-787`). "One burst: nothing is said" contradicts the branch for a sure transcriber (`behaviour.ts:778`), held by `test/meetings/behaviour.languages.test.ts:81`. After the line, that script counts as words and goes to the model (`behaviour.ts:537`; same test, "Then that person is answered"); together with the shipped rule (`screening/rules-text.ts:156`) this is a second way to the repeated line that brief row 3 does not name.
  - Why this matters: "Robin, do you speak German?" is a fair question by name. The only true answer is the sentence that is dropped, so the guest gets silence.
  - Question for planner: which "once" holds? Does the sure first sentence stay? What goes to the model after the line was said? Who answers a direct question about languages?

## Hidden assumptions

- **H1 (rank 1)** — The draft assumes the four signs are there when the operator is. In ordinary cases none of them is.
  - Draft location: lines 9-13; brief row 1 (line 10) and line 25; s48-with-me line 11.
  - Code, sign by sign:
    - *Sign 2.* A calendar is written down only by "Send" (`core/your-calendars.ts:573`, `586`) and by "Take notes in my meetings". "Send" for a meeting already planned returns before it writes one (`your-calendars.ts:555-557`); letting in a held one does too (`562-569`). A meeting the assistant was also invited to is left out of the notes marks (`meetings/notes-sync.ts:144-155`, `docs/meetings.md:109`) and keeps its own stance. An event read with `meetings.select` `every_event` has no calendar either.
    - If the meeting of brief row 1 had carried the notes mark, this code would have made it `notes` already, unless another stance was chosen for it (`meetings/stance-choice.ts:104-105`, `core/meetings-live.ts:2016-2020`). The brief does not say which way it came, so it is not shown that sign 2 would have caught it.
    - *"Did not decline".* The answer exists only on the event read (`contracts/calendar.ts`, `answer`); the stored meeting has none, and calendar feeds, Cal.com and Calendly never say it (`docs/meetings.md:105`).
    - *Sign 3.* `meetings.cover.operator_names` is empty by default (`settings/schema.ts:1351`) and belongs to a feature that is off by default (`1349`); the match is exact (`meetings/cover/presence.ts:62`).
    - *Sign 4.* "I am here" is refused where cover is off (`core/meetings-live.ts:2352-2353`).
    - *Joined by hand* there is no invitation, and a dial-in by phone reports nobody (`adapters/channel/phone-meeting/legs.ts:673`): no sign at all is left.
  - Why this matters: with `operator_address` unset, as in the real case, the story can be built, pass its tests and still not hold the order. An operator who comes late to a meeting joined by link is not noticed.
  - Question for planner: by which way did that meeting enter the store? What does the assistant do when it has no sign: run the meeting, or listen until somebody calls it? Is the operator asked for their name and address, or are they taken from the connected account?

- **H2 (rank 3)** — The draft assumes one set of rules reaches every runtime.
  - Draft location: line 25 ("a fixed matcher does, in code"), lines 30-35, 38, 41, 44, 56; s48-be-quiet line 17; s48-not-mine line 16 ("the same rules hold; the tests run against each").
  - Code: a speech-to-speech conversation never calls its handler (`channels/realtime-taps.ts:1-5`), and there sit the group rule, the language check, the fragments, the shaping of replies and the name read-back (`meetings/behaviour/behaviour.ts:661-945`). The meeting's own tap only notes a time (`behaviour.ts:966-976`). In the Gemini way raw sound goes to the model whenever `mayInterrupt()` without text is true (`adapters/voice-runtime/gemini-live/meeting.ts:94-106`); words are asked first only when it is already in addressed mode (`127-133`).
  - Why this matters: taking part or hosting there, "Sam, do you have the numbers?" is answered before code has read it. Only the head count can work, as it needs no words. Holding half a sentence, dropping a language sentence and replacing a refusal have no place to stand. Only listening is safe, because the link is closed (`gemini-live/meeting.ts:51-58`).
  - Question for planner: for each rule, which runtimes hold it before the first sound, which only cut it off after, and which cannot? Is such a runtime allowed in a meeting with more than one other person?

- **H3 (rank 6)** — s48-all-heard assumes the page can say which person was not heard.
  - Draft location: line 22; s48-all-heard lines 11-15; epic.yaml lines 18-22 and 58-62; brief row 0 (line 9, "Mended").
  - Code: a look carries one yes or no for "somebody else speaks" (`contracts/meeting.ts:176-181`, `adapters/channel/meet-browser/meet-page.ts:1178`), not who. "Not one word of theirs" needs names on lines, which is s48-who-spoke. While lines are "Participant" (brief row 6), every speaker looks unheard and the message is false.
  - Code, still losing words: a caption that waits for the recognizer is dropped when *any unnamed* voice was recognized around then (`adapters/channel/meet-browser/ears.ts:287-292`, `recognized.get('')`). With two people, one unheard and the other unnamed, the captions that should fill in are exactly those thrown away. The fallback to captions switches the recognizer off for everybody (`ears.ts:145-151`), not for one person.
  - The rest of criterion 1 is there: `test/adapters/meet-browser/page-sound.test.ts:71-76` plays each of the three outputs, though for the recording path, not for `remote-audio.ts`, and not two at once.
  - Question for planner: does the watch move behind s48-who-spoke, with only the test and the caption rule in front? What does it do while names are missing?

- **H4 (rank 8)** — The draft assumes some tracks have an owner, and that a track is a person.
  - Draft location: line 50 ("the tile that owns the track", "by track where Meet keeps one track per person"); line 35; brief row 6 (line 15); s48-who-spoke lines 12 and 15; s48-not-mine line 12.
  - Code: once Meet decodes in its worklet, only those outputs count (`adapters/channel/meet-browser/remote-audio.ts:141`), and they are tapped with no streams (`remote-audio.ts:188`, `[]`). `speaker()` looks for an owner by track id, stream or `srcObject` (`95-106`), so it finds none: names come from captions only (`ears.ts:188-191`). The outputs are "one for each voice heard at once" (`remote-audio.ts:176-177`), places and not persons.
  - Why this matters: the first step of trust never happens, and "Speaker 1" and "Speaker 2" can be one guest in two places, or two guests in one. If two unnamed tracks make a group, a single guest is suddenly not answered, against s48-not-mine line 13. `test/meetings/behaviour.speakers.test.ts:47` ("a voice without a name is not a second person, so it keeps answering") holds the opposite. The head count has the same weakness on ways in that count another recorder as a person (`docs/meetings.md:531`).
  - Question for planner: is there any proof that an output stays with one person? If not, does anything besides "Somebody" and the head count remain, and which test is changed on purpose?

- **H5 (rank 9)** — The draft assumes the operator in a meeting is always a host with guests.
  - Draft location: lines 9-17, 25 ("in every stance"), 41 and 44; no line names setup interviews, or meetings the assistant itself organises.
  - Code: in a setup interview the operator is the only other person and it must talk; this rests on `interview` checks one by one (`meetings/behaviour/behaviour.ts:327-328`, `377`, `386`, `501`) and on the stance `host` given at the start (`core/meetings-live.ts:1012`). It has its own refusal line (`intake/lines.ts:40`), and short answers count there however long they took. With `auto`, a call booked by the receptionist is hosted (`meetings-live.ts:927-930`, `meetings/behaviour/stance.ts:28-31`).
  - Why this matters: an expected operator, the new holding time, "be quiet" and the silent refusal would each reach the interview unless it is taken out. A booked call that also stands in the operator's calendar turns from hosted to silent, with a guest waiting for the host.
  - Question for planner: which rules hold in a setup interview? Is a call the assistant organised still its own to run when the operator's calendar shows it too?

- **H6 (rank 11)** — The draft assumes the answer to "is the operator there?" is read by the stance only.
  - Draft location: line 9 ("gets one answer in one module"); brief line 32.
  - Code: `operatorAttends` also lets the internal assistant sit in on every attended meeting (`meetings/companion/store.ts:107`), keeps the prepared findings out of a hosted call (`meetings/research-policy.ts:38-40`, `core/meetings-live.ts:1040`) and stops putting people through (`meetings-live.ts:1154`).
  - Why this matters: with calendars as a sign, a second assistant would begin to sit in on meetings where it never did, by the way, on an update.
  - Question for planner: does each of the three take the wider meaning, the old one, or "seen" only? Which test holds that?

## Unresolved tensions

- **U1 (rank 2)** — The order says "only when addressed by name"; the plan keeps an answer without the name, and two fixed questions.
  - Draft location: line 4 against line 19 ("only an answer to a question it asked in its last reply counts") and line 68; line 35 (always for it); s48-with-me line 13; the rehearsal counts to zero (line 56).
  - Tension: the way back in is a question, and code asks one by itself. When a name was given, it adds "Did I get that right: ...?" to its answer (`meetings/behaviour/behaviour.ts:937-942`) in every stance. Nothing in `notes` keeps the model's own questions out of `shape` (`500-532`). `isAddressed` then takes *any* words of *anybody* for 20 seconds (`meetings/behaviour/addressed.ts:68-72`), also what one guest says to another. "It is told not to ask" is a request to a model, not a rule in code (D38).
  - Also: "are you a person?" without the name is not let through today (`behaviour.ts:797-804` does not ask `asksIfPerson`), and between two guests it may not be meant for the assistant.
  - Question for planner: may it ask a question at all while it only listens? If yes, who may answer, for how long, and has the operator agreed to this exception from the order?

- **U2 (rank 4)** — "Listen from the start" and "take part when needed" exclude each other in the code.
  - Draft location: line 15 ("Cover for me keeps its own rules"), line 17 ("with a button that sets the stance for this meeting"); s48-with-me lines 16-17.
  - Tension, cover: it is attached only when the meeting is *not* `notes` as it begins (`core/meetings-live.ts:943-950`), and stepping in is refused while it listens (`meetings/behaviour/behaviour.ts:1195`). An expected operator is exactly the case cover is for, so expected → `notes` switches cover off without a word.
  - Tension, the button: addressed mode is fixed when the meeting begins if the operator attends (`behaviour.ts:376-378`), and a new stance does not lift it (`384`, `1010-1023`). After "take part" the guests would still get no answer without the name.
  - Also: the operator's messages are lines of text (`core/meetings-live.ts:1423`), without a button; only the page and pushes have those. A louder stance needs a person's yes (`operations/ops/meetings-stance.ts:62-63`, `100`; D41). Cover already asks a late operator in this way (`meetings/cover/live.ts:88-105`), so this is a second ask with a fixed five minutes beside `cover.after_minutes`.
  - Question for planner: which of the two is worked out first? Does "take part" lift addressed mode? Why is this not Cover for me with another default?

- **U3 (rank 7)** — Total silence after "be quiet" stands against what must be said.
  - Draft location: line 25; s48-be-quiet lines 11, 13, 15 and 16; s48-opening line 14.
  - Tension, newcomers: "not a word after it" leaves out people who come later. Telling them is not a setting (D51), and today it is said even when it only listens (`meetings/behaviour/behaviour.ts:1166-1193`, `meetings/voice-gate.ts:13`).
  - Tension, the matcher: "with its name or right after it spoke" and "said to somebody else changes nothing" cannot both be met by fixed words. "Please stop talking" right after its answer may be for a child in the room.
  - Tension, the answers: there is no fixed answer to "are you a person?" in a normal meeting. `asksIfPerson` only gives a right to speak (`behaviour.ts:335-339`), the words come from the model; the fixed line belongs to the assistant that sits in (`meetings/companion/sit-in.ts:69-70`). In today's silent state that question gets nothing, held by `test/phone/plivo-meeting.stance.test.ts:75-81`.
  - Also: "Robin, you can talk again" is open to anybody. When the operator asked for the quiet, any guest can undo it. Nothing tells the operator that a guest silenced an assistant that was running the meeting.
  - Question for planner: which lines still pass, by name? Who may lift the quiet the operator asked for? Is this the stance `notes`, today's `silent`, or a fourth state beside `coverStopped`?

- **U4 (rank 12)** — "Wait until they are done" against "the speed stays", measured on the sentences that do not change.
  - Draft location: line 41 (1.2 s "with nothing suspicious"), line 64 (100 ms "for sentences with an end mark"); s48-let-them-finish lines 13 and 15.
  - Tension: each turn without an end mark pays 1.2 s or 3 s, and nothing says how many turns those are for each recognizer. It comes on top of waiting that is there already: captions stand still for 600 or 1,800 ms (`adapters/channel/meet-browser/meet-page.ts:1222-1223`, `1258`), and the recognizer has up to 3 s to end a turn (`adapters/channel/meet-browser/ears.ts:125`). PANT-4120 was won on phone calls (`adapters/channel/phone-plivo/media.ts:283`), so it is no baseline for a meeting.
  - Also: "two people's pieces are never joined" needs to know who spoke, but the story depends on s48-not-mine and not on s48-who-spoke. Two unnamed voices are one label today.
  - Question for planner: what is the share of turns without an end mark, and what may the median for *them* be? What joins or parts two "Participant" pieces?

## Convention violations

- **C1 (rank 14)** — The gate for the next real call is not in the order of the stories.
  - Draft location: line 59; epic.yaml lines 73-77; s48-rehearsal lines 8 and 11.
  - Convention: stories run by `depends_on`, and a story is done when its criteria are. s48-rehearsal depends on the last stories, so its first criterion, meant to be met after six, cannot be met before all eleven. Nothing in the code or in a story keeps the assistant out of an outsider's meeting until then.
  - Also: the first criterion ("no word of the assistant after its opening except to its name") is broken by things the plan allows: the notice to whoever comes later, "Okay.", and an answer to its own question. A rehearsal in which the guest comes before the operator, or the operator comes late, is not named, though that is when the stance must change.
  - Question for planner: is the first rehearsal a story of its own after the six? What exactly is counted as an allowed word? Who holds the next real call back, and how?

- **C2 (rank 15)** — "One migration at most" is not what the stories need.
  - Draft location: line 73.
  - Convention: one branch and one pull request per story (epic.yaml line 11), each migration under its own number.
  - Code: new words for a gap need the table rebuilt, as `why` is a closed list (`store/migrations/receptionist/0090_listen_or_run.sql:19-29`): s48-quiet-or-deaf. "Will you be there yourself?" needs a place beside `meeting_sent_for` (`meetings/sent-for.ts:13-19`): s48-with-me. A quiet that outlives a restart needs one with the run: s48-be-quiet line 16. A stored calendar answer would be a fourth (H1).
  - Also: 0099 is the number `test/store/migrate.test.ts:229`, `239` and `293` plant as "not shipped"; the first real 0099 breaks them.
  - Question for planner: which story ships which number, or do they share one that lands first?

## Posture mismatches

- **P1 (rank 10)** — A name anybody can type becomes proof of who the operator is.
  - Draft location: line 12, line 50 ("The operator is marked '(you)' by the signs of section 2"); s48-who-spoke line 13.
  - Posture reference: strict trust boundary, outside text is data (`CLAUDE.md`). Cover for me uses the shown name only to do *less* (`meetings/cover/presence.ts:1`), and `docs/meetings.md:326` says that anyone can change a display name, so a match grants no authority.
  - Why this matters: going quiet because of a name is harmless. Marking lines "(you)" in the transcript and the notes is not: a guest who calls themselves "Sam Sample" gets their promises written down as the operator's, and `operator` is an owner of action items (`calls/notes.ts:28`). Signs 1 and 2 only say *expected* and name no voice at all, so they cannot mark a line.
  - Question for planner: which sign is good enough to mark a line, and how does the mark show that it rests on a shown name only?

## Notes

Checked and true in the brief: only the first output was connected before 0948c09db, and all are now; `operator_address` is the only thing `expectedPeople` knows; the group rule starts above two people; `isFragment` lets a cut after a whole word pass; `guard.verdict` and `conversation.signal` carry no check. The guard does know the check (`packages/conversation/src/safety/guard.ts:385-392`), so s48-refusal mostly has to pass it on; `reason` alone already narrows it. No place for a request to be quiet was found outside cover.

Smaller things, not counted:

- "Operator address" is the https address of the operator's page in `.pHive/CONTEXT.md:31`; line 10 of the draft means the email address `meetings.operator_address`. Write the whole key.
- s48-notes-cut changes `NOTES_RULES_TEXT`, which writes the notes of phone calls too (`calls/notes.ts:120-124`), while line 6 of the draft leaves phone calls out. "Even small ones" was put there on purpose (PANT-3400), and "I cannot hear you" is a real complaint on a setup call.
- Fixed gap words are put *after* the summary today (`core/call-notes.ts:49-50`), and a dropped connection is already told (`calls/gaps.ts:95-96`). Only "removed" and "asked to leave" are missing.
- s48-all-heard, s48-quiet-or-deaf and the present `not_heard` with its message (`meetings/deaf.ts`) write about the same stretches. One stretch could get two lines and two messages.
- s48-be-quiet waits for s48-all-heard without a reason in the code.
- Listening on this computer has its own notice, transcript and `operator` track (`core/meetings-capture.ts:1-25`). The draft should say that it is out, or that sections 8 to 10 hold there too.
- Two receptionists are never in one meeting (`core/meetings-live.ts:384-386`), so that case needs no rule. The assistant sitting in (`meetings/companion/sit-in.ts`) has its own gate, which "talk again" must not open.

## Out of scope (this pass)

Grill does not propose solutions, score quality, gate work or decide the order of repair. Each finding ends with a question for the planner; the draft is revised, or a deviation is accepted in writing, before the stories are built.
