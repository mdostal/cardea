# Respect the date somebody gives

Plan for the operator, 29 December 2026, second version, after the grill (`grill-record.md`, answers at the end). Nothing is built
before it is read.

## Goal

"After the holidays", "next month", "I am away until the 12th": the receptionist answers once and warmly, a real reminder is
stored, and Cardea sends that person nothing before the date. The operator sees the reminder and decides what happens then.

## How it sounds and looks

> Caller: "It's a bit much right now, can we talk after the holidays?"
> Receptionist: "Of course. I have noted that for the week of January 4th. Enjoy the holidays."

- No question after it and no offer of a time. If they go on talking, it answers as always and does not come back to the date. If
  they then want to book, they may; the reminder closes as "booked".
- In messages: one answer, then silence until they write.
- The operator sees "Reminders" on Home and on the person's page: day, who, what they said, what was promised, on which channel.
  Change the day, done, drop.
- On the day: a notification and an entry at the top of Home, which stays until somebody closes it. **Nothing is sent.**

## From words to a day

The model marks that somebody asked for later, with their words. Code finds the day, between tomorrow and 13 months, **in the time zone of
the receptionist**, moved from a weekend to Monday.

| Said | Day |
|---|---|
| "until the 12th", "back on the 12th" | the working day after the 12th; the 12th |
| "after the holidays" from November 15th to January 6th, "in the new year" | the first Monday from January 4th on |
| "after the holidays" at any other time | no day: the operator is asked to set one |
| "next week", "next month" | its Monday; its first working day |
| "in spring", "after the summer" | March 20th, September 1st |
| "later", "not now" | no day |

"No day" means: no promise of a reminder and no question; it is taken down as a message. The operator sees both the words and the day.

## Said only when stored

- **Lines with Cardea's own speech, and written channels:** code stores first, then adds the sentence with the day itself. If storing fails:
  "I will pass that on."
- **Live voices and a phone agent hosted elsewhere** speak their own words, so code cannot stop a sentence there. They are told to say "I will
  pass that on" and never to name a reminder. When the conversation is over, the reminder is made from the transcript. A check of what they said
  marks the call when they promised one all the same.
- **When every answer waits for the operator's yes:** the reminder is made at once and shown with the draft; the promise counts when the draft
  is sent. If it is dropped or runs out, the reminder stays for the operator to decide.

## Nothing before the day

There is no single door today: dispatch, held replies, bookings and calls each send by themselves. So each sender gives **the kind of this
message** to one check, and the check decides:

| Kind | Examples | Before the day |
|---|---|---|
| answer | a reply to the last message of that person | goes out |
| asked for | booking confirmation, a changed meeting, the one-pager they asked for on the call | goes out |
| reaching out | first message, follow-up, outgoing call | held, `asked_to_wait` with the day |

- A sender without a kind does not compile, and a test lists every place that sends.
- The check runs in the same step in which a message is claimed for sending, and again just before a phone is dialled. If it
  cannot read the waits, reaching out is held.
- **Follow-ups** get a waiting state in the outreach list: the person keeps their place, is no longer due, and after the day waits for
  the operator's yes. "After the holidays" as a reply to outreach therefore no longer counts as finished. The product that gave the list can
  read `asked_to_wait` and the day.
- A message already on its way, or a phone that already rings, is not called back.

**What Cardea cannot hold:** a draft that lies in the operator's own mailbox or on LinkedIn and is sent there by hand. Cardea marks its own copy,
takes back a mailbox draft where it can, and says so on the reminder. The promise of the receptionist is about what Cardea sends.

## Who is meant

| How sure | Reminder | Holds |
|---|---|---|
| Number vouched for by the phone network, or a confirmed link | yes | everything to that person's known addresses |
| Mail or number that is only claimed | yes | only this conversation and outreach that this person was replying to |
| Name only, hidden number | yes, with the words | nothing |

So a stranger can at most stop an outreach thread that they are part of. The operator can widen a wait to any address with one press.

A wait holds for all receptionists of the install. It is kept apart from the memory of callers, as a bare fact (address id, day), so it also
works where receptionists do not share memory; the words are seen only by the operator and by the receptionist who heard them. A person who calls
and is also on a mail list is two people until somebody links them; the reminder offers that.

## A stop

"Never contact me again" ends the reminder and holds for good, for all receptionists. Today a stop is kept per receptionist and only
recorded by hand or by key 9. Here it becomes the same kind of fact as a wait, without a day. Hearing it in a conversation belongs to the epic for
outgoing calls (PANT-4101) and uses this store.

## Who may do what

The switch "Respect a date somebody gives" is on for every receptionist. Turning it off, sending in spite of a wait and dropping a wait before
its day need a person (D41); over API and MCP they are requests. Making or moving a reminder later is free. A receptionist with the switch off asks
for a time as today and makes no promise; a wait promised by another still holds for it.

In meetings a receptionist may not promise dates today. That rule stays: there it says "I will pass that on", and the reminder is
made afterwards.

## Keeping and erasing

A reminder goes with the person's erasure, and 30 days after it is done. **The bare fact of a stop stays after erasure**, as an id that cannot be turned
back into an address, or outreach would start again. Erasing also takes the person off waiting outreach lists; the page says which.

## First cut, in this order

1. Kinds, the check, waits and stops set by the operator by hand, the waiting state of outreach.
2. Reminders: store, page, notification.
3. Hearing it: own speech and written channels, with the sentence from code; then live voices and meetings from the transcript.

## Not in it

Outreach that starts by itself on the day, reminders for the operator's own to-dos, calendar entries.

## Risks

- "Next week is fine" answers an offered time and is not a wish to wait. Both kinds are in the test list, with other ways of saying them.
- A date misheard holds back something wanted. The operator sees it at once and can move it.

## Questions, with the default taken

1. Does a promise hold for all receptionists? Default: yes.
2. "After the holidays" is the first Monday from January 4th? Default: yes, one setting.
3. Off for sales by default? Default: no, on for everyone until switched off.

## Answers to the grill

| Finding | Answer |
|---|---|
| H1 no common point, drafts elsewhere | One check that every sender must call, by type and by test. Drafts sent by hand are named as the limit. |
| H2 live voices | They make no promise; the reminder comes from the transcript. |
| T1 more than one kind per way | The kind belongs to the message, not to the way out. |
| H3 claimed addresses | The table in "Who is meant". |
| T2 races | Checked in the claiming step and before dialling; closed when it cannot read. |
| T3 answers that need a yes | The promise counts from sending; the reminder exists before. |
| H4 no waiting state | Added to outreach; follow-ups ask the check too. |
| T4 erasing, stops | Stops for the whole install, kept as a bare id; outreach entries are cleared. |
| V1 day, time zones | Example and rule corrected; the receptionist's time zone; no guess for other holidays. |
| T5 shared memory off | A wait is a bare fact outside the memory of callers. |
| C1 approval, meetings, decision | See "Who may do what"; proposed D167. |
| H5 brief, push, day unseen | Home and a new notification kind `reminder`, id only; it stays open until closed. The brief shows it when it is on. |
