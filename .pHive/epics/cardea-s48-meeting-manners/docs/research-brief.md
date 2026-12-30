# Research brief: manners in a meeting

Source: the record of a first real meeting, read on the operator's machine only, and the code of `dev` at 2f746829c. What was said and by whom stays out of the repository; every example here is invented. Paths are below `apps/receptionist/src/`.

## What happened, and why

| # | Seen | Cause in the code | Still so on `dev`? |
|---|---|---|---|
| 0 | It never heard one of the two people, the operator, who asked it by name to be quiet | Meet's decoder has three sound outputs, one for each voice heard at once; that version connected only the first (`adapters/channel/meet-browser/remote-audio.ts`). Shown by comparing the record with a second one of the same meeting | Mended by PANT-4250 (0948c09db), proven in our own meeting with two voices; nothing notices when only some of the people are heard |
| 1 | It ran the conversation although the operator was in the meeting | The meeting was sent for from one of the operator's own calendars (its row in `meeting_sent_for` names it), but `expectedPeople` (`meetings/people.ts`) knows the operator only by `meetings.operator_address`, which was not set. So `operatorAttends` was false. Two people were expected; `alwaysAddressed` (`meetings/behaviour/behaviour.ts`) begins at more than `CONVERSATION_PEOPLE` = 2, so it answered every turn | Yes |
| 2 | It answered a question meant for the operator | Nothing reads whom a turn is for unless it is in addressed mode. "Which of you is Sam?" is a direct question and passes | Yes |
| 3 | It said three times that it only speaks one language, to somebody speaking that language | (a) One recognised line mixed letters of another script with words it could read; `scriptOf` counts letters, the readable ones won, and the whole line went to the model. (b) The shipped rule in `screening/rules-text.ts` tells the model to say once which language it speaks; nothing in code holds it to once, and with that line in its history it said it again to plain English | Yes |
| 4 | It answered half a sentence, and with "I cannot help with that, but I can take a message." | (a) `isFragment` (`meetings/behaviour/turns.ts`) knows only an end on a filler or a joining word; a cut after a whole word passes, and the rest came as a turn of its own seconds later. (b) The model's answer was refused by the guard and `lines.refusal` (`channels/host.ts`) took its place. The event says `refused` and nothing about which rule | Yes |
| 5 | Nothing heard for a long stretch near the start | Its last part is row 0; for the rest it is not known: no measure of the sound was kept. `dev` has `not_heard` gaps (PANT-4301), written when somebody was shown speaking unheard, or the captions were gone. A quiet room leaves no trace, so quiet and deaf still look alike in the notes when neither sign was there | In part |
| 6 | Everybody is "Participant" | The recognizer hears tracks. `remote-audio.ts` finds a name only when exactly one tile owns the track; else `UNNAMED_SPEAKER`. Both people then look like one: `voices` never grows, so the group rule (1) cannot begin either; the page's three outputs are places for voices heard at once, not people | In part: PANT-4250 mended the sound, and named speakers were right in our own meeting of 21 minutes; not where a track has no owner |
| 7 | The notes do not say why they end; the only task was a remark about somebody's own set-up | `leave_reason` is stored as `removed` and is not part of the notes. The notes rule makes every request or complaint an action item, small ones too (`calls/notes.ts`) | Yes |
| 8 | Found while reading: the opening was long and said twice that it takes notes and how to stop that, with two questions | The operator's opening line had the notice in it; `meetingAnnouncement` adds it always | Yes |

A request to be quiet has no code at all: `asksToStopHosting` works only while it covers for the operator, and `notes` can be set only from outside the room.

## Already there, to build on

- `meetings.stance` with `notes`, chosen for a receptionist, a calendar or one meeting, and `answer_to_name` (PANT-3660, PANT-4301).
- The guard knows which check refused (`packages/conversation/src/safety/guard.ts`); it only is not passed on.
- `operatorPresence` (`meetings/cover/presence.ts`): knows the operator by the tiles' names, for "Cover for me" only.
- `meeting_sent_for.calendar` and `meeting_notes_for.calendar`: from which of the operator's calendars a meeting came; `meetings.your_calendars`.
- `meetingLanguagesLine`, said by code once per script; the noise rules of PANT-3314.
- `call_gaps` with `connection`, `restart`, `not_heard`; `MeetingAudioMetric`.

## inconsistency_risk_signals

- "Listen only" today still answers follow-ups without the name for 20 seconds after it spoke (`isAddressed`); the order now is "only when addressed by name".
- "Operator attends" means an address on the invitation in one place, a tile's name in another (cover), and would now also mean a calendar.
- The rules text is shared by calls and meetings and has a version and frozen tests; a change to it reaches the phone.
