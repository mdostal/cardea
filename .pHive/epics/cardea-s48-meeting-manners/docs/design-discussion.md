# Design discussion: manners in a meeting

## 1. Goal
The assistant behaves in a meeting like a good colleague who takes the minutes: it says once who it is, then listens. The order that stands above this plan: when the operator is in the meeting, it only listens and takes notes, and speaks only when addressed by name. A meeting it is sent to run alone, it runs; there it does not answer what is not meant for it, and lets people finish.

Not in this epic: phone calls, setup interviews (they are taken out of every rule below, and a test holds that), listening on this computer without a meeting page, new ways into meetings, faces.

## 2. Everybody is heard (s48-all-heard)
Being called by name helps only somebody who is heard. The sound of all three outputs is connected since PANT-4250; the path that listens (`remote-audio.ts`) gets its own test, two voices at once. One loss is still in the code: a caption is thrown away when *any* voice without a name was recognized around then (`ears.ts`). A caption is dropped only when its own words, or most of them, were recognized. Whether one person stays unheard is watched later, in section 9, when lines have names.

## 3. Told to be quiet (s48-be-quiet)
A fixed matcher in code, no model: a request to be quiet with the assistant's name in it, or within ten seconds after its own words when no other name is in it. Silence by mistake is a small harm, talking on is not. It stops its line, says "Okay.", and from then on is *quieted*: a state of the meeting beside the stance, kept through a return and a restart.

Quieted, only these are still said, all fixed lines: the notice that it takes notes, to whoever comes later (D51); the answer to "are you a person?" and to "stop recording"; its goodbye when asked to leave. It takes notes all the time. The quiet is lifted only by the operator, in the live view or by the same operation on the other surfaces; not from the room, where nobody can prove who they are. When it was running the meeting, the operator gets one message that it was told to be quiet, with the link to the live view.

## 4. When the operator is there (s48-with-me)
One new module answers "is the operator there?" with *seen*, *expected*, *away* or *no sign*:

| Sign | Says |
|---|---|
| "I am here" pressed (now also where cover is off) | seen |
| exactly one tile has one of the operator's names (`meetings.cover.operator_names`, or the name of the connected account) | seen |
| the answer to "Will you be there yourself?", asked where a meeting is sent for or joined by hand; yes is chosen | expected / away |
| `meetings.operator_address` or the address of a connected calendar account is on the invitation, or organises it, and did not decline | expected |
| the meeting came from one of the operator's calendars; that calendar is now written down in every way of sending, also for a meeting already planned or held | expected |

- **Seen or expected: it only listens**, and answers to its name. This is worked out while the meeting runs, so somebody who comes late counts from then on.
- **Its own meetings:** a call the assistant booked or organises is its own to run. There only *seen* makes it listen.
- **What wins:** a stance chosen for this meeting or for its calendar, where it says something other than "decide". The receptionist's general stance does not, as it never spoke about the operator being there; who wants the old way sets `meetings.with_operator` to `take_part`. An install with a general "run it" stored will listen in the operator's meetings after the update: the changelog says so.
- **No sign:** as today by the stance; the live view says "I do not know whether you are there".
- **Before the meeting** the page says in one line what it will do and why: "Will only listen, because you are expected. Change". So nobody finds a silent assistant with a waiting guest by surprise.
- **Cover for me on:** its rules decide about a late operator, as today; the new sign does not switch it off. **Cover off** and the operator not seen five minutes after the first guest: one message with the link to the live view. Choosing "take part" or "run it" there really lifts the rule that it answers only to its name, which today stays from the start of the meeting.
- The sit-in assistant, the research in calls and putting people through keep reading the old, narrow sign (`operatorAttends`).

**Only by name, strictly.** Listening, there is no window for follow-ups. So that nobody is left hanging, code takes questions out of its answers while it listens, and the read-back of a name does not run. "Are you a person?" gets a fixed answer when it is asked with its name, or about "the assistant", "the bot" or "the AI".

## 5. The opening (s48-opening)
Listening, it is one line, under eight seconds: "Hello, I am Robin. I take notes for the studio; say 'stop recording' and I stop." Of the operator's own opening line only the part up to who speaks is used (`helloOf`). In no stance is the notice said twice: a fixed matcher judges whether the opening line already says that notes are taken *and* how to stop that; in doubt the notice is said. Sound recording is always announced in its own words.

## 6. Not meant for it (s48-not-mine)
With two or more others by the head count of the way in, it is a group, whether or not names are known: only its name, or an answer to its own question by the next turn, gets a reply. With one guest it answers without its name, as today, except a turn that calls somebody else by name. Known recorders are not counted as people. A track of sound is not a person and never makes a group.

**Runtimes that answer by themselves** (speech to speech) never pass the text rules. In a group, or where the operator is expected, they get words first and sound only after the rule said yes, as their addressed mode does today; listening, the link stays closed. Alone with one guest they run free. A table in `docs/meetings.md` says per runtime which rule holds before the first sound and which does not hold there (sections 7 and 8: text runtimes only). The suite tests exactly that table.

## 7. One language line (s48-language-once)
The line about languages is code's: once per script in a meeting, as today, and its tests stay as they are. New: a sentence of the model's that says the same is dropped before it is spoken; asked by name which languages it speaks, code answers; and unreadable letters inside a line with three or more readable words are taken out before the model sees it. The shipped rules, which calls share, are not touched.

## 8. Half a sentence, and refusals (s48-let-them-finish, s48-refusal)
A turn without an end mark is held, counted from the last *sound* of a voice and not from the arrival of the text, so the time the recognizer took counts: 0.9 s, or 2.5 s when it ends open ("we painted the kitchen, um, and the hall"). Not at all for a recognizer that writes no end marks. What follows joins it when it has the same name, or when there is only one other person. If more comes before the first sound of the answer, that answer is thrown away. Limits: median first sound 100 ms later at most with an end mark, 600 ms without one, measured in our own meeting before and after.

The guard keeps its power. A refused answer to a *statement* is not replaced by the fixed refusal: hosting, the next move-on question comes, else nothing. After a question one fitting line is said. The event passes on which check refused, a closed word the guard already knows.

## 9. Who said it, and what was not heard (s48-who-spoke, s48-quiet-or-deaf)
Names come from the caption with the same words, or from the one tile shown speaking for most of the utterance. Else the line is "Somebody". No "Speaker 1": the page's sound outputs are places, not people. A line whose shown name is the operator's is marked "shown with your name", only when the operator is expected or pressed "I am here" and only one tile has that name; a promise is noted as the operator's with the same words. A name that anybody can type is no proof.

The stretches of `call_gaps` get two more kinds beside `not_heard`: `quiet` (nobody spoke) and `not_known`. One module writes them, so a stretch has one line and at most one message. New with names: somebody shown speaking for 20 seconds in all without one line, while others have lines, is a person who is not heard. The operator gets one message, and the notes say from when to when.

## 10. Notes that end early (s48-notes-cut)
When it was removed or asked to leave, the notes of a meeting begin with when and why; a lost connection is told already. A remark about somebody's own set-up is no task in the notes of a *meeting*; the notes of calls and setup interviews keep every complaint (PANT-3400).

## 11. The proof (s48-first-rehearsal, s48-rehearsal)
Our own meeting, two of our accounts, played and invented voices. The first rehearsal is a story of its own after the first six; it is what lets the assistant into a meeting with outsiders again. Four scenes: operator there from the start; guest first, operator late; operator away, the assistant runs it; "be quiet" by voice. Counted as allowed: the opening, the notice to newcomers, "Okay.", the fixed answers, and an answer to its name. Everything else is a fault. The second comes at the end, for names, stretches and half sentences.

Who holds a real meeting back until then: whoever sends the assistant; the build thread says yes or no in writing.

## 12. Order
all-heard and be-quiet, with-me, opening, not-mine, language-once, first rehearsal; then let-them-finish, refusal, who-spoke, quiet-or-deaf, notes-cut, second rehearsal.

## 13. Risks
- Too quiet: its name is misheard. Known mishearings of a name count as the name, from a tested list built from the name; the operator can type or choose in the live view.
- Silent although it should run the meeting: the line on the page before the meeting, the question where it is sent, the message after five minutes.
- Slower: measured, with limits, in section 8.

## 14. Open questions, with the default taken
1. Is expected enough to be quiet? Yes.
2. May it ask something back while it listens? No.
3. May the room lift a "be quiet"? No, only the operator.
4. The operator's own words about this meeting are still to come and win over all of this.

## 15. Scale
Medium. Thirteen stories, no new service. Migrations: receptionist 0104 (be-quiet), 0105 (with-me), 0106 (quiet-or-deaf); 0099 is a planted number in a test and stays unused.

## 16. The grill, and what became of it
| Finding | Answer |
|---|---|
| H1 signs are empty | More signs, written in every way of sending, and a question by hand (4). The meeting of the brief was sent for from a connected calendar, so the last sign would have caught it |
| U1 not only by name | No follow-up window, no questions, no read-back while listening (4) |
| H2 runtimes that answer themselves | Words first in a group; a table of what holds where (6) |
| U2 cover, and "take part" | Cover keeps its place; the choice really lifts the name rule; no second button (4) |
| V1 "chosen" | Only a choice for the meeting or its calendar; "decide" is no choice against the order (4) |
| H3 who was not heard | The watch moved behind the names; the lost captions are mended first (2, 9) |
| U3 not a word after it | The lines that still pass are named; only the operator lifts it (3) |
| H4 tracks | Not people, no "Speaker 1" (6, 9) |
| H5 interviews, own calls | Interviews are out; its own calls it runs unless the operator is seen (1, 4) |
| P1 a typed name | "Shown with your name", never "you" (9) |
| H6 three other readers | Keep the old sign (4) |
| U4 speed | Counted from the sound, limits for both kinds (8) |
| V2 "once" | Once per script as today; asked, it answers (7) |
| C1 the gate | A story of its own (11, 12) |
| C2 migrations | One number per story (15) |
