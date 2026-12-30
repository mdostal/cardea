# Grill Record — cardea-s46-read-first

**Source draft:** `.pHive/epics/cardea-s46-read-first/docs/design-discussion.md` (no `epic.yaml` or stories yet)
**CONTEXT.md substrate:** not read in this pass (reduced fidelity)
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 0 (12 raised, answered in the second version, design discussion section 15)
**Generated:** 2026-12-29

Read from code only; nothing was run or built. Code paths are below `apps/receptionist/src/`. "Draft N" is a line of the design
discussion; "ticket" is PANT-4269.

## Summary

- Vocabulary mismatches: 1 finding (G6)
- Hidden assumptions: 6 findings (G1, G2, G4, G5, G10, G11)
- Unresolved tensions: 4 findings (G3, G7, G8, G12)
- Convention violations: clean
- Coverage gaps: 1 finding (G9)

IDs run from most to least serious across the categories.

## Hidden assumptions

- **G1 — A caller and the mail sent to them afterwards are two people here, so the commonest cross-channel case is missed.**
  - Draft location: lines 12, 18 ("Another address only through `contact_links`"), 22 (the registry's key), 45.
  - Code: a contact id is a hash of `kind:address` (`contracts/contact.ts:38`). A call is stored under the phone id
    (`adapters/channel/phone-plivo/adapter.ts:207-215`); the mail that follows it gets an `email` id (`dispatch/service.ts:494-504`).
    An address given or confirmed on a call makes no link. A booking row has the caller's contact id and the mail address side by side
    (`booking/session.ts:665-672`), but nothing reads that as one person.
  - The install salt does make one address the same id at every receptionist (`store/contact-salt.ts:1-5`). Links do not follow:
    `contact_links` is in each receptionist's own file (`store/migrations/receptionist/0013_contact_links.sql`), and two files may link one
    identity to different contacts, which then counts as no link (`knowledge/contact-links.ts:77-88`). A registry keyed on the resolved
    person can therefore hold two keys for one person.
  - Why this matters: "calls included" and "our unanswered message is on another channel" (ticket) fail for call then mail.
  - Question for planner: is an address the caller confirmed by read-back a link, a "maybe", or tied to that one call only? And does the registry
    key on the raw address ids plus all links of the install, and what does it do when two files disagree?

- **G2 — "Our own records" have no running conversation, and they contain replies that never left.**
  - Draft location: lines 19-20, 56; line 91 ("already stops double messages from our own records before the services are read").
  - Code: a text conversation becomes a `calls` row with turns only when its session ends (`calls/finish.ts:166`, `:221`;
    `calls/sqlite-store.ts:194-222`). That is after 30 idle minutes, up to 240 (`channels/text/limits.ts:33`, `:44`), and a held reply keeps
    the session open for as long as it waits (`channels/text/runner.ts:278`). So at the moment a held reply is judged, its own conversation is
    not in the table `readConversationLines` reads (`replies/conversation.ts:20`). A crash loses it.
  - Code: a reply is noted as an assistant turn when the engine gives it (`recording/host.ts:327`), before the runner holds it
    (`channels/text/runner.ts:379-388`). Dropped or edited drafts then read as "we said this". `core/linkedin.ts:36-41` already avoids those
    turns for that reason and uses `sent_text`.
  - `readConversationLines` gives every turn the start time of its call (`replies/conversation.ts:19`), although `at_ms` exists per turn.
  - A LinkedIn message counts as sent only after a person marks it (`core/linkedin.ts:276-287`); forgotten, it is invisible.
  - Question for planner: is there a durable row per message heard and per message that really left, written at that moment, and is that the source of
    "who spoke last" in place of the transcripts?

- **G4 — In Gmail the text is not known when the permit is made, and the send names a draft, not a text.**
  - Draft location: line 23 (permit bound to the hash of the text), line 73.
  - Code: approving a mail sends the draft "as Gmail holds it", with the operator's edits, read inside `sendHeld`
    (`adapters/channel/gmail/channel.ts:342-344`). After that read come the thread read and the leak guard, then `api.send(item.draft)` with only
    the draft id (`gmail/channel.ts:392`, `gmail/api.ts:122-123`). An edit in between leaves without having been checked.
  - `deliver` on a mail channel does not send at all; it writes a draft (`gmail/channel.ts:563-567`). A permit "in the sending functions" has to
    know which of the two it is.
  - Recipients are to, cc and bcc (`gmail/mail.ts:263-267`), and the operator can add some in the draft. The gate is asked for one person.
  - Question for planner: does the adapter call the gate itself after reading the draft, and does it then send the bytes it checked? Who is "the
    person" of a mail with three recipients, and do the claim and the unanswered check run for each of them?

- **G5 — The claim has no answer for a crash, and today's code turns "unclear" into "send again".**
  - Draft location: line 73 ("released after the send"; "unclear ... counts as sent").
  - Code: when a send throws, `replies.approve` puts the reply back to `held`, whatever the error was (`replies/service.ts:244-247`, `:320-323`), and
    so does automatic sending (`replies/mailbox.ts:43-47`). A timeout after the mail left invites a second approval. Only the Human Review path
    keeps "unknown" (`replies/review.ts:349-354`).
  - After a crash in between, the row stays `sending`; nothing in the code picks such a row up, and it is shown as `held`
    (`replies/store.ts:110`), although it can be neither approved nor dropped. `finish` skips it too (`replies/mailbox.ts:57`).
  - The registry is a different database file from the held replies, so claim and state cannot change in one transaction.
  - The loser of a claim: for a live text answer the runner swallows a refused delivery (`channels/text/runner.ts:215-222`) and marks the message
    answered (`:324-325`). The person's question would get nothing, and nobody is told.
  - Question for planner: which states does the registry have (claimed, handed to the service, sent, unknown), what does a start do with each, is there a
    lease, and does the loser wait, get held, or vanish?

- **G10 — "The service itself by address" is not a read the mail or Slack connections have.**
  - Draft location: line 56, line 57 (10 seconds), line 94 ("Medium").
  - Code: the Gmail client reads changes under one label, and a thread by id; there is no search by address (`gmail/api.ts:77-113`). The granted
    scope would allow it (`gmail/settings.ts:16`).
  - IMAP gives the newest message of a thread seen in this poll, and for sent mail only headers, no words (`imap/api.ts:62-81`, `:119-136`). Its one
    connection must not be used by two at once (`imap/api.ts:13`), and it sits in IDLE between polls (`:147-171`). A gate call from another channel
    has to break in on it. The automatic send runs inside the poll itself (`gmail/channel.ts:216-249`).
  - Slack has the scope for direct messages but no function that reads them (`adapters/channel/chat-sdk/types.ts:48-66`).
  - A person who wrote from a second address is not found by a search for the first; nothing in the draft says that this gap is shown.
  - Question for planner: is reading by address a story of its own per service, on a second connection for IMAP? Until it exists, does a mail person count
    as "read" or as "cannot be read"?

- **G11 — The busy check cannot leave out the meeting with this same person.**
  - Draft location: line 67 ("the meeting with this same person does not count as busy").
  - Code: `busyAcross` returns merged start and end times only, "never a title, a person or a place" (`calendar/busy.ts:3-5`, `:25-36`). A meeting with this
    person that touches another one is a single block. Google answers from free/busy, where no attendee exists.
  - Why this matters: a mail that confirms the agreed time is the plainest right message, and it is the one stopped as "busy".
  - Question for planner: is the own booking subtracted by its stored times (and how, when it is merged or was booked by hand), or does the check
    need a new calendar read with attendees?

## Unresolved tensions

- **G3 — A stopped mail draft "kept in Cardea until approved" has no way to be approved, and a clean draft in the mailbox goes stale.**
  - Draft location: line 25, line 75.
  - Code: Cardea refuses to edit or drop any Gmail or IMAP reply (`replies/service.ts:215-222`), and to approve any IMAP reply, or a Gmail reply on a
    connection that only drafts (`:159`, `:179-182`). Approval needs the draft to exist in the mailbox (`gmail/channel.ts:340-343`).
    Human Review reads its text from there as well (`core/human-review.ts:38`, `replies/review.ts:114-121`). A held row without a mailbox draft is new to all of these.
  - One conversation can hold one reply (`replies/store.ts:181-184`), and the text session takes no further turn while it waits
    (`channels/text/runner.ts:309`).
  - The other direction: a draft that passed stays in the mailbox. If another channel or receptionist writes to the person an hour later, the
    draft is still there to be sent by hand, on top of the new message. Cardea has no call that removes or marks a draft.
  - Question for planner: what does a yes do for a stopped draft on each kind of connection (write it to the mailbox, or send it)? And is an old draft
    withdrawn, marked, or accepted as a limit that the page states?

- **G7 — "Cannot read, does not send" put on the calendar ends booking during a call.**
  - Draft location: line 40 (`calendar` goes through the gate), line 49 (only the unanswered rule is lifted), line 57, line 86.
  - Code: in `book` mode the booking is made while the caller is on the line (`booking/session.ts:698-720`), and a failure is told to them as a held request.
    With the gate, a mail connection that is down turns every such booking into a request, or adds up to 10 seconds of silence before the provider's own 10 (`:714`).
  - Code: approving, moving and cancelling open the adapter in whichever process runs the command (`core/booking.ts:40-58`, `:102-114`). A CLI
    process has none of the running mail connections (the running service holds them, `core/main.ts:1127-1143`), so it cannot read through them.
  - A cancel that is stopped is worse than one that goes: the person comes to a meeting that is off.
  - Question for planner: which of the checks apply to `calendar` at all, separately for booking in a call, moving, and cancelling? Do CLI commands
    go to the running service, and what happens when it is not running?

- **G8 — Human Review ends a reply where the draft wants it held again.**
  - Draft location: line 73 ("the draft is held again with the reason"), line 78.
  - Code: a send refused before leaving drops the held reply for good (`replies/review.ts:342-347`). A conversation that changed becomes `thread_changed`, which is
    settled: the same text is never filed again (`:131-137`). The approval was already used up at the service (`:304-307`).
  - Code: the request can show one thread only, with one `unanswered` flag for it (`contracts/send-approvals.ts:31-37`), and its state is made from messages
    heard in that thread (`replies/review-store.ts:49-62`). An unanswered message on another channel has no field, and one that
    leaves after filing does not change the state.
  - Question for planner: does a gate refusal need its own outcome that keeps the reply and files it again with the new facts? Where does the request
    carry the other channel's message, so that the yes provably names it?

- **G12 — The ticket wants a free day proposed; the draft holds the message instead.**
  - Draft location: line 65 ("the one day or week still open there. More than one reading: held").
  - Ticket: "does 2 PM work?" in a thread that asked for a given week: "the reply names a day in that week that is free, and the zone."
  - A week has several days, so by line 65 this is more than one reading and is held. Nothing in the draft picks a free day or gives the free
    times to the model that writes the reply; section 7 only stops finished texts. Line 68 has the same effect without a calendar.
  - Question for planner: which step hands the week's free times to the drafting, and when a week is known and several days are free, does the reply
    name one or ask the operator?

## Vocabulary mismatches

- **G6 — `asked` is built on a one-pager nobody asked us for.**
  - Draft location: line 36 ("One-pager or booking link promised in a call"), line 47.
  - Code: the one-pager mail asks the other person for their page (`dispatch/one-pager.ts:1-5`, `:35`). It is triggered by a house rule and by code having seen a
    seller or partner (`core/call-one-pager.ts:92-97`), not by a request. It goes out as a dispatch, so its sending function sees a `first` message, and it
    can leave by itself under a standing permission (`core/main.ts:1602-1605`).
  - Code: for the booking link there is a contract, but no adapter with the `email` capability it looks up (`booking/link.ts:17-19`,
    `core/receptionist-runtime.ts:1211`), so that way out does not exist today. A one-use link made when a booking cannot be moved goes to the operator
    to pass on (`booking/service.ts:312-323`).
  - The record of a call has an outcome, turns and a free note the model wrote (`Email: ...`, `core/call-one-pager.ts:42-49`). No field says "they asked for X, to
    be sent to Y". With recording off, the turns are missing too (`calls/sqlite-store.ts:152-156`).
  - Question for planner: which code writes a request record during the call, from what (a tool call, or the caller's own yes as in
    `booking/email.ts:25`)? And is our own ask for a page `asked`, or an ordinary `first` on top of a call that they answered?

## Coverage gaps

- **G9 — Ways out missing from section 4, and one with no rule.**
  - Draft location: lines 31-42, 44-52.
  - The desk drafts twice for one person, from two receptionists, on purpose: the destination's reply and then the screener's thank-you
    (`desk/intake.ts:1158-1167`, `:985-999`; both as LinkedIn drafts, `core/desk.ts:135-150`). Under the rule the second is always on top of the first.
    "Another of your assistants wrote" (draft 61) becomes the normal notice for every hand-off.
  - Meeting chat is text to outside people: the introduction with the operator's text and links (`meetings/networking/intro.ts:133-139`), a companion line
    (`meetings/runner.ts:1112-1117`), the picture question (`:1283`). Draft 42 excuses "words inside" a meeting without naming these.
  - The channel for other agents answers through the same `deliver` (`adapters/channel/a2a/channel.ts:71-75`); the table does not say whether an agent is a person.
  - `fixed` is in the table but has no rule in section 5, so it falls under "anything else ... needs an approval". The runner sends such lines after a
    reply or with no new message: "I cannot read files" after the answer (`channels/text/runner.ts:392-393`), the closing line
    (`:295-297`), and the later word that a phone was linked, which follows our own code message (`:478-480`). Each is ours on top of ours.
  - Code: the operator's typed line bypasses the runner's own `deliver` and calls the adapter's (`channels/text/runner.ts:692-697`), so a gate placed in the runner misses it.
  - Question for planner: for each of these, in or out, and by which purpose? What is the rule for `fixed`, and is the desk's thank-you dropped or joined to the reply?
