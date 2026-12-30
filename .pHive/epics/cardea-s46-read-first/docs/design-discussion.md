# s46: read the conversation before every message (PANT-4269)

Written unattended on 2026-12-29, second version after the grill (12 findings, all answered in section 15). The operator's rule is fixed; everything marked **default** is ours and may be changed by them.

## 1. Goal
No message leaves Cardea, and no draft is offered, without the conversation behind it having been read. Never a second message on top of one of ours that has no answer. Never a date that does not fit the conversation or the calendar. What cannot be read is not guessed: nothing goes out.

## 2. What exists
- About twenty ways out (list in section 4). No function is shared by all of them.
- Each one looks at its own thread at most: `readConversationLines` (`replies/conversation.ts`) covers one channel; Gmail's approved send refuses when a new message came in its thread (`gmail/channel.ts`, `sendHeld`).
- Nothing knows what is out to the same person on another channel, and nothing compares a date in a text with the conversation or a calendar.
- `contact_links` ties two addresses to one person, by the operator's yes or a check the person passed. One mail address can still have two contact ids (`email` and `local` kinds).
- `busyAcross` (`calendar/busy.ts`) reads all calendars and says when the answer is incomplete.

## 3. The shape
A new folder `apps/receptionist/src/outgoing/`, one entry: `outgoing.request(message) -> permit | stopped(reason, shown)`.

1. **Person**: every address id that may be this person. Same address = same person, whatever the kind. Links of any receptionist of the install count. An address given in a call, or standing beside the caller in a booking, is a **tie**: enough to stop a message, never enough to share memory or show words. When links disagree, all of them count for stopping. A same name is only shown as "maybe the same person".
2. **Record**: one durable row for each message heard and each message that really left, written at that moment. This, not the transcript, says who spoke last. Held, edited or dropped drafts are not in it.
3. **State**: who spoke last; our message without an answer, if any; dates offered, agreed, or asked for.
4. **Checks**: unanswered, readable, dates.
5. **Claim** in the install's registry, keyed on address ids, taken for every recipient (to, cc, bcc) in a fixed order.
6. **Permit**: single use, bound to receptionist, recipients, channel, thread, the bytes to send and the last message known. The sending functions of adapters take a permit and refuse without one.

The answer to a stopped request is a reason in words plus what is already out and since when. The draft stays held with it.

Words are in the receptionist's own file; the registry holds address ids, receptionist, channel, time, direction and state only.

### Why a permit and not a call to a checker
A checker can be forgotten in the next channel. With the permit the type does not compile without it, and at run time the adapter refuses a permit that was not made by the gate, was used, or belongs to another text or thread.

## 4. Every way out, and its purpose
| Way out | Purpose |
|---|---|
| Gmail and IMAP drafts written into the mailbox; LinkedIn and message drafts to copy | `draft` |
| Gmail send after a yes, Human Review's send, automatic screening replies, held replies of text channels | `reply` |
| New mail (compose), first message and one-pager ask of a dispatch | `first` |
| Follow-up of a dispatch | `follow_up` |
| Text channels and the channel for other agents: the answer to a message just received, with its fixed lines and closing line | `answer` |
| The operator typing in the live view (today past the runner's own `deliver`) | `operator` |
| Outgoing calls of a dispatch | `call` |
| Booking, moving, cancelling (the calendar service writes to the person) | `calendar` |

Out: notices to the operator, ringing the operator's phones, words and chat inside a running call or meeting, the one-use booking link that goes to the operator to pass on.

## 5. Unanswered
- Ours is unanswered when the last row between us, on any channel, is ours. Anything they said later on any channel is an answer.
- A call or meeting in which they spoke counts as answered at its end, so **one** message after it goes: the one-pager ask, or the summary, not both. A call nobody took, or a message left on a machine, is ours and unanswered.
- `answer`: one for each message heard. Its reply, fixed lines and closing line belong together until the next message; there is no "same minute" rule. A phone they just linked counts as something heard.
- `calendar` is registered, never stopped by the gate, and does not count as unanswered (**default**). A booking in a running call must not wait for a mail server, and a cancel that is held back is worse than one that goes. Its own calendar checks stay.
- `operator`: shown what is out, not stopped. They are the approval.
- Anything else on top of an unanswered one needs an approval that names that earlier message. A standing permission (automatic sending) never gives it. Follow-ups of a dispatch therefore wait for a yes each.
- A group or channel with several people: the "person" is the group. Ours is unanswered while nobody else wrote after it.
- The desk makes one draft for a person: the destination's reply. The screener's thank-you is left out when there is one.

## 6. Reading
- All of it up to 40 messages; beyond that the newest 40, never fewer than 10, plus every older line that holds a date still ahead. A line is cut at 2 000 characters and says so.
- From: the record, the transcripts of calls this receptionist may see, and for mail the service itself by address, so that what the operator wrote by hand is seen. Neither Gmail nor IMAP can do that here yet: each is a story. Until it is in, a person with mail is marked "read: this thread; not read: other mail", automatic sending holds, and only a yes given with that line shown sends.
- IMAP reads by address on a second connection; the first one waits for new mail and cannot be shared.
- Own Slack brings its own reading with epic s44 and must pass this gate from its first day.
- An address nobody told us about is not found. The draft names the addresses that were searched.
- **Needed** channels: those on which this person has an address or a message here, and that are connected. One that is needed and does not answer in 10 seconds stops the message, and its name is shown.
- LinkedIn cannot be read. Its drafts say "only what you pasted was read". A person copies and sends them.
- A conversation whose words were not kept (recording off, "stop recording", deleted after the period) is known by day and channel only. That is not a failure; but a message that names a date then goes to the operator.
- The history goes to the model as marked data. The checks run in code on the finished text, not on what the model says about it.
- Another receptionist of this install wrote to the same person: its words stay behind the wall. The registry knows only person, receptionist, channel, time, direction. The operator is shown "another of your assistants wrote on Tuesday, by mail". The model is not told.

## 7. Dates
- Found with `chrono-node` (MIT) in the outgoing text and in the history, each relative to when its line was written, in the operator's zone unless the line names one.
- A time without a day takes its day from the conversation. One day open there: that day. A week or several days open: the reply names the first of them that is free at that time, with the zone; none free: the nearest free times in those days. No day at all: held, and the operator is asked which.
- For that, the free times of the days in question are worked out by the existing slot code **before** the draft is written and given to it, so the checks afterwards rarely stop anything.
- "Agreed" is a booking on record, or a date one side offered and the other accepted. The accepting is judged by the model from quoted lines; the quotes must exist, else it is only "offered".
- Stopped: a date that differs from an agreed one still ahead when nobody asked to change it; one outside the days they gave; a day and weekday that do not match; a time already past; a busy time on any connected calendar (a time that is on record as agreed with this person is not checked for busy; a meeting the operator booked by hand is recognised by its attendees where the calendar gives them, else it is held as busy and says so).
- A calendar that does not answer: held. No calendar connected: the date passes the conversation check and the draft says "not checked against a calendar"; automatic sending holds it.
- A text in a language chrono does not read, with digits that look like a time or date: held.
- The reply names the zone with every time.

## 8. At the moment of sending
The approval is for this text and this state of the conversation. Just before sending, everything is read again. A newer message, a new unanswered one of ours, a changed calendar: the approval is void and the draft is held again with the reason.

A send has these states in the registry: `claimed` (60 seconds, then free) -> `handed` (written before the service is called) -> `sent`, `refused` (surely not left) or `unknown`. A start of Cardea frees `claimed` and turns `handed` into `unknown`. `unknown` counts as sent; the operator says "it left" or "it did not". A failed send no longer goes back to `held` unless the service surely refused it, and a reply left in `sending` by a crash is picked up the same way.

Who loses a claim: a live answer waits up to 20 seconds and is then held with a notice; everything else is held. Nothing vanishes.

Gmail: the adapter reads the draft, asks the gate with those bytes and all recipients, and sends **those bytes**, not "the draft as it is by then". One recipient stopped stops the mail.

A stopped mail draft is not written into the mailbox, because it could be sent there by hand past us. It is kept in Cardea, can be edited and dropped there, and a yes writes it and sends it; on a connection that only drafts, the yes writes it and says that sending is by hand. A draft already in the mailbox that a later message makes wrong is taken back when nobody has changed it, else it stays and the operator is told. What a person sends by hand from their mailbox is outside Cardea; the page says so.

Commands that send go to the running service, which holds the connections. When it is not running they say so and send nothing.

## 9. With Human Review
The gate runs before a request is filed and again before the send. The request carries what is out on other channels (channel, time, and the words this receptionist may see). Its yes counts on top of an unanswered message only when that message was in it. A refusal by the gate after a yes gets its own outcome, `held_again`: the reply stays and is filed again with the new facts. Today such a refusal ends the reply for good.

## 10. Proof that nothing goes round it
- A conformance test sends through every registered channel and booking adapter without a permit, with a used one and with one for another text: each refuses.
- A source test fails when a file outside the list calls a service's sending address or an adapter's sending function.
- Surfaces: the same refusal through the CLI, the API and MCP.

## 11. Risks
- Too strict: a broken mail connection silences other channels for people who also have mail. Accepted; the operator is told at once, one notice per connection and hour.
- Date reading is imperfect. The failure is a held draft, not a wrong date sent.
- Speed of text answers: the history is cached per person for a minute and always re-read for anything approved.

## 12. Order
record, gate, approve, then mail by address (Gmail, IMAP) and dates side by side, then the free day. After "approve" no second message leaves from our own records; after the last one the whole rule holds. Automatic sending stays held for people with mail until reading by address is in.

## 13. Scale
Medium to large: seven stories, each leaves a working product.

## 14. Open for the operator (defaults apply until they say otherwise)
1. An invitation of the calendar service is not "a message without an answer".
2. When a needed channel cannot be read, a person in a running text chat gets silence and the operator a notice, not a fixed line.
3. After a call one message goes by itself where that is switched on; a second one waits for a yes.

## 15. Answers to the grill
| Finding | Answer |
|---|---|
| G1 a call and the mail after it are two people | Ties from calls and bookings stop messages without sharing anything; the registry is keyed on address ids; disagreeing links all count (3.1) |
| G2 transcripts are no history | A durable row per message heard and left (3.2), its own first story |
| G3 stopped mail draft cannot be approved | Kept, edited and approved in Cardea; stale ones taken back (8) |
| G4 Gmail sends a draft, not a text | The checked bytes are sent; every recipient is checked (8) |
| G5 crash and unclear sends | States, lease, start-up rule, what the loser gets (8) |
| G6 "asked" cannot be proved | Dropped as a purpose. After a call they answered, one ordinary message goes (5) |
| G7 bookings during a call | `calendar` is registered and never stopped; commands go to the running service (5, 8) |
| G8 Human Review ends the reply | New outcome `held_again`; the request carries other channels (9) |
| G9 missing ways out | Table and rules completed; one draft from the desk (4, 5) |
| G10 no reading by address | A story each for Gmail and IMAP; what holds until then (6) |
| G11 busy with the same person | Agreed times on record skip the busy check; attendees where given (7) |
| G12 free day must be named | Free times go into the drafting; first free day is named (7) |
