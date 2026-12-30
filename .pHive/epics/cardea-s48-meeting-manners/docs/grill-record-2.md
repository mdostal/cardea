# Grill Record — cardea-s48-meeting-manners

**Source draft:** `.pHive/epics/cardea-s48-meeting-manners/docs/design-discussion.md` (as of 40bc49399; only what changed since 70720f772, with its stories and D198 to D200)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 2
**unresolved_count:** 0  (16 when written; answered at the end of section 16 of design-discussion.md)
**Generated:** 2026-12-30T12:21:35-06:00

Read in the code only; nothing was run, and no page of Google's was opened. "Draft" is the design discussion. Code paths are below `apps/receptionist/src/` in this worktree. `quiet:` marks the uncommitted work of the builder in `/pantheon/code/worktrees/cardea/quiet`, as it was at the time above; it is being edited, so its line numbers move. The first record is `grill-record.md`; what it settled is not repeated.

## Summary

From most to least serious. The number is the rank; the letter is the category.

| Rank | ID | Finding |
|---|---|---|
| 1 | H1 | On an ordinary install the assistant does not know the operator's name, so nobody's voice is the operator's |
| 2 | H2 | The name often comes after the words, so the operator's own "be quiet" is treated as a stranger's |
| 3 | V1 | "The operator is there" and "this is the operator" are two rules that disagree |
| 4 | H3 | The matcher takes ordinary sentences for commands, and misses common ones |
| 5 | U1 | "Nothing that lasts" is not true: a guest can send it away and stop it hosting |
| 6 | P1 | A guest with the operator's name can silence it, or lift the operator's quiet, and nobody is told |
| 7 | P2 | What must stay private is already in front of the model when it is asked for something to add |
| 8 | H4 | "The whole conversation so far" is not kept, and what is kept has no speakers |
| 9 | C1 | Several tests pass on a bad result |
| 10 | H5 | The proof by account has no account to compare with |
| 11 | U2 | The best answer to "anything to add?" is a sentence that code removes |
| 12 | C2 | Three places say three things about what the first rehearsal waits for |
| 13 | U3 | A pause closes the speech link, and the link does not come back |
| 14 | U4 | A guest is sent to a host who can do nothing |
| 15 | C3 | The page may do "everything", which D41 and the stories do not carry |
| 16 | H6 | The chat cannot tell old lines from new ones to the minute |

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 6 findings
- Unresolved tensions: 4 findings
- Convention violations: 3 findings
- Posture mismatches: 2 findings

## Vocabulary mismatches

- **V1 (rank 3)** — "The operator" is recognised by one rule in section 4 and by a stricter one in section 3.
  - Draft location: line 42 (one tile with the name says *seen*) against line 23 (*likely* also needs the meeting to come from the operator's calendar, or to be sent for by them); s48-be-quiet line 16.
  - Reference: `quiet:meetings/operator-there.ts:79-82` asks for the tile only; `quiet:meetings/behaviour/commands.ts:70` asks for `sentByOperator` as well.
  - Why this matters: a guest invites the assistant, and the operator is there under their name. It listens because the operator is *seen*, and then refuses the operator's "be quiet" and says to ask the operator. "I am here" pressed on the page does not help either: line 23 does not name it.
  - Also: a meeting reached by phone names nobody (`adapters/channel/phone-meeting/legs.ts:673`), so there the operator is always *unknown*. The order "by voice" cannot hold in a Zoom or Teams meeting that is dialled into, and the draft does not say so.
  - Question for planner: does a pressed "I am here", or being *seen*, make the one tile with the name *likely*? What does the operator hear in a dial-in when they ask for quiet?

## Hidden assumptions

- **H1 (rank 1)** — The draft assumes that the operator's shown name is known.
  - Draft location: line 23 ("one of the operator's names"), line 42 ("or the name of the connected account").
  - Code: `meetings.cover.operator_names` is empty by default (`settings/schema.ts:1351`). The Google sign-ins ask for the calendar only (`adapters/calendar/google/settings.ts:13-15`); no code asks Google for a profile, a name or an id. A connected account is known by its address, not by a name.
  - Why this matters: with no name, `whoSpoke` answers `other` for everybody (`quiet:commands.ts:66-71`). On a default install the main sentence of the story, "Robin, be quiet for the rest of the call", does nothing when the operator says it. The tests set a name and will not notice. The same gap empties the sign in line 42.
  - Question for planner: where does the name come from, and who is asked for it before the first meeting? What does the page say while there is none?

- **H2 (rank 2)** — The draft assumes that a voice has its name when the words arrive.
  - Draft location: line 17, line 19 ("a voice without a name"); s48-be-quiet lines 11 and 16.
  - Code: the sound that Meet decodes itself is tapped without an owner (`adapters/channel/meet-browser/remote-audio.ts:188`), so the recognizer's line has no name of its own. It borrows one only from a caption that is *already waiting* (`adapters/channel/meet-browser/ears.ts:188-191`). A caption waits until it stood still for 600 ms (`meet-page.ts:1222`, `1258`) and is read every 200 ms. If it comes after the recognizer, it is matched and dropped (`ears.ts:281-282`, `98-122`): the line has gone out as "Participant" and is not named later.
  - Under three words the two texts must be equal (`ears.ts:43`), so "Robin, quiet" gets no name when one side writes "Robyn". With captions off there is never a name.
  - Why this matters: this is the failure the epic was made for. The operator asks for quiet, is taken for a stranger, and hears "Please ask ... or the host for that." The second time they hear nothing at all, because that line is said once (`quiet:behaviour.ts`, `hearCommand`). In both cases it goes on talking.
  - The page does show who is speaking while a caption is still being written, and other code already reads that (`google-meet.ts:269-272`).
  - Question for planner: how long may a command wait for its name, and what does the assistant do meanwhile? How often does a name come too late in our own meeting? Is a request without a name, in a meeting where the operator is seen, really "anybody else"?

- **H3 (rank 4)** — The draft assumes that a fixed matcher tells a command from ordinary talk.
  - Draft location: line 28; s48-be-quiet lines 14, 15 and 17.
  - False hits, read in `quiet:meetings/behaviour/quiet-phrase.ts`:
    - *Speak again without its name.* Lines 111-113 take "You can speak now" at any time, without its name and outside the ten seconds, against line 28 of the draft. The operator says it to a guest, and the quiet is over.
    - *"Give me a second."* Lines 25 and 32 make it a pause. It is the usual answer to a question of the assistant's own, so within ten seconds it counts without a name. A guest looking for a date hears "Please ask ... or the host for that."; said by the operator, it silences the assistant for three minutes.
    - *"Robin, just listen for a minute."* Lines 33 and 101 are tried first, so it becomes notes for the rest of the meeting and not a pause.
    - *"Be quiet for ten minutes."* It ends after three (line 36). "For twenty minutes" is not in the list, and with its name it holds for the rest of the call.
  - Misses: "Robin, stop.", "Robin, that's enough." and "Shush, Robin." are no command. A misheard name counts only from s48-not-mine on (draft line 92, s48-not-mine line 15), which is built later.
  - After "Robin, just take notes" by voice, "you can speak again" does nothing (`quiet:behaviour.ts`, `hearCommand`: only a quieted assistant can be lifted), against s48-be-quiet line 15.
  - Question for planner: does "speak again" need its name? Is "give me a second" a command at all? Does a time that was said count? Which command lifts "only take notes"?

- **H4 (rank 8)** — "The model gets the whole conversation so far, also what was said while it was quiet."
  - Draft location: line 55; s48-anything-to-add line 13; s48-be-quiet line 13.
  - Code: a turn that is not answered only moves a clock (`meetings/behaviour/behaviour.ts:797-804`; `packages/conversation/src/loop/conversation.ts:1390-1392`); the model never sees it. The builder now keeps such turns, but only while it *listens*, up to 12,000 characters with the oldest dropped first (`quiet:behaviour.ts`, `MISSED_MAX_CHARS`, `passBy`). That is roughly a quarter of an hour of talk. Taking part or hosting in a group, what is not said to it is still lost.
  - The kept lines have no speakers, and names on lines come with s48-who-spoke, much later. "A question of the guest that was passed over" needs to know who asked and who did not answer.
  - Question for planner: what is the least the answer must know after an hour? Does this story wait for the names, or drop the points that need them?

- **H5 (rank 10)** — The draft assumes the operator's own id can be compared with Google's list.
  - Draft location: line 22; s48-operator-proof lines 11 to 13.
  - Code, what is there: the people of a conference can be asked for (`adapters/meeting-transcript/google-meet/api.ts:239-242`), and nothing in the request needs the conference to be over.
  - Code, what is missing:
    - the id is thrown away when the answer is read, only the shown name stays (`api.ts:62`, `72`);
    - the operator's own id is stored nowhere, and no scope that would give it is asked for (see H1);
    - the right to read is a separate, optional consent, off until somebody gives it (`google-meet/settings.ts:12-15`), and it is stored without the account that gave it (`settings.ts:20-31`). Given by the assistant's own account, "the connected account" is the assistant.
  - Holes after the list is read: the list keeps people who have left (`api.ts:70-71`), and the match to a tile is again by shown name. If the operator leaves and a guest takes the name, there is one tile and one id until the list is read again. An operator with a laptop and a phone in the room has one id and two tiles, and is never proven.
  - Question for planner: which account is the operator's, and how is its id learned? Does somebody leaving also cause a new reading? Is this story worth its place before 6 January, when *proven* allows nothing that *likely* does not (line 26)?

- **H6 (rank 16)** — The draft assumes chat lines have a usable time.
  - Draft location: line 32; s48-chat-commands line 14.
  - Code: where Meet shows no exact stamp, the time is read from the label, to the minute (`adapters/channel/meet-browser/chat.ts:29-40`). The reader forgets what it has seen when it is made again after a return (`chat.ts:67`). A line is known by author, minute and text (`chat.ts:73`), so "Robin, quiet" twice in one minute is one line.
  - Also: the author is a shown name, and the chat is read only in one of the two browser modes (`adapters/channel/meet-browser/descriptor.ts:326`).
  - Question for planner: what happens to a command written in the minute it joined or came back? Is the second "quiet" of a minute a new command?

## Unresolved tensions

- **U1 (rank 5)** — "Anybody else: nothing that lasts" against what guests can do today.
  - Draft location: line 19, and line 17 (leaving is the operator's, "as it works today"); D199.
  - Tension: today anybody can send it away for good (`meetings/behaviour/leave-phrase.ts:1-6`, D26), and the builder's table keeps that (`quiet:commands.ts:35`). While it covers for the operator, anybody can stop it hosting for the rest of the meeting (`meetings/behaviour/behaviour.ts:729-738`). So a guest may not ask for quiet, but may ask for more than quiet. "Robin, please leave" is also what a guest says next when the first request was refused.
  - Question for planner: are leaving and "stop hosting" written exceptions, or do they follow the table? If exceptions, D199 has to name them.

- **U2 (rank 11)** — A question the guest asked is one of the points to give, and questions are removed.
  - Draft location: line 55 ("a question of the guest that was passed over") against line 57 ("code takes questions out of its answers while it listens"); s48-with-me line 13.
  - Tension: "They asked when you can start?" is a question to the filter, so the best point is dropped and the answer may be empty.
  - Question for planner: does the filter spare a reported question, or must the point be made as a statement, and who checks that?

- **U3 (rank 13)** — "Goes on as before" against "its link is closed from that moment".
  - Draft location: line 28; s48-be-quiet line 14 against line 22.
  - Tension: once the link of a speech-to-speech model is closed because it only listens, it does not come back in that conversation; captions are its turns from then on (`meetings/text-session.ts:269-274`; `adapters/voice-runtime/gemini-live/meeting.ts:49-57`). After a pause of three minutes it answers by another path and with the other configured voice. The host's harmless pause (line 18) does the same.
  - Question for planner: is that acceptable and written down, or is the link opened again after a pause?

- **U4 (rank 14)** — The one line sends people to a host, and the host has no power yet.
  - Draft location: line 19 ("ask the operator or the host"), line 34, line 89 (host-pause comes after 6 January); s48-host-pause line 14.
  - Tension: until then nobody is recognised as host (`quiet:commands.ts:55-56`). The guest asks the host, the host asks the assistant, and it says nothing, because the line was used up. Section 11 does not count this line as allowed (line 84), so a script would call it a fault.
  - Question for planner: what does the line say while no host can be recognised? Does a second person get it too? Is it on the allowed list?

## Convention violations

- **C1 (rank 9)** — Tests that a bad result would pass.
  - Convention: absent evidence is not a pass (`.claude/rules/pantheon-ways-of-working.md`, section 1).
  - s48-first-rehearsal line 16 counts words that were *not* allowed. An assistant that is deaf or mute scores 0 in three of the four scenes. Nothing demands an answer to its name, an "Okay." within a time, or that it was the operator's *voice*, and not the page, that made it quiet.
  - s48-first-rehearsal line 14 has a guest with their own name. A guest who joins under the operator's name (P1) is not played.
  - s48-anything-to-add lines 11, 12 and 15 judge what a model says. The meeting tests script the model's answers, so they show only that the script came out. "Answers differ" also holds for two wrong answers, and "says so in one short sentence" for an assistant that never finds anything. No rehearsal contains this question.
  - s48-be-quiet line 11 passes in a rig where every line comes with its name (H2).
  - Question for planner: which of these run against a real model and a real meeting, with what limit? Which positive result does each quiet scene require?

- **C2 (rank 12)** — The order is written three ways.
  - Draft location: line 84 (the first rehearsal comes "after the first six and the proof of the operator"), line 89 (that proof is "aimed for, not promised"); s48-first-rehearsal line 8 and epic.yaml line 63 (no such dependency).
  - Convention: stories run by `depends_on`.
  - Why this matters: the rehearsal is the gate for a meeting with outsiders. By one reading it cannot happen before 6 January; by the other it happens without a named part.
  - Question for planner: is the proof of the operator part of the gate?

- **C3 (rank 15)** — "Everything, also a free sentence of instruction" on the page, command line, API and MCP.
  - Draft location: line 16.
  - Convention: D41. A louder stance needs a person's yes, and an API or MCP call only creates a pending approval (`operations/ops/meetings-stance.ts:62-63`, `100`; `CLAUDE.md`). "Speak again" by one tap (line 30) is louder too.
  - Also: no story builds the free sentence, and nothing says how it is kept below the fixed rules or how long it holds.
  - Question for planner: which commands wait for a yes, and on which surface? Is the free sentence in this epic?

## Posture mismatches

- **P1 (rank 6)** — "A mistake there is harmless" does not hold when the operator is away.
  - Draft location: line 26, line 101; D200.
  - Posture reference: strict trust boundary (`CLAUDE.md`); `docs/meetings.md:326` (a matching name gives no authority to give commands).
  - Case: the operator sent it to run a meeting and stays away. A guest joins under the operator's name. There is one tile with it, so they are *likely* (line 23). They can silence the run for good, and lift a quiet that the operator set on the page. The message about it goes out only when "somebody *other than the operator*" did it (line 28), so the operator hears nothing. The same person also counts as *seen*, which makes it listen (line 42).
  - The other way round, a second tile with the name takes the operator's own voice away: the page joins equal names into one (`meet-page.ts:1114`), the count then does not fit, and nobody is recognised. That fails on the safe side, but a guest can cause it.
  - Question for planner: does an answer "I will not be there" take the voice commands away? Is the operator told of every voice command that rests on a name only? May a name lift what the page set?

- **P2 (rank 7)** — Private material is kept out of the answer by asking the model.
  - Draft location: line 55 ("Never what only the operator may know"), line 53; s48-anything-to-add line 14.
  - Posture reference: D38 and D58: code, not the prompt, decides what a receptionist can say.
  - Code: the contact's memory goes into the turn (`channels/host.ts:736-745`, `938`). The research on a guest is kept out only while the old, narrow sign is true (`meetings/findings.ts:99`, `meetings/research-policy.ts:38-40`, `core/meetings-live.ts:1040`), and the draft keeps that sign on purpose. In the very case of the brief, `meetings.operator_address` is not set. So the operator sits there with the guest, and the findings are in front of the model when it is asked aloud for something to add.
  - "A fact it may tell this guest" (line 55) also opens the door beyond *this* conversation.
  - Question for planner: what exactly is the input of this answer, as a closed list? Is it the same conversation, or one that never held memory and research?

## Notes

Checked and in order:

- The builder's module reads who may do what from one table, and nothing said in the room can change it.
- Words that are a command stop the running line at once, also for a guest (`quiet:behaviour.ts`, `mayInterrupt`).
- Two people with the operator's name are never the operator by voice.
- What is caught up on goes in as counted, so it does not use up the turns of the meeting.

Smaller things, not counted:

- `quiet:core/meetings-live.ts` still uses the earlier form (`toldQuiet`, `quieted`) while `behaviour.ts` has `told`, `quiet` and `whoSpoke`. Until `whoSpoke` is passed in, everybody is `other`.
- `quiet:test/meetings/be-quiet.test.ts` and `quiet-phrase.test.ts` still test the older rule, in which anybody could quiet it. They have to change on purpose.
- D98 itself does not mention its new exception; only D199 does.
- Whether a shared screen appears as one more name, and so makes the list of people incomplete, was not checked. If it does, the operator loses their voice commands while somebody shares.
- Whether Google answers for a meeting that is still running, and for whom, is not shown by anything in the repository. s48-operator-proof line 16 asks for it, last; the rest of the story depends on it.

## Out of scope (this pass)

Grill does not propose solutions, score quality, gate work or decide the order of repair. Each finding ends with a question for the planner; the draft is revised, or a deviation is accepted in writing.
