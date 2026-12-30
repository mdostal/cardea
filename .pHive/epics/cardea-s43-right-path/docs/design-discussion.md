# The right path for each call

Plan for the operator, 29 December 2026. Built after the note-taker core stories. Second version, after
the grill (`grill-record.md`, answers at the end). The second version has not been grilled again.

## Goal

A caller is understood, taken along the path that fits, asked the few things that matter there, and what they said is found again as facts.

## What is there

- Seller and partner paths with limits in code: no putting through, booking or link for a heard-out caller; terms of partners in two directions
  that cannot be swapped (`screening/seller-turn.ts`, `screening/partner-turn.ts`).
- The kind sticks once it is seller or partner. That is on purpose: a seller must not talk their way to being put through.
- One list of at most six questions per receptionist. A job offer counts as ordinary work.
- Facts exist during the call only. Afterwards: a message, a summary, notes, and for heard-out callers a proposal for the contact book.
- A check that takes out "we are not affiliated with ..." exists since PANT-4170, with holes.
- No phone line gives its speech recognition any names. They were removed on purpose (PANT-3522).

## The parts, in order

1. **Names** (`s43-invented-ties`, `s43-heard-as`, `s43-hearing-names`), first and alone, because it affects callers now. The check is repaired
   before anything else. The list of spellings works on what is written and on how the model understands the caller. Whether the recognition gets
   the names is decided by a measurement, since it has harmed before.
2. **The store** (`s43-facts`) before the paths, so that each path writes into it from its first day.
3. **The callers** (`s43-callers`), then **the paths** (`s43-path`, `s43-sellers-partners`, `s43-job`). A path is a kind, its facts and what it may do. Code holds it, the model proposes it. The limits only
   ever add up during a call: a change of path brings its questions along and opens nothing that was closed.
4. **Showing and handing over** (`s43-show`, `s43-hand-over`, `s43-one-pager`).

The four paths ship with their facts. The operator can change the wording and leave out facts; own paths of theirs are not part of this.

| Path | Facts | Ends with |
|---|---|---|
| Job or contract | name, company, role, client, length, pay, place, contract terms, next step, how to reach them | a message, or a held booking |
| Seller | name, company, offer, cost, how it works, how to reach them | a short pitch back that fits their business, then goodbye |
| Partner | name, company, what they do, terms and their direction, how to reach them | the request for a one-pager |
| Everyone else | as set today | as today |

The pitch back uses only what the operator made public, and one or two sentences. It is said once.

## How it fits with what is planned

- The kinds of the value rating (buy, hire, partner, advice, pitch) stay; a path is mapped to one of them, so there is one list to maintain.
- The library (s25) owns keeping files. `s43-one-pager` uses its store if it is built by then, otherwise it brings the smallest one and s25 takes it over.
- `s36-name-kept` keeps the caller's own name; this epic never touches that name.

## Not part of this

- No judgement of whether a job is good. The facts are shown; a rating is another story (value rating).
- No path for mail and chat in this epic. The store takes them later; the paths are written so that a channel can use them.

## Risks

- **More questions make calls longer and stiffer.** One question per turn, the short list first, and scripted callers count the turns.
- **The path is a way around the limits.** Hence the rule that limits only add up, and callers in the adversarial set who try it.
- **Live voice speaks before a check has read the sentence.** The first story measures how much gets out and says so.
- **A corrected name can be wrong.** The words as heard stay, and the caller's own name is never corrected by the list.
- **Pay and terms are delicate.** They stay on this machine unless switched on for the contact book.

## Questions for the operator, with defaults

1. Does a recruiter hear a rate? Default: no, the assistant asks for theirs.
2. May the facts about pay go to the contact book? Default: no, only that they exist.
3. Is a job offer put through when it is good? Default: no; a message at once, and a held booking.

## Checked by

Scripted callers with made-up names: a recruiter, one in a hurry, a seller who turns into a job offer, a seller who only says so, a partner in each
direction, a misheard name, a caller who really has the similar name. The adversarial set runs on every voice.

## Answers to the grill

| Finding | Answer |
|---|---|
| G1 | Limits add up. The wish for a meeting then goes to the operator as a message. A wrong first guess costs a booking, never a caller |
| G2 | New story `s43-sellers-partners` |
| G3 | Existing receptionists: off until switched on. New ones: on |
| G4 | Said in `s43-path`: on a live voice the path is what was reported last, the limits stay |
| G5 | Pay of a job stays out of fields and summary; seller and partner details go as today |
| G6, G7 | Facts are written at once under the call's id, with or without a line, with or without a path |
| G8 | The rule is now whether the caller asked about a tie, not whether they said a word; public ties are allowed |
| G9 | Contacts sink, not crm; no claim about what else is in the contact book |
| G10 | A correction is asked back once; no figure until then |
| G11 | The file is never filed alone unless the address is the one given |
| G12 | See "How it fits" |
| G13 | Correcting a message is part of `s43-heard-as`; a live voice gets the list as instructions |
| G14 | New story `s43-callers`, with a number of replies |
