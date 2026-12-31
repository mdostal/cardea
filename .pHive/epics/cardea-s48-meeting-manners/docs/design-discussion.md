# Design discussion: manners in a meeting

## 1. Goal
The assistant behaves in a meeting like a good colleague. With the operator there it takes part politely: it answers to its name, may add one short useful thing in a real pause, and otherwise takes the notes. It never cuts in, never answers what is not meant for it, and never acts as a front desk. "Only listen" is a choice, and what "be quiet" switches to. A meeting it is sent to run alone, it runs.

(The first draft made silence the default with the operator there. The operator changed that on 30 December, after both grills: "doesn't need to be quiet every single time ... chatting and doing some things" is fine.)

Not in this epic: phone calls, setup interviews (they are taken out of every rule below, and a test holds that), listening on this computer without a meeting page, new ways into meetings, faces.

## 2. Everybody is heard (s48-all-heard)
Being called by name helps only somebody who is heard. The sound of all three outputs is connected since PANT-4250; the path that listens (`remote-audio.ts`) gets its own test, two voices at once. One loss is still in the code: a caption is thrown away when *any* voice without a name was recognized around then (`ears.ts`). A caption is dropped only when its own words, or most of them, were recognized. Whether one person stays unheard is watched later, in section 9, when lines have names.

## 3. Who may say what (s48-be-quiet, s48-operator-proof, s48-chat-commands, s48-host-pause)
The operator set this on 30 December, after the first draft. One closed set of commands: *quiet for the rest*, *quiet for now*, *speak again*, *only take notes*, *take part*, *run it*, *leave*. One module decides who gave it and whether they may, whatever way it came in: by voice, on the page, in the meeting's chat.

| Who | May |
|---|---|
| The operator on the page, the command line, the operator API or MCP | everything; quiet and speak again at once, the rest with the approvals those operations have today (D41); a free sentence of instruction (s48-tell-it) |
| The operator by voice or in the meeting's chat | quiet, quiet for now, speak again, only take notes; leave as it works today |
| A host of the meeting who is not the operator | a pause of three minutes, then it goes on as before; no lasting change |
| Anybody else, or a voice without a name | nothing that lasts. Once in a meeting, one short line: only the operator can do that. For everybody it stops when talked over, and "stop recording" and "are you a person?" work as they do |

A guest can still ask it to leave and say "stop recording". Changing its role, today open to guests in some words, becomes the operator's.

**How sure is it that this is the operator?** The live view says which step holds:
1. *Confirmed:* the operator tapped "This is me" on a person in the live view. The page is signed in, so this is proof, for this meeting and as long as that tile stays. The shown name is kept for the next time; without any known name the live view asks for the tap in one line. Later (s48-operator-proof) Google's list of signed-in accounts can do the same without a tap.
2. *Likely:* the meeting came from the operator's own calendar or was sent for by the operator, the operator did not say they stay away, and exactly one tile has one of the operator's names.
3. *Unknown:* everything else, and everybody who dialled in by phone.

Confirmed and likely are enough for the four small commands. Neither is enough, by voice or in the chat, for *take part*, *run it*, or anything that sends, books, shares or shows private knowledge: that stays with the page. A quiet set on the page is lifted on the page or by a confirmed operator only, and every lift is shown with who and when. "Seen" in section 4 asks less, a name alone, because it only makes the assistant quieter.

**The name may come after the words.** On a request to be quiet it stops speaking at once and waits up to three seconds for the page to say who spoke. Named as somebody else: nothing lasts. Still without a name: it pauses for three minutes without a word, so that the operator is obeyed for the moment. A voice without a name never causes anything lasting and never lifts anything.

**Quiet.** A fixed matcher in code, no model: a request with the assistant's name, or within ten seconds after its own words when no other name is in it; to lift it, its name is always needed. The phrases stand in a table with as many that must not match. It stops its line at once and says "Okay."; if it was only listening and silent anyway, it says nothing. *For now* is three minutes; a runtime that speaks by itself is held back meanwhile and works again afterwards. Quieted, it follows the whole conversation and takes notes, and only these still pass: one answer when the *operator* asks it something by name, after which it is quiet again; the notice to whoever comes later (D51); the answers to "are you a person?" and "stop recording"; its goodbye. Kept through a return and a restart. When somebody other than the operator paused it while it ran the meeting, the operator gets one message.

**The page.** One tap for "Quiet" in the live view, "Speak again" beside it, usable on a phone.

**The meeting's chat.** Meet has no message to one person: everybody in the call reads it. So a command there is a plain word to the assistant ("Robin, quiet"), read by the same matcher, carried out without an answer in the chat; the help text says that everybody sees it and that the page is the private way. Chat stays data (D98): only a line of the operator, sure as above, that is a command in full, is taken as one, and only lines that appear after it has read the panel once, because the page's times are exact to the minute only. This changes D98 in that one point.

**The host.** Google's help does not say whether others see who is host. The story begins with a look at our own meeting. Without a mark that can be read, a host is "anybody else", and the plan says so instead of guessing.

## 4. When the operator is there (s48-with-me)
One new module answers "is the operator there?" with *seen*, *expected*, *away* or *no sign*:

| Sign | Says |
|---|---|
| "I am here" pressed (now also where cover is off) | seen |
| exactly one tile has one of the operator's names (`meetings.cover.operator_names`, or the name of the connected account) | seen |
| the answer to "Will you be there yourself?", asked where a meeting is sent for or joined by hand; yes is chosen | expected / away |
| `meetings.operator_address` or the address of a connected calendar account is on the invitation, or organises it, and did not decline | expected |
| the meeting came from one of the operator's calendars; that calendar is now written down in every way of sending, also for a meeting already planned or held | expected |

- **Seen or expected: it takes part politely** (s48-polite), or only listens where that was chosen. This is worked out while the meeting runs, so somebody who comes late counts from then on.
- **Its own meetings:** a call the assistant booked or organises is its own to run. There only *seen* makes it listen.
- **What wins:** a stance chosen for this meeting or for its calendar, where it says something other than "decide". The receptionist's general stance does not, as it never spoke about the operator being there; the setting `meetings.with_operator` has three values: `polite` (default), `listen`, `take_part` (as before). An install with a general "run it" stored will listen in the operator's meetings after the update: the changelog says so.
- **No sign:** as today by the stance; the live view says "I do not know whether you are there".
- **Before the meeting** the page says in one line what it will do and why: "Will take part politely, because you are expected. Change". So nobody finds a silent assistant with a waiting guest by surprise.
- **Cover for me on:** its rules decide about a late operator, as today; the new sign does not switch it off. **Cover off** and the operator not seen five minutes after the first guest: one message with the link to the live view. Choosing "take part" or "run it" there really lifts the rule that it answers only to its name, which today stays from the start of the meeting.
- The sit-in assistant, the research in calls and putting people through keep reading the old, narrow sign (`operatorAttends`).

**Listening is not absent (s48-anything-to-add).** Asked by the operator "Robin, is there anything I should add?", it gives one or two points taken from *this* conversation: something said and not answered, a number or a date that does not fit another one, a question of the guest that was passed over, or a fact it may tell this guest. Never what only the operator may know, never a line that would fit any meeting; with nothing to say it says so in a few words. The model gets the conversation with its speakers, also what was said while it was quiet, as far as its budget reaches, with the oldest part shortened to notes. This answer is made by a call of its own whose sources are a closed list in code: this conversation and what this guest may know. Memory of guests, research, scores and private notes are not in it at all, so no prompt has to hold them back. A guest's passed-over question is named as a statement. Greeting, leading and closing belong to running a meeting, not to taking part.

**Polite (s48-polite).** Its name gets an answer, and the same person may follow up right after it without the name. One remark of its own is allowed only when all of this holds: nobody heard or shown speaking for four seconds; the last sentence is finished; no question is open, unless nobody took it for eight seconds and it was not put to somebody by name; three minutes since its last words, three remarks in a meeting at most, none in the first two minutes. The model is asked with the closed list of sources whether one thing is worth adding, and "nothing" is a normal answer. Two sentences at most, no question to the room. If somebody starts before its first sound, it is dropped for good. Where nobody can be shown speaking, and for runtimes that speak by themselves, there is no remark of its own.

The default stands in one constant. If the rehearsal shows that pauses or "not meant for me" are not told apart reliably, `listen` ships as the default and the changelog says so.

**Only listening: by name, strictly.** Then there is no window for follow-ups. So that nobody is left hanging, code takes questions out of its answers while it listens, and the read-back of a name does not run. "Are you a person?" gets a fixed answer when it is asked with its name, or about "the assistant", "the bot" or "the AI".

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
Our own meeting, two of our accounts, played and invented voices. The first rehearsal is a story of its own after the first seven; the operator is confirmed there by the tap; it is what lets the assistant into a meeting with outsiders again. Five scenes: operator there from the start, polite and once only listening; guest first, operator late; operator away, the assistant runs it; "be quiet" by the operator's voice, by the page, and by a guest, who gets no lasting effect. Counted as allowed: the opening, the notice to newcomers, "Okay.", the fixed answers, and an answer to its name. Everything else is a fault, and so is an answer that should have come and did not. The second comes at the end, for names, stretches and half sentences.

Who holds a real meeting back until then: whoever sends the assistant; the build thread says yes or no in writing.

## 12. Order
Before 6 January: all-heard, be-quiet (voice and page), with-me, opening, not-mine, polite, language-once, first rehearsal, one part of it from the small device that will run it. Aimed for, not promised: anything-to-add. Right after: chat-commands, host-pause, operator-proof, tell-it, let-them-finish, refusal, who-spoke, quiet-or-deaf, notes-cut, second rehearsal.

## 13. Risks
- Too quiet: its name is misheard. Known mishearings of a name count as the name, from a tested list built from the name; the operator can type or choose in the live view.
- Silent although it should run the meeting: the line on the page before the meeting, the question where it is sent, the message after five minutes.
- Slower: measured, with limits, in section 8.

## 14. Open questions, with the default taken
1. Is expected enough to step back? Yes.
2. May it ask something back while it listens? No.
3. May the room lift a "be quiet"? Only the operator, by voice, chat or page.
4. How long is "for now"? Three minutes.
5. Is a likely operator enough for the small commands? Yes; a mistake there is harmless.

## 15. Scale
Medium. Nineteen stories, no new service. Migrations: receptionist 0104 (be-quiet), 0105 (with-me), 0106 (quiet-or-deaf); 0099 is a planted number in a test and stays unused.

## 16. The grill, and what became of it
| Finding | Answer |
|---|---|
| H1 signs are empty | More signs, written in every way of sending, and a question by hand (4). The meeting of the brief was sent for from a connected calendar, so the last sign would have caught it |
| U1 not only by name | No follow-up window, no questions, no read-back while listening (4) |
| H2 runtimes that answer themselves | Words first in a group; a table of what holds where (6) |
| U2 cover, and "take part" | Cover keeps its place; the choice really lifts the name rule; no second button (4) |
| V1 "chosen" | Only a choice for the meeting or its calendar; "decide" is no choice against the order (4) |
| H3 who was not heard | The watch moved behind the names; the lost captions are mended first (2, 9) |
| U3 not a word after it | The lines that still pass are named; the operator lifts it, in any of three ways (3, changed by the operator's words of 30 December) |
| H4 tracks | Not people, no "Speaker 1" (6, 9) |
| H5 interviews, own calls | Interviews are out; its own calls it runs unless the operator is seen (1, 4) |
| P1 a typed name | "Shown with your name", never "you" (9) |
| H6 three other readers | Keep the old sign (4) |
| U4 speed | Counted from the sound, limits for both kinds (8) |
| V2 "once" | Once per script as today; asked, it answers (7) |
| C1 the gate | A story of its own (11, 12) |
| C2 migrations | One number per story (15) |

**The second grill**, of the part that changed after the operator's words (grill-record-2.md):

| Finding | Answer |
|---|---|
| H1 no name known | "This is me", one tap; the name is kept (3) |
| H2 the name comes late | Stops at once, waits three seconds, then a pause (3) |
| V1 two rules | On purpose, and said why (3) |
| H3 the matcher | Its name is needed to lift; a table of phrases (3) |
| U3 a pause closes the link | Held back, and working again after it (3) |
| U1 what guests can do today | Leaving and "stop recording" stay; its role is the operator's (3) |
| P1 the operator is away | Then nobody is likely; the page's quiet needs the page or a tap; lifts are shown (3) |
| P2 private material | A call of its own with a closed list of sources (4) |
| H4 the whole conversation | Kept with speakers in every state, within the budget (4) |
| C1 tests that pass on silence | Missing answers count as faults (11); answers are judged against the talk with a real model |
| H5 Google's list | The tap comes first; the list is a later story with its own consent |
| U2 a question about a question | Named as a statement (4) |
| C2 the order | One order in section 12, the stories follow it |
| U4 the powerless host | The line names the operator only (3) |
| C3 "everything" | With today's approvals; the free sentence is a story (3) |
| H6 times in the chat | Only lines that appear after the first reading (3) |
