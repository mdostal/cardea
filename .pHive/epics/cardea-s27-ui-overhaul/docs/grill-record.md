# Grill Record — cardea-s27-ui-overhaul

**Source draft:** `.pHive/epics/cardea-s27-ui-overhaul/docs/design-discussion.md`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 1
**unresolved_count:** 9
**Answered:** all nine, in the second draft of design-discussion.md
**Generated:** 2026-12-26T18:31:17-06:00

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 3 findings
- Unresolved tensions: 2 findings
- Convention violations: 1 finding
- Posture mismatches: 1 finding

Paths below are under `apps/operator-ui/src/` unless they start with `docs/`, `.pHive/` or `apps/`.

## Vocabulary mismatches

- **V1** — "Receptionists" would be the name of two different lists. In the app a receptionist is already the thing in the top menu; the menu entry "Assistants" is the list of who answers for it.
  - Draft location: lines 10-11 ("The menu entry "Assistants" becomes "Receptionists"")
  - Reference: `.pHive/CONTEXT.md` (Receptionist: own policy, calendars, knowledge); `app/Switcher.tsx:118-138` ("Choose a receptionist", "Add another receptionist"); `screens/Roles.tsx`, which says "Choose a receptionist in the top bar" and then shows tick boxes of assistants for it; `screens/PhoneNumbers.tsx:109-121`, one form with a "Receptionist" box and an "Assistant who answers" box.
  - Why this matters: after the rename that phone form has two boxes with the same name, and the page reads "choose a receptionist, then tick the receptionists that answer for it".
  - Question for planner: when one receptionist is answered by two voices, what does the screen call the receptionist, and what does it call each of the two?

- **V2** — "Job" is meant to be what a receptionist does, but one of the jobs is already called "Receptionist", and another "Team assistant".
  - Draft location: line 10 ("What it does is its **job**")
  - Reference: `setup/first/draft.ts:11-16` (`ROLE_WORDS`: Receptionist, Call screener, Sales, Team assistant), shown under "Which job" in `setup/first/ConnectPlace.tsx`. "Assistant" also names the one that sits in on meetings (`screen/CallScreen.tsx:238`, `meetings/MeetingCompanion.tsx`) and the setup helper (`setup/SetupChat.tsx`).
  - Question for planner: what are the four jobs called, and which uses of "assistant" stay on purpose (sitting in on a meeting, setup helper, "(AI assistant)" in a meeting name)?

## Hidden assumptions

- **H1** — Draft assumes "who answers" is one setting shown in three places. It is two settings, and the three controls can do different things.
  - Draft location: line 13 ("set on the Receptionists page only")
  - Evidence: Phone uses `numbers.assign`, which sets the receptionist and the assistant of one number (`apps/receptionist/src/operations/ops/phone-lines.ts`). Assistants and Customize use `roles.assign` for the whole role. Only Customize can start weekly turns (`customize/WhoPart.tsx`, `turn: 'week'`); `screens/Roles.tsx` reads and sends no `turn`, only weights.
  - Why this matters: keeping only today's Assistants page takes away choosing who answers a number, which is also a step in getting one ("3. Who answers", `screens/PhoneNumbers.tsx:364`), and takes away weekly turns.
  - Question for planner: where does the owner say who answers one particular number, and where do weekly turns go?

- **H2** — Draft assumes calls, meetings and messages are one list that a filter can narrow. They are separate pages with separate data and their own work on them.
  - Draft location: lines 14-15 ("The kind (calls, meetings, messages) is a filter on All")
  - Evidence: `screens/Calls.tsx` reads `calls.list` only. Meetings reads `meetings.list` and holds the join form, the chat import and calendar sync. Messages reads `messages.list` and has mark-read. Mail threads reads `inbound.list` and has quarantine release and owner change. LinkedIn (`screens/LinkedIn.tsx`) is a paste form, not a list. The draft's list of kinds names neither mail nor LinkedIn. Each list has its own limit, so a merged "All" would have gaps in time and counts that are only of what was loaded.
  - Why this matters: this is a new merged list plus new homes for several tools, not a tab change.
  - Question for planner: is All a truly merged list or a chooser that shows today's pages, and where do joining a meeting, pasting a LinkedIn message and releasing a quarantined thread live?

- **H3** — Draft assumes setup knows which offers are done. It only knows how far the person has pressed.
  - Draft location: line 16 ("says which offers are done")
  - Evidence: `setup/first/state.ts` keeps `next`, one counter in this browser; "Not now" in `setup/first/ConnectPlace.tsx` adds one to it, the same as moving on after finishing. The phone and calendar pages do not receive anything that says they were opened from setup, and setup may be finished on another device.
  - Question for planner: is "done" read from what is really connected on the server, and how does a page know it was opened from setup, also after a reload or a sign-in at an outside service?

## Unresolved tensions

- **U1** — "Old addresses open All with the filter set" against "old addresses keep working". Several old addresses point at one item or carry an action, not a kind.
  - Draft location: line 15; `docs/research-brief.md` in this epic, "Old addresses keep working"
  - Evidence: `/messages/:id`, `/live/:id` and `/inbox/:id` in `app/routes.tsx` open one item, and push notices use them (`apps/operator-ui/public/notify-sw.js`). Notices already sent link to `/ui/meetings#<receptionist>/<booking>` (`apps/receptionist/src/channels/notices.ts:147`) and `/ui/inbox` and `/ui/replies` (`apps/receptionist/src/triage/report.ts:24`). The shortcut "m" and the unread badge are tied to `/messages` (`app/Shortcuts.tsx:17`, `app/Shell.tsx:42`).
  - Tension: a filtered list is not the item somebody was told to look at.
  - Question for planner: for each old address, including those with an id or a `#` part, what exactly opens?

- **U2** — The goal is one press to the thing that waits, and the draft adds another place where things wait.
  - Draft location: line 6 ("reaches the thing that waits in one press"), line 14 ("Waiting for you")
  - Evidence: Home has a count of approvals and booking requests and shows both; Approvals is a tab under Home and shows booking requests too; Mail threads shows booking requests a third time (`inbox/HeldBookings.tsx` is used in all three). Held replies, held meetings and unread messages are counted elsewhere. The draft does not say what "Waiting for you" holds.
  - Tension: two numbers for "what waits" that do not match make neither trustworthy.
  - Question for planner: which kinds of item are in "Waiting for you", and how does its number relate to the one on Home and to Approvals?

## Convention violations

- **C1** — Draft makes voice, manner and face parts of the receptionist. A recorded decision keeps them apart, and neither the draft nor the brief mentions it.
  - Draft location: lines 10-11 ("Voice, manner and face are parts of it"); line 33, where the default answer is "yes" for all of them
  - Convention: `docs/deep-dive/02-decisions-and-open-questions.md` D108: an assistant (name, manner, look) and a role (a receptionist: audience, knowledge, rules, memory) are kept apart and paired per call; one assistant may hold several roles, and one list serves the whole install. `docs/assistants-and-roles.md` teaches this to users and says an assistant's voice and look follow it to every role.
  - Why this matters: if the voice looks like a part of one receptionist, an owner who changes it does not expect the other receptionists to change too. The warning about one assistant answering both outside and for the team also loses its words. Open question 1 asks only about the word, not about this.
  - Question for planner: does this epic amend D108 for what the owner sees (and record that), or does the screen keep two things with two names?

## Posture mismatches

- **P1** — Draft changes words on screens only, while the project keeps the page, the command line, the API and the AI tools as equal ways in, with texts shared between them.
  - Draft location: lines 11-12 ("Screen words change; operation names ... do not"), line 28 ("A word list test reads every screen text")
  - Posture reference: D27 (every operation on every surface). The approval sentences a person reads on the page are written by the server (for example "Remove assistant ..." in `apps/receptionist/src/operations/ops/assistants.ts:302`), so a test over the screen files does not see them. Pages also print commands such as `cardea assistants set` (`screens/Customize.tsx:104`), and more than twenty files in `docs/` use "assistant".
  - Why this matters: the draft itself says a half rename is worse than none.
  - Question for planner: are the server's approval sentences, the setup wizard and the docs in this epic, and if not, how does an owner match "receptionist" on the page with "assistant" in the approval or the command beside it?

## Notes

- V1, C1 and open question 1 are the same root. Settling D108 on screen first may settle all three; polish item P19 and the "Who answers" move depend on it.
- "Medium" and `--lite` rest on item 3 being a tab change; H2 bears on that.
- Setup talk: `setup/SetupChat.tsx` labels the owner's line "You" and passes `source="operator"`, so it is already told apart in words. What remains is the outside-text box around it. No finding.
- The seven tabs, the return to Settings from the phone page and the remaining polish items match the audit reports.

## Out of scope (this pass)

This record proposes no solutions, scores nothing and gates nothing. Each finding ends with a question the draft should answer before stories are written.
