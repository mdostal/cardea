# Grill record: cardea-s34-all-conversations

**Read against:** `origin/dev` at fcddca2e3, 28 Dec 2026. **Scope:** the plan, and slices 1 to 4 in depth. **Round:** 1. **Open:** 2 (at the end).

Each objection is the strongest one found, with what settles it and the test that proves it.

## Privacy of the number

- **P1. "A hash was a promise. Storing the number breaks it."** True, and worth a decision of its own: D157. The promise that stays: the number never leaves the operator's machine. It is not in a log, an event, a prompt or a spoken line. The channel's own field for it is taken off before the conversation begins, where `listedName` is taken off today. *Proof:* `test/channels/shared-memory/caller-number.test.ts` looks for it in every model request, event and spoken line.
- **P2. "read_sensitive hides the number, but a search answers yes or no."** A caller with `read` only could ask for `+1555…` digit by digit and read the count. **Changed:** `search` needs `read_sensitive`; without it the operation refuses instead of searching. The design only said that the fields are null.
- **P3. "null can mean hidden, withheld or never kept."** Three facts, so three fields: `sensitive_withheld` for the caller's scope, `number_withheld` for a caller who hid it, and null for a call from before.
- **P4. "Phone companies send a fake number for a hidden one."** Twilio sends numbers that spell ANONYMOUS or RESTRICTED. One of them passes as a possible number, so every such caller would be one contact, with one memory. **Changed:** those are read as withheld, for the contact id too.
- **P5. "The dialled number is the operator's, but it would sit in every call."** Only an id of the line is kept. It is random, not made from the number, and stays when the number is moved, let go or taken again.

## Walls

- **W1. "An operation across receptionists is the first hole in D10."** `slugArg` guards one name; these operations have none. Each takes the list of receptionists, keeps those `mayReach` allows and refuses the rest in the words used for one that does not exist. Each file is opened by its own store; nothing is attached or joined in SQL.
- **W2. "One contact id over the whole install joins a client of two companies."** The salt is per install (D58), so People would show that a customer of company A also rang company B. **Changed:** a person is one row per company (the brand), never across two. The design had one row over all files.
- **W3. "A count tells of what is out of reach."** Counts, people and withheld calls are added up from the files in reach only. `conversations.find` gives the same empty answer for an id that is out of reach and for one that does not exist.
- **W4. "not_read tells a limited token of others."** It names only receptionists that the caller asked for or may reach.

## Limited tokens and the browser

- **L1. "A new operation that crosses receptionists reaches every signed-in phone."** Not by itself: a browser may call only what is on its list, and that list must equal what the screens call. The three operations go on it with s34-conversations-page. The stories had it in slice 3; the contract test refuses that, rightly.
- **L2. "receptionist.list leaks a colleague's assistant."** The name of who answers is already part of the shown name. Line ids are given for the lines the receptionist itself answers.

## Performance

- **F1. "Twelve files, each opened, searched and counted, for every press."** The service keeps its stores open. A page reads at most `limit + 1` rows of each file by an index on the time it ended. Counts and search run in SQL. Message lookups had no index by call; the migration adds one. *Proof:* `test/calls-store/conversations-latency.test.ts` measures 12 receptionists with 5,000 calls.
- **F2. "Offset paging over a merge repeats rows when a call arrives."** The cursor is the merge key itself, so a page starts after the last row and not after a number of rows.
- **F3. "People needs every contact of every file for one page."** Yes: a group per contact with three numbers, about a hundred bytes each. Names and numbers are read only for the page that is shown. Good to some hundred thousand calls; a stored index is for later, if ever.
- **F4. "Finding the line costs the caller time."** The lookup starts as the call begins and is waited for only when the call is written, after it ended.

## Retention and erasure

- **R1. "The number outlives the words."** The design's default was as long as the call record. **Changed:** it goes with the transcript, at `retention.transcripts_days`, as does the name the number is listed under, which had been left behind. That a number was withheld, and the line, stay: they name nobody.
- **R2. "Forget this person finds people by contact id. What of a call whose id is not theirs?"** The number is a column of the call, and the call row is deleted with the person. A call by the same number under a linked contact is found by the link, as before. *Proof:* `test/data-handling/caller-number.test.ts`.
- **R3. "A restored backup brings the number back."** As it does the transcript; `docs/data-handling.md` already says to erase again after a restore.

## Older data

- **O1. "Calls from before have no number, so People looks broken."** They are listed under their contact with the number null. The page says from which date numbers were kept (s34-people-page).
- **O2. "Who holds call X is ambiguous if two receptionists have the same id."** `conversations.find` returns a list.

## Open, for later slices

1. A person who rang once with a shown number and once without is two entries. Nothing can join them, and nothing should.
2. The brand is typed text, so one company spelled in two ways is two companies. That errs on the side of the wall. A company record belongs to s34-company-sharing.
