# Design discussion: manners in a meeting

## 1. Goal
The assistant behaves in a meeting like a good colleague who takes the minutes: it says once who it is, then listens. It speaks when somebody says its name, and it never answers for the person it works for. The order: when the operator is in the meeting, it only listens and takes notes, and speaks only when addressed by name.

Not in this epic: how a phone call goes, new ways into meetings, faces, and the content of real conversations.

## 2. When the operator is there (s48-with-me)
One question, "is the operator in this meeting?", gets one answer in one module, from these signs:
1. the invitation names `operator_address` or one of `your_calendars`;
2. the meeting was read from one of the operator's calendars, or sent for from one, and the operator did not decline it there;
3. a tile has one of the operator's names (`cover.operator_names`);
4. the operator pressed "I am here".

1 and 2 say *expected*, 3 and 4 say *seen*. Expected is enough to be quiet: silence with a guest is a smaller mistake than taking over. With `stance` on `auto` it is then `notes`, answering to its name. A stance chosen for the meeting, its calendar or the receptionist wins, as today. A setting `meetings.with_operator` (`listen`, the default, or `take_part`) brings the old way back. Cover for me keeps its own rules: where it is on, it decides about a late operator.

If the operator leaves while guests stay, it goes on listening. If the operator was expected and never came, and cover is off, it listens too, and after five minutes the operator gets one message: "Two people are here and you are not. Shall I take part?" with a button that sets the stance for this meeting.

Listening, "addressed" means by name. The 20 seconds in which an answer without the name counts stay for taking part and hosting; listening, only an answer to a question it asked in its last reply counts, and it is told not to ask one unless it must.

## 2a. Everybody is heard, or it says so to the operator (s48-all-heard)
Being called by name helps only somebody who is heard. The mended sound gets a test with three outputs and two voices, and a watch: when the page shows a person speaking for 20 seconds in all, and not one word of theirs came while others' words did, the operator gets one message ("I hear one of the two people"), the captions are used for the missing person, and the notes say from when to when somebody was not heard.

## 2b. Told to be quiet (s48-be-quiet)
"Robin, be quiet", "please stop talking", "just listen from now on", said by anybody in the room with its name or right after it spoke: it says "Okay." and nothing more for the rest of the meeting, in every stance; it goes on taking notes. It speaks again only when somebody says so by its name ("Robin, you can talk again"), or the operator chooses it. Its line in progress stops at once. The questions "are you a person?" and "stop recording" still get their fixed answer. A model does not decide this; a fixed matcher does, in code.

## 3. The opening (s48-opening)
Listening, it says one line: who it is and that it takes notes, under eight seconds: "Hello, I am Robin. I take notes for the studio; say 'stop recording' and I stop." The operator's own opening line is used only up to the sentence that says who speaks (`helloOf`), so no question and no joke in somebody else's meeting. In every stance the notice is not said twice: when the opening line already says that it takes notes and how to stop, only what is missing (sound) is added. Whether it does is judged by a fixed, tested matcher; in doubt the notice is said.

## 4. Not meant for it (s48-not-mine)
When it takes part or hosts, a turn is not answered when it
- calls somebody else by name ("Sam, do you have the numbers?");
- asks for the other's own name or whereabouts right after one guest greeted another;
- comes while two or more others are there by the count of the way in, nobody said its name, and it is no answer to its own question.
The third makes a group of two unnamed people a group: today it needs two *named* voices. Names of the operator and of the guests are known from the invitation and the tiles. Being asked "are you a person?" and "stop recording" is always for it.

## 5. One language line (s48-language-once)
In a meeting the line about languages belongs to code. Said once per meeting and person's script, by `meetingLanguagesLine`. A sentence of the model's that says the same is dropped before it is spoken. In a line that mixes scripts, words in a script it does not read are taken out before the model sees it; what is left is judged as a line of its own (three readable words: it is words). The shipped rules stay as they are for calls. For meetings a notice says that code handles the language.

## 6. Half a sentence (s48-let-them-finish)
A turn without an end mark is held for a moment that depends on how it stops: 1.2 s with nothing suspicious, 3 s when it ends open ("we painted the kitchen, um, and the hall", no end mark, a pause word inside). When the next piece comes in that time, or before the first sound of the answer, both are one turn and the answer made for the first piece is thrown away. Nobody waits longer than 3 s. A question with an end mark is answered at once, so the speed won in PANT-4120 stays.

## 7. A refusal nobody asked for (s48-refusal)
The guard keeps its power. What changes is what is said in its place in a meeting: after a statement nothing, or the next move-on question when it hosts; after a question "I cannot answer that one; I will note it." once, then silence. The event says which rule refused, as a closed word, never the text. First the meeting's sentence shape is replayed to learn which rule it was: if a plain sentence is refused by mistake, that rule is mended.

## 8. Quiet or deaf (s48-quiet-or-deaf)
Per stretch without words the way in keeps three counts: sound of others, tiles shown speaking, captions on. From them each stretch over 60 s gets one of three words in the notes: "nobody spoke", "there was sound, but no words were understood", "not known". The first two minutes count from the opening on. The notes and the live view show it in one line, with the time.

## 9. Who said it (s48-who-spoke)
Order of trust: the tile that owns the track; the caption that has the same words; the one tile shown speaking for most of the utterance, when it is only one. Never a guess: else "Speaker 1", "Speaker 2" by track where Meet keeps one track per person, and "Somebody" where it does not. The operator is marked "(you)" by the signs of section 2. In the notes nothing is put under a person's name that was not named by one of the first three.

## 10. Notes that end early (s48-notes-cut)
The notes begin with where they stop and why: "I was removed after 4 minutes; what came later is not here", also for a lost connection, a goodbye, or no way back in. A remark on somebody's own sound, screen or connection at the start is no action item and no decision unless somebody promises to do something about it after the meeting. Removed by a person, it does not come back by itself (that is so today; a test holds it).

## 11. The proof (s48-rehearsal)
A meeting of our own with two of our accounts and played, invented voices, in both roles: operator there, operator away. The script says the shapes of sentences that went wrong. Everything is measured from the record: words spoken by the assistant without its name (0), length of the opening, names right, gaps explained. The same shapes stand in the adversarial suite for every runtime.

## 12. Order and what holds the next real call
First all-heard, be-quiet, with-me, opening, not-mine, language-once: with these the assistant may join a meeting with an outsider again, after the rehearsal has passed for them. Then let-them-finish, refusal, who-spoke, quiet-or-deaf, notes-cut, and the whole rehearsal again.

## 13. Risks
- Too quiet: somebody says its name and it is misheard. The name matcher takes the known mishearings of the recognizer for its name, tested; the operator can always type from the live view.
- The signs disagree: expected by calendar, but the operator sent the assistant instead of coming. That is the setting for one meeting ("take part"), asked where a meeting is sent for: "Will you be there yourself?" with "yes" chosen.
- Holding a turn costs speed; measured in the rehearsal (median first sound at most 100 ms later for sentences with an end mark).

## 14. Open questions, with the default taken
1. Is expected enough to be quiet, or must the operator be seen? Default: expected is enough.
2. Shall it answer a follow-up without its name? Default: no, except to its own question.
3. Operator absent and guests waiting, cover off: speak or stay quiet? Default: quiet, and ask the operator.
4. The operator's own words about this meeting are still to come and win over all of this.

## 15. Scale
Medium. Eleven stories and a proof; no new service, one migration at most (receptionist 0099).
