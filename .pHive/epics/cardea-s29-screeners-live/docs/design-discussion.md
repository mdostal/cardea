# Design discussion: two assistants screening real calls

Second version, 27 December 2026, after [the grill](grill-record.md) of the first. The answers to its 25 findings are in section 8.

## 1. What are we doing?
The operator wants two assistants answering their screening calls from tomorrow, sounding like themselves, and passing the right people through. They also asked for a Meetings section with minutes, decisions and action items, a menu to switch organisations, and Google Calendar by one sign-in.

Done means:
- a call to the number is always answered or, when it cannot be, the operator is told;
- a wanted caller reaches the operator's phone; if nobody takes it, voicemail included, the caller leaves a message;
- both assistants answer on the screening role, each with its own name and voice;
- each greets with a line from its own list, not the same one twice running to one caller;
- the imported character talks like the character;
- after a meeting the page shows what was decided and who does what, and items can be ticked off;
- the company menu moves between organisations that share nothing.

## 2. What I found
The brief has the detail. What shapes the plan:
- The page can already connect a Plivo number and open a way in. No real call has ever used it, so it counts as untested, not as done.
- The way in is tried once at start and each number is given its address once. A failure lasts until the next restart, with no word to the operator.
- On Plivo a put-through counts as taken when the dial status is `completed`. Plivo's documentation does not say what the status is when voicemail answers and nobody presses the key, nor what its `connected` event means. Only a live call can tell.
- The personality is lost twice: cut in the import, then hidden by the assistant's one-word bio.
- The greeting is read twice in a call, and the assistant pick is stored only for roles with a mix.

## 3. Proposed approach

### Slice 1: a line that can be trusted (tonight)
`s29-line-stays-up`. The way in is started again, more and more slowly, until it works. Every minute Cardea asks its own public address from outside and compares it with what each number was given; a number on an old address is given the new one again. What is wrong shows on Home and on the number, in plain words, and clears by itself.

`s29-put-through`. Cardea asks Plivo for the dial's events and counts a call as taken only when the key was accepted. A live probe records what Plivo sends for: answered with the key, answered without, declined, unanswered, voicemail. Until the probe has run, anything unclear goes back to the caller for a message. "How to reach me" becomes a setting: my phone (default when there is a number), this app, or this app and then my phone.

`s29-missed-calls`. A caller who hung up after a failed put-through, a busy answer, and a call the phone company lists but Cardea never saw all become a missed call in Calls, with a notification. An address for the phone company to use when Cardea cannot be reached can be set per number.

`s29-live-screeners`. The run sheet, done through the page: both assistants allowed on the screening role with an even split; recording not audio; the operator's phone as the person to reach; the calendar; the number on that role; the machine kept awake; six test calls from a second phone. It uses today's opening line and a typed 300-character bio, so it needs nothing from slice 2.

### Slice 2: how they sound (tonight if slice 1 holds, otherwise tomorrow)
`s29-full-personality`. New optional manner fields: traits, humour, how it treats people, catchphrases, examples. The importer fills them uncut. They are kept in a file beside the character package, so an older release ignores them instead of losing the character. The prompt gets one "Character" part in the operator block, at most 1,800 characters: use the manner in every reply, a catchphrase at most once, no jokes with somebody upset, in trouble or in a hurry. A typed tone wins over the traits, and the prompt says so. "Refresh from Flayr" exists and brings an imported character up to date.

`s29-greetings`. A list per assistant, in a table and an operation of its own (`assistants.greetings.set`), so nothing that rewrites the assistant can drop it. Lines have a kind: `hello` (must contain `{name}`), `extra` (a short remark in character), `asks_who` and `offers_help`. Every line and every kind has a switch. The role decides which question is asked; the assistant decides how. The whole greeting is at most 220 characters. One pick is made when the phone answers, stored for that caller until the call is recorded, and every other read uses that stored pick or none. The whole list is one approval. "Suggest some" drafts from the manner or the typed tone, code drops what breaks the rules, nothing is kept until a person adds and saves it. In a meeting the pick is made on joining; later joiners hear only the hello.

### Slice 3: Meetings
`s29-meeting-notes` adds a summary and decisions to notes, and gives each action a row of its own with an owner, a day it is due and a done mark. Notes stored before show as they are, and their actions get rows when first opened. `s29-meetings-page` puts Meetings in the side menu: list, then summary, decisions, actions to tick, topics, transcript, Copy. `s29-just-take-notes` sends an assistant that only listens, and gives meetings captured on this computer their notes.

### Slice 4: Google and organisations
`s29-google-one-sign-in`: one Google client for the install; one consent covers reading and booking for every receptionist. `s29-more-homes`: names for services, restart and updates that belong to one home, so two installs can run on one machine. `s29-org-menu`: the menu shows "In this Cardea" (shared) and "Separate Cardeas" (walled). A separate one is a plain link to its address. The list holds a name and a local address only, in a file of the user account, not in any install.

## 4. What could go wrong
- **High**: the computer sleeps, loses Wi-Fi or restarts. Slice 1 repairs what it can and tells the operator. It cannot answer a call while off; that needs the fallback address or a server.
- **High**: Plivo reports voicemail as a taken call. Unclear means "take a message" until the probe says otherwise.
- **High**: a release in the day drops calls. No update during calling hours on the first days; updates wait for an idle line as now.
- **Medium**: the lively character annoys a serious caller. A scripted test with upset and hurried callers must pass before the full personality is on for the screening role.
- **Medium**: turning notifications on stops the phone ringing. The setting above, and the default, fix it.
- **Low**: a catchphrase becomes a tic. Once per conversation, checked in the scripted test.

## 5. Dependencies and constraints
PR #672 and its release first. The phone company's keys are typed by the operator on the page. One full check at a time. D41: a changed way of speaking takes a signed-in person's yes.

## 6. Questions, with the default used
1. Who answers the screening role? Both, evenly; a caller keeps the one they met.
2. May the character joke with strangers? Yes in the greeting and small talk, not when saying no.
3. Do greetings replace the role's written line? Yes, for the two assistants of this install.
4. Which second organisation? The operator's own choice, empty until they set it up.

## 7. Verification
Vitest for schema, import, picks, retries and page behaviour; the four browser walks; the conformance suite; scripted callers with a judge for manner; six live calls on the real number. Not verified: more than one machine, Microsoft and Apple calendars, carriers other than Plivo live.

**Scale: large.** Four slices, each usable by itself.

## 8. Answers to the grill
| Finding | Answer |
|---|---|
| V1 | The lines are "greetings" on the page and in storage. The character's manner note is left out of the prompt when a greeting was picked. |
| V2, P1 | Two labelled groups in the menu. The list of installs is outside every install, is read only by a browser on this computer that reaches the whole install, and is recorded as decision D140. |
| H1, H2 | `s29-line-stays-up`. |
| H3 | `s29-missed-calls`. |
| H4 | "How to reach me" in `s29-put-through`. |
| H5 | The draft was wrong: on the phone the notice comes first. The order stays. The run sheet checks that recording is not audio, and the page says that a Plivo line cannot answer with it. |
| H6 | Agreed: untested. The probe is part of `s29-put-through`. |
| H7, H8, H14 | A separate pick step with its own table, keyed on contact, open until the call is recorded or six hours. Only the desk answering a new call makes one. A withheld number has a pick for that call only. Two calls at once from one number share it. Erasure and retention cover it and the assistant pick. |
| H9 | Made on joining; later joiners hear only the hello. Not needed tonight. |
| H10 | Both voices are heard on the phone in the run sheet. |
| H11 | A file beside the package. |
| H12 | Operator block, with its own scripted test and a cap. The fixed rules do not change. |
| H13 | Actions have their own table. |
| U1 | Accepted: slice 1 first. |
| U2 | First steps of the run sheet. |
| U3 | The one-word bio is replaced in the run sheet; the prompt states which wins. |
| U4 | The role chooses the kind of question; an empty or switched-off list falls back to today's line. |
| U5 | Every line and kind has a switch; both assistants get a set in `s29-greetings`; Google is in slice 4 and the operator was told. |
| C1 | Own operation and table. |
| C2 | Greetings: protected, one approval for a list. Suggest, ticks: ordinary writes. Just take notes: as joining a meeting today. All on CLI, API and MCP; adding an organisation is excluded in writing from API and MCP. |
| C3 | Name removed, and the local commit that held it was replaced before any push. |
