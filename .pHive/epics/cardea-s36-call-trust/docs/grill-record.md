# Grill Record — cardea-s36-call-trust

**Source draft:** `.pHive/epics/cardea-s36-call-trust/docs/design-discussion.md`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 11
**Generated:** 2026-12-29T15:45:00-06:00

Code read at `72a158370` (worktree `who-calls`), paths below `apps/receptionist/src/` unless they start elsewhere. Nothing was run. Findings are in order of weight inside each category.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 5 findings
- Unresolved tensions: 2 findings
- Convention violations: 2 findings
- Posture mismatches: 1 finding

## Vocabulary mismatches

- **V1** — "The network verified the number" (up) and "On the always list and vouched" (up) are listed as two facts, but on a phone call "vouched" is the network's verification.
  - Draft location: lines 50 and 54; the "fewer than two facts" rule at line 64
  - Reference: `screening/through.ts` (`callerRuleOf`: vouched means `carrier_attested` or `verified`); `adapters/channel/phone-twilio/handlers.ts:166-179` (a phone call is `carrier_attested` only when the network check passed). CONTEXT.md, "Contact assurance".
  - Why it matters: one signal raises the result twice and by itself satisfies the two-fact minimum.
  - Question for planner: is that one fact or two, and which facts are independent enough to count towards the minimum?

## Hidden assumptions

- **H1** — Draft assumes that earlier calls with the same contact id were made by the same caller.
  - Draft location: line 56 ("Spoken with before, on more than one day ... up"), line 57 ("Marked unwanted before ... down"), line 17
  - Evidence: `handlers.ts:166-179` derives the contact id from the number alone; assurance is separate. A forged number gets the real owner's id. The always list was guarded against exactly this (`screening/through.ts`, header: "a caller id can be faked"); the history row carries no such condition.
  - Why this matters: somebody who forges the number of a known client is raised by that client's history, which is the case the line exists to expose. The other way round, one forged spam call marked "Spam" lowers the real owner from then on.
  - Question for planner: what may history count for when this call, or the earlier one, was `claimed` and not verified?

- **H2** — Draft claims a property of a points table that it does not contain.
  - Draft location: lines 92-93 ("two of them together do not reach `low` without a third"), table at 48-62, line 64
  - Evidence: the table says "up", "a little", "down"; there are no values and no thresholds for `high`, `medium` or `low`. Read with line 64, a caller whose only counting fact is the never list, or an earlier "Spam", gives `not enough to say`. Three small minuses can hardly meet: a hidden number is never looked up (line 37), so it has no line type, and one number is not both voip and toll-free. The network value `unchecked`, named at line 13, has no row.
  - Why this matters: the fairness promise cannot be checked, and the strongest negative facts may show nothing.
  - Question for planner: what are the values, the thresholds and the full list of reachable combinations, including one strong fact alone and `unchecked`?

- **H3** — Draft assumes that "gave a name" and "refused to say who or why" are stored, fixed facts.
  - Draft location: lines 44 ("Pure code, no model. It reads fixed facts"), 52, 60, 62
  - Evidence: a call's `callerName` exists only "in the message or the booking request it led to" (`calls/records.ts:77`). A caller who was put through, or hung up, has none, however clearly they said it. No stored field for a refusal was found; the only refusal count, `end_requests_refused` (`calls/judge-facts.ts:69`), is about requests to end a call. The name match itself lives in the browser (`apps/operator-ui/src/records/WhoCalled.tsx`, `listingFits`), and what it compares was picked out of speech by a model.
  - Why this matters: read from absence, "refused" punishes every caller who was put through or cut off; read from the transcript, it needs a model.
  - Question for planner: which stored field says "refused", who writes it, and how is it told apart from "not asked", "hung up" and "put through"?

- **H4** — Draft assumes that "erase this caller" can reach a row in the install registry, and that a contact id stands for one number.
  - Draft location: lines 35-36 ("Kept 30 days by contact id, not by number, in the install registry ... 'Erase this caller' erases it")
  - Evidence: no registry migration has a contact column today. `data-handling/erase.ts:93-150` erases in the receptionist's own file, the memory adapter and the install memory store; it has no step for the registry, and neither does the sweep in `data-handling/retention.ts`. Separately, linked identities are resolved to one contact (`knowledge/contact-links.ts:61`, used at `handlers.ts:593` and `phone-plivo/adapter.ts:215`), so a person's mobile and office line share an id and one cached line type is shown for both. The id is the same across all companies of an install.
  - Why this matters: an erased caller leaves a carrier name and line type behind, and a linked caller is judged on another phone's line.
  - Question for planner: which store holds this row, which existing erase and sweep path removes it, and which id is used before linking?

- **H5** — Draft does not say when the result is made, though its facts arrive at different times.
  - Draft location: lines 34 ("asked after the call has begun"), 44-46, 57, 79
  - Evidence: the late network check is written 5, 35 and up to 155 seconds after the call (`phone/number-check-late.ts`, `PAUSES_MS`). The line type can fail or come late. Marks on earlier calls can change at any time ("changeable").
  - Why this matters: a result frozen at hang-up misses the check; a result made on reading changes afterwards, and the comparison in section 4 then measures something the operator never saw.
  - Question for planner: is the result a snapshot or made on reading, and which of the two is compared with the marks?

## Unresolved tensions

- **U1** — The comparison is meant to show whether the line is worth anything, but the operator's marks feed the line.
  - Draft location: lines 8-9, 57, 80-82
  - Tension: "marked unwanted before" lowers the result, which is then scored against marks by the same operator on the same callers; the always and never lists are the operator's opinion too. The mark is given on the page that shows the result. Marks are voluntary, so the marked calls are not a sample. Ten calls spread over four results is the point at which it starts to draw.
  - Question for planner: which calls and which facts are left out so that agreement means something, and what outcome would make you remove the feature?

- **U2** — Later versions are to be compared "on the same calls", while the facts of those calls expire.
  - Draft location: line 46 against lines 35-36
  - Tension: the transcript sweep clears `caller_number` and `listed_name` (`data-handling/retention.ts:211-215`), and the line type goes after 30 days. If the facts are gone, a new version cannot be run on old calls. If the reasons are kept with the points, they keep in words (a listed name that differs, another call-back number) what D157 (2) says goes with the transcript.
  - Question for planner: what exactly is stored with the points, how long, and does a new version run on expired calls or only on new ones?

## Convention violations

- **C1** — The caller's number is sent to a lookup service, while D157 says it is kept on the operator's machine "and nowhere else".
  - Draft location: lines 28-39
  - Convention: `docs/deep-dive/02-decisions-and-open-questions.md:237` (D157 (1)); s34 grill record P1 ("the number never leaves the operator's machine")
  - Evidence: on a Plivo line Plivo already has the number, but this is a new request about a person. On a line of any other company the draft does not say whether Plivo is asked, which would give the number to a company that had no part in the call. The draft names no decision number and does not mention D157. The privacy effect is absent from its Risks; only the price is told beside the switch (line 32).
  - Question for planner: may a number go to a company other than the one that carried the call, and which decision amends D157 to say so?

- **C2** — Only one of the new controls is named as an operation.
  - Draft location: line 32 (`numbers.line_type`) against lines 39 (daily limit), 79 (the mark), 80 (insights)
  - Convention: D27 (every setting and operation on CLI, API and MCP), D41 (approval class)
  - Evidence: the nearest neighbours differ: `numbers.name_lookup` is approval-required (`operations/ops/phone-lines.ts:266-275`), `calls.review` needs only `write` (`operations/ops/calls-review.ts:112-121`). A mark given with `write` by an AI client would change how later calls of that person are rated. Insights figures are by rule a filter of `conversations.list` and nothing else (`calls/insights.ts:1-3`), and no filter for the result or the mark is planned. It is also not said whether the limit of 100 is per line, account or install.
  - Question for planner: what are the operations, scopes and approval classes for the mark, the limit and the figures, and may an AI client set a mark?

## Posture mismatches

- **P1** — "Is not in anything the model reads" is guarded by an import test, but the result travels as data.
  - Draft location: lines 66-68 against 99 (shown in the list when `low`) and 32 (MCP)
  - Posture reference: D38 (nothing internal leaks), D41 (AI clients read through API and MCP), project CLAUDE.md ("must never see or leak ... internal vetting scores/red flags")
  - Evidence: once it is a field of a call or of the list, every API and MCP reader gets it, and an AI client there is a model. A stored column can be read by a briefing, note or memory path without importing the file, so the planned test stays green.
  - Question for planner: which readers may receive the field, under which scope, and what test follows the value and not the import?

## Notes

- Checked and correct: `calls.review` marks the receptionist's work; `value_ratings` covers bookings and mail threads only (`0063_value_ratings.sql`); the Lookup address, `type=carrier` and USD 0.004 match Plivo's page, as does the 403 body. The page gives `type` as `toll-free` and `ported` as `yes`, `no` or `unknown`, the last for US and Canada only.
- A hidden number gets a new contact id on every call (`handlers.ts:177`), so history and marks can never apply to it.
- The Lookup page was read; no request was made.

## Out of scope (this pass)

No solutions, no scoring, no gate. Each finding ends with a question for the planner.
