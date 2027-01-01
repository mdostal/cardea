# Grill Record — cardea-s37-several-carriers

**Source draft:** `.pHive/epics/cardea-s37-several-carriers/docs/design-discussion.md`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 12
**Generated:** 2026-12-29T15:45:00-06:00

Code read at `72a158370` (worktree `who-calls`), paths below `apps/receptionist/src/` unless they start elsewhere. Nothing was run. Findings are in order of weight inside each category.

## Summary

- Vocabulary mismatches: clean
- Hidden assumptions: 6 findings
- Unresolved tensions: 3 findings
- Convention violations: 3 findings
- Posture mismatches: clean

## Vocabulary mismatches

Clean.

## Hidden assumptions

- **H1** — Draft assumes that a receptionist can answer on any company's line as it is.
  - Draft location: lines 9-10 ("can move to a number elsewhere without losing anything"), 37, 72-73 ("both answer")
  - Evidence: a live voice (Gemini Live and the like) or LiveKit is refused on every line but Plivo: "answers Plivo lines only in this version" (`phone/stored.ts:186-203`, `core/main.ts` `wiredPhone`). The voice runtime is a setting of the receptionist, not of the line. On Twilio the company's own speech listens and speaks (`stored.ts:168`), so the voice changes too. The install desk is wired in the Twilio handler only and finds only Twilio routes (`adapters/channel/phone-twilio/handlers.ts:598`, `phone/desk-calls.ts:26`).
  - Why this matters: a receptionist with a live voice on Plivo cannot take a call on its new Twilio number; changing the runtime to make Twilio work takes the live voice from the Plivo number while "both answer".
  - Question for planner: what does a receptionist lose on each company's line, and can one receptionist have two runtimes at the same time?

- **H2** — Draft assumes that the account behind a line holds only keys.
  - Draft location: lines 31-33 ("A line points at an account instead of at a receptionist ... lines keep their routes")
  - Evidence: today the account is a receptionist and lends the line more than keys: its listener and voice when the one that answers has none (`stored.ts:139-152`: "without this the new one hears nothing and every call ends at once"), its voice runtime (`stored.ts:220`), the special route of its own first number (`core/main.ts:1289-1293`), the check for a copied install (`core/main.ts:1287-1288`), the speech key of the call to the operator (`core/operator-call.ts:96`) and the grouping of numbers behind one address (`phone/lines.ts:312-322`).
  - Why this matters: a line handed to another receptionist, which works today, would be answered and stay silent after the migration.
  - Question for planner: where does each of these come from once the account is no receptionist, and which test calls a handed-over line before and after?

- **H3** — Draft assumes that the keys to move are those of the numbers adapter, one set per account.
  - Draft location: lines 24, 31-36
  - Evidence: the phone channel has required keys of its own: Plivo `AUTH_TOKEN` for signatures (`phone-plivo/descriptor.ts:59`), SignalWire `SIGNING_KEY`, Telnyx `PUBLIC_KEY`, Bandwidth `CLIENT_SECRET`, and a Deepgram key on several, which belongs to no phone company. A secret's scope can only be a receptionist slug or `_install` (`packages/conversation/src/capabilities/secret-keys.ts:55-58`), so "this account's" keys have no place in the engine's key grammar. Two receptionists with keys of the same Plivo account become two accounts by the stated migration rule.
  - Why this matters: moving one half leaves lines that can be bound but refuse every signed call.
  - Question for planner: which keys belong to the account, which to the line's speech, what is their scope, and how are two copies of one account recognised?

- **H4** — Draft assumes that a test call can start from any own number.
  - Draft location: lines 48-61
  - Evidence: `NumbersAdapter` has no way to place a call (`contracts/numbers.ts:104-142`); `dial` exists on the Plivo adapter alone (`adapters/numbers/plivo/adapter.ts:204`). The test's caller must also speak a question, hear the answer and press a key, for which nothing is named. The put-through step rings "the other own number", but Cardea refuses a number of its own as a phone to ring (D152).
  - Why this matters: with Plivo as the only possible caller every company is measured through Plivo, and an install without Plivo has no test.
  - Question for planner: which part places and plays the caller for each company, and does the test exist when no own number is at Plivo?

- **H5** — The inventory in "What the adapters already have" is taken as fact, and parts of it are not.
  - Draft location: lines 14-26, 43-46
  - Evidence: (a) "Tried on a real call: yes" for Plivo covers the whole row, while the ledger has `plivo-callbacks`, `plivo-put-through` and `plivo-recording` all `not_run` (`docs/live-checks.yaml:284-335`), and that ledger is the rule for what counts as proven. (b) "Rings phones itself: yes" holds only without a live or LiveKit voice (`phone-plivo/adapter.ts:296-297`). (c) "Own SIP trunk: connect only" overstates it: `bind` throws and `list` is empty (`adapters/numbers/sip-trunk/descriptor.ts`); the number is typed into the channel. (d) Lines of another company are not "skipped": only the daily name check skips them (`start-hook.ts:160`); binding fails and the number is shown with a problem (`start-hook.ts:198-232`). (e) The table omits the fallback address and live voices, both Plivo only.
  - Why this matters: this table becomes the `abilities` list people read before paying. The planned test compares it with adapter methods, but recording, ringing, listed name and network check on the call live in channel code and not in a method, and "costs extra" or "needs a bigger plan" cannot be seen in code at all.
  - Question for planner: what is the source of truth for each column, and what does the test compare for the ones that are no method?

- **H6** — Draft assumes that bringing the same number to another company needs only a shown state.
  - Draft location: lines 74-76
  - Evidence: `phone_lines.number` is the primary key (`0031_phone_lines.sql`) and `addLine` takes a number again only when nobody answers it (`phone/lines.ts:118-129`). The existing `porting` state belongs to an operator's old outside line (`phone/existing-numbers.ts:9`), not to a line Cardea already answers.
  - Why this matters: on the day of the port the row still names the old company, account and provider id. The only way on is to let the number go first, which stops it being answered.
  - Question for planner: how does an answered line change company without a time in which nobody answers, or is this case out of scope and said so?

## Unresolved tensions

- **U1** — Accounts are "a row in the install", and also "per company inside it", and nobody's rights cover them.
  - Draft location: line 31 against line 93; line 38
  - Tension: rights are checked by receptionist name. A number is shown, moved or let go only when the person reaches both the answering receptionist and the account's (`operations/ops/phone-lines.ts:53`, `phone/lines.ts:204`). An account that is no receptionist has no name to check. "Every receptionist with a line in the account keeps what it could see" speaks of receptionists, but it is people, tokens and browser sessions that see. "Company" here is a brand, typed text (s34 grill record, open point 2), while D58 makes the install the wall.
  - Question for planner: who may see, use, buy on and remove an account, how is that computed, and what is the "company" it belongs to?

- **U2** — "The old place still readable" is the safety net, while the data can only go forward.
  - Draft location: lines 35, 85-87
  - Tension: an older program refuses the migrated data (`store/migrate.ts:68`), so readable old keys do not help it; going back means the copy, with every call since lost. While both places are read, a key changed in one still stands in the other, and a wrong new key falls back silently to an old one. Secrets are not in the database, so the row and the keys cannot move in one step. "Until the move has been checked" names no checker and no moment.
  - Question for planner: what check ends the double reading, which place wins meanwhile, and what does the operator do if calls fail the day after?

- **U3** — The test must compare companies, but its steps mix pass marks with measurements, and it shares the lines with real callers.
  - Draft location: lines 8-10, 52-61, 68
  - Tension: "how long until the first word", "what was said of our own number" and "whether one came" are under "Passed when" and cannot fail. Each call runs over two companies, the caller's and the line's, and over a voice runtime that differs by company (H1), so time and cost are not the tested company's alone. "Stops when a real call comes in" does not protect that caller: a line takes three calls by default and answers busy when full (`phone-plivo/adapter.ts:65`, `full`), before anything is stopped, and an account limit at the company may refuse the call unseen.
  - Question for planner: what is a failure for each step, which part of a result belongs to the tested company, and how is a real caller let in during a test?

## Convention violations

- **C1** — Test calls break the closed list of calls Cardea may place, and the draft does not say so.
  - Draft location: lines 50, 61, 65
  - Convention: D141 ("Cardea may ring one number by itself: the operator's own"), D152 (own numbers refused), D161 (rung only to a stored target, with hourly and daily limits); `apps/receptionist/test/boundary/operator-dial.test.ts` holds the callers of `dial` to three places
  - Question for planner: which decision allows a fourth kind of outgoing call, what stops it from taking a number that is not ours, and does starting one need an approval (D41)?

- **C2** — Test calls would be kept as real callers.
  - Draft location: lines 48-68 (nothing said about where the call is recorded)
  - Convention: "Tests are never in a figure" (`calls/insights.ts:1-3`)
  - Evidence: a call counts as a test only on `channel.console` and `channel.local`; every `channel.phone-*` call is a real one (`calls/conversations.ts:115-117`). So a test on a real line enters the list, the figures, the people, the caller's memory, the scores and the missed calls, and trains the picture of a "caller" that is the operator's own number.
  - Question for planner: how is a phone call known to be a test from its first moment, and which stores must it never reach?

- **C3** — No operation and no decision number is named for any of this.
  - Draft location: lines 36 (add, remove an account), 43-46 (abilities), 65 (start a test), 72 (move)
  - Convention: D27 (CLI, API and MCP parity, with a failing test), D41 and D110 (entering keys and changing adapters need a person's approval), D45 (Connect belongs to the wizard); decisions are recorded in `docs/deep-dive/02-decisions-and-open-questions.md`
  - Evidence: moving keys from the receptionist to an account also changes the present promise "kept as secrets of this receptionist only" (`adapters/numbers/twilio/descriptor.ts`, account step; every carrier key is `receptionistOnly`).
  - Question for planner: what are the operations with scope and approval class, and which decision replaces the receptionist-only promise?

## Posture mismatches

Clean.

## Notes

- Checked and correct: numbers at different companies can work in one install when each account is a different receptionist, by the code (each line resolves its own account and channel, `core/main.ts:1280-1296`); no real call has shown it. Keys are stored per receptionist and adapter. Dated prices exist for Plivo, Twilio and SignalWire only (`adapters/prices.ts`). Twilio has the name switch and reads the name and the check.
- The draft says a receptionist has one chosen numbers adapter. It also has one chosen phone channel, and a new line takes both from there (`phone/setup.ts:241-255`).
- Removing a receptionist that holds an account is already refused while others answer its numbers (`lifecycle/remove.ts`), and its row takes the lines with it (`on delete cascade`).

## Out of scope (this pass)

No solutions, no scoring, no gate. Each finding ends with a question for the planner.
