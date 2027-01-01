# Cardea takes the notes

Plan for the operator, 29 December 2026, second version, after the grill (`grill-record.md`, answers at the end). Nothing is built before it
is read. The second version has not been grilled again.

## Goal

The operator cancels the paid note-takers. For that Cardea is in their meetings without being asked, stays to the end, loses nothing, sends the
notes, and finds later what was said. This is shown side by side with the paid tool on real meetings before anything is cancelled.

## Which parts are needed to cancel

| | Google Meet first | Zoom next, Teams last |
|---|---|---|
| Nothing lost, my meetings, stay to the end, notes to me, trial | needed | needed |
| Old notes | needed, before the account with the paid tool is closed | same |
| Sound | needed if the operator uses it today | same |
| Find what was said | wanted; the trial does not depend on it | same |
| On the small device | needed when Cardea runs there | same |
| By phone, or on this computer | no | one of the two |

## The parts

### 1. Nothing is lost

Today the words of a Google Meet meeting stay in memory until it ends; a crash or restart loses them all. They are written while the meeting
runs, as local capture does. After a restart, or a lost connection and one new join, it is one meeting with one set of notes, and the notes say
where a gap is. Local capture gets its notes after a crash as well.

### 2. In my meetings

A switch, "Take notes in my meetings", with the calendars it is for. A meeting counts when it has a link Cardea can use **and the operator
organised it or accepted it**. Somebody else's invitation that was not accepted is never joined, so a stranger cannot send the assistant
anywhere. A private, declined or unanswered event is not joined. The calendar code does not read these facts today; a calendar that cannot
give them is not offered for the switch. "Not this one" leaves out a single meeting.

One assistant is in one Google Meet at a time, because it has one Google sign-in. When two overlap, the earlier one is taken unless the
operator chooses; back to back, the assistant leaves the one that has passed its end. What it cannot join is told beforehand. A second
assistant with its own Google account covers a second meeting. The switch asks for a daily number that fits (20 instead of 8).

Turning the switch on, adding a calendar and the daily number need a person's approval, also when an API or MCP client asks.

### 3. Stays to the end

When it only takes notes, silence and the scheduled end do not send it away while somebody else is there. It leaves when the others have
gone, when its next meeting begins and this one has passed its end, or at four hours. It still says who it is and that it takes notes; anybody can send it away.
The page's join form gets "only take notes".

### 4. The sound

- Kept on this machine beside the transcript, played on the meeting's page, from a line of the transcript on.
- It is its own yes: meetings have their own recording setting, off today, and setup does not ask it for meetings joined by link. Setup and the
  Meetings page ask it. Everybody in the meeting is told that sound is kept, not only notes.
- It does not depend on how Cardea hears. Today sound reaches Cardea only with a speech service; with captions there is none. The recorder
  takes the sound itself, costs no speech service, and says on the page when it stopped while the transcript went on.
- Written while the meeting runs, in a compact format. The story starts by choosing the encoder; plain sound (about 115 MB an hour) is the
  way out when none fits.
- "Stop recording" stops sound and notes, whoever says it, as today. The sound so far is deleted; the transcript so far stays. The operator is
  told at once that it happened and by which words. Local capture listens for the phrase too.

Epic s25 (library, not reviewed yet) plans files, deletion and search for everything. This epic builds the first slice for meetings with the
rules of D130; s25 takes it over and adds copies elsewhere. A yes to D170 is a yes to D130 only for this: sound here, deleted on objection.

### 5. The notes come to me

A message to the operator with summary, decisions, action items with owner and day, and the link. The destination is chosen for this, with a
person's approval, because it carries what others said: their own mailbox, or their own channel. The morning brief's destination is suggested,
never taken over by itself. Notices stay as they are, without any text of a meeting. Never to the other people.

A mail holds everything. A chat message holds what fits, and says how much is only on the page. When there are no notes the message says why:
nobody spoke, not let in, removed, failed.

Long meetings are read in parts to the end. Limits on the number of topics and items stay, higher for long meetings; when something was
left out, or a decision had no words to prove it, the notes say so.

### 6. Find what was said

The search looks in transcripts and notes of meetings and calls, and shows the line, who said it, when, and the jump to the sound.

Titles, transcripts and notes stay until the operator sets a period; today a meeting's title and page go after 30 days. Sound has its own
period, 30 days.

### 7. Zoom, Teams and Webex

**Third version, evening of 29 December 2026,** after reading what each service allows. The guest in a browser is dropped for Zoom.

| Way | Hears | Speaks | Names | Needs | Order |
|---|---|---|---|---|---|
| By phone with Plivo (s45-dial-in) | yes, telephone sound, all in one | yes | no | a number in the invitation; the host's plan with dial-in; one of the calls the account holds | 1 |
| Zoom's official feed (s45-zoom-feed) | yes, each person | no | yes | a private app in the operator's own Zoom account on a paid plan; the operator in the meeting; the host's side may refuse | 2 |
| This computer (Start a meeting) | yes | no | no | the operator at that computer | there today |
| Google Meet in the signed-in browser | yes | yes | yes | as today | there today |

- **Zoom's Meeting SDK is not used.** Zoom's page says that it "does not support bots or AI notetakers".
- **Teams:** Microsoft holds outside bots in the lobby for the organiser and lets a company block them. So by phone first, and an honest message
  when held or refused. The browser is never disguised as a person.
- **Webex:** its documents name a guest way, not tried. The phone covers it.
- **Google Meet** stays the real browser: Google ends its Meet Media API on 15 January 2027. Recordings and transcripts over its REST API after a
  meeting the operator hosted are a possible later extra.
- joinly and Recall.ai stay as they are.

By phone Cardea cannot see who is there. It leaves after the scheduled end once nobody has spoken for five minutes, or at four hours. A meeting uses one way in at a time; phone and
feed together are not part of this. Every meeting
shows its way in and what that way can do (s45-shown).

### 8. The old notes

Copied in once from the paid tool: title, time, people, notes, action items, transcript. Marked as imported; a period counts from the day of
the copy. The page shows how many there were and how many arrived.

### 9. On the small device

The separate display is installed with everything else. One hour of Google Meet beside a phone call is measured on a real device, and the
number of meetings at once is set from that.

### 10. The trial

Both run for ten meetings. The list comes from the operator's calendar, so a meeting Cardea missed counts as missed. For each: joined, stayed to
the end, minutes until the notes, and the action items of each side that the other lacks. **The operator says** which missing item mattered;
the model only suggests. The comparison changes neither list during the trial (today it copies the other tool's items into Cardea's).

Good enough: ten of ten joined to the end, no missing item that mattered, one meeting over an hour, and each service the operator uses in it.

## Order

1, 2, 3 and 5, with 9 when Cardea runs on the device. The trial begins there. Then 4 and 8, then 6. 7 begins with the phone.

## Risks

- Google may ask the assistant to sign in again, or a host may not let it in. The operator hears it while the meeting is on.
- Meet changes its page. Captions and names then stop first.
- People may not want a note-taker in the room.

## Not in this epic

Video, questions to all meetings at once, notes to the other people, Zoom or Teams in Cardea's own Chrome.

## Questions, with the default taken

1. **Which services do the operator's meetings use?** Answered 29 Dec: Google Meet and Zoom, both needed before the paid tool can go; Teams last.
2. Which calendars, and how many meetings at the same time? Default: none until chosen; one at a time.
3. Keep the sound? Default: yes for this operator, 30 days. In a new install it is asked.
4. Where do the notes go? Default: their own mailbox.
5. May Cardea dial into meetings with the account of the business line? Asked for on 29 December for one coming meeting; as a rule: no, as long as that account holds two calls at once (read
   from the phone company on 29 December; the code does not know it).
6. Is video needed? Default: no.

Proposed decision D170: Cardea may join the meetings the operator organised or accepted, on calendars they chose, only to take notes and always
announced; full notes go to the operator only; the paid tool is cancelled only after the trial.

## Answers to the grill

| Finding | Answer |
|---|---|
| H1 one at a time | Stated; a rule for overlaps and back to back; told beforehand; a second assistant for more. |
| H2 crash loses the words | Part 1, first in the order; a rejoin is one record. |
| H3 no sound with captions | The recorder does not depend on the way of hearing. |
| U1 strangers | Only organised or accepted meetings. |
| H4 private, declined | The calendar code reads them first; unknown means not joined. |
| C1 objections | Sound deleted, transcript so far kept, operator told; local capture listens too. |
| U2 epic s25 | First slice here, s25 takes over. |
| H5 Plivo dial-in | New work, said so; a leaving rule for the phone. |
| H6 nothing dropped | The limits stay, higher, and what is left out is said. |
| C2 approvals | Named for the switch, the calendars, the daily number, the destination. |
| U3 what is needed | The table at the top, and question 1. |
| H7 measuring | List from the calendar, no copying, the operator decides. |
| U4 how long | Two periods, sound and words. |
| V1 the setup answer | Its own question. |

## Scale

Medium: eleven stories over calendar, meetings, recording, notes, search and phone. No new service.

## Answers to the grill of the ways in (`grill-record-ways-in.md`)

| Finding | Answer |
|---|---|
| W1 | Cardea records from the stream itself, not the phone company |
| W2 | A limit for the account, counted over all legs; a caller goes first |
| W3 | Meetings with only a number: a switch and an approval of its own |
| W4 | A rule for the phone: silence counts only after the scheduled end |
| W5 | Said in the story: the parts are lifted first, and the fourth place that may dial is written down |
| W6 | Dials again, at most three times; the old call is ended first |
| W7, W8 | Criteria added |
| W9 | By phone the notice is said twice; with the feed nothing is stored before the operator's word |
| W10 | One way at a time |
| W11 | Done means fakes and, for the phone, our own bridge; the feed stays "not proven live" until somebody pays for it |
| W12 | No service was tried but Google Meet. That a caller by phone passes a Teams lobby is an assumption |

The ways into Zoom, Teams and Webex (section 7) moved to the epic `cardea-s45-ways-into-meetings`, with their stories renamed: s42-dial-in, s42-zoom-feed and
s42-ways-in are s45-dial-in, s45-zoom-feed and s45-shown there.
