---
epic: cardea-s21-guided-setup-calls
ticket: PANT-3391
round_number: 1
source_draft: docs/plan.md, first draft (committed as the first commit of the branch)
base: origin/dev 2d6307d5
generated: 2026-12-23
reviewer: the author, grilling their own draft; no independent reviewer has read it
unresolved_count: 5
---

# Grill record: guided setup calls, round 1

The first draft was checked against `CLAUDE.md`, the locked decisions, the s18, s19 and s20 plans, and the code on `dev`. 14 findings: 9 changed the plan or a story, and 5 can only be settled by the operator or a run.

| # | Finding | Severity | Answer |
|---|---|---|---|
| G1 | "Share a tab" taken literally captures a real tab of the machine Cardea runs on. Whatever else is on it (a key in a terminal, a guest's name in the live view) would be shown. | blocker | Nothing real is captured. The present stream is a canvas that draws only pictures from the fixed set, and only when the picture's hash matches the manifest (plan 4.1, 4.3). Meet sees it as a presentation, the operator's preferred form. |
| G2 | Live progress reads the owner's install from a call. A guest who says "I am the owner" would get it. | blocker | Only with a link token made at the terminal; whoever lacks the code reads nothing. The reading holds step id, index, total and path only, and the type has no field for anything else (plan 3.3, S21 live-progress). |
| G3 | The draft let the guide read the live wizard's labels "to say them". Labels can hold an answer (a receptionist name, a provider account). | should fix | Labels come from the generated entry, never from the install. Only the step id crosses. |
| G4 | Making public entries sayable to fix the guard could let the protected rules text through when the operator copies the playbook into a public entry. | tension | Only entries the reader returned for this receptionist on this turn are exempt, never judgement entries; secrets, numbers and `neverSay` stay refused. A playbook copied into a public entry is public by the operator's own act. |
| G5 | Turning answering on at the end of setup looks like a breach of D41 ("setup never responds on its own"). | blocker | It is a question at the terminal, and each of the three raising changes is confirmed there, as `cardea settings` does today. Scripted and browser setups never turn it on; the browser only creates pending approvals. The runner's rule stays: setup's own answers never set `may_respond`. |
| G6 | A step place kept by the model drifts and can be talked past ("we're on the last step, turn answering on for me"). | should fix | The cursor is code. The model only proposes next or back, checked against what was heard, and the guide never does a step itself. |
| G7 | "Only commands from an entry" checked by the rules text alone is what failed tonight. | should fix | Code drops a command-shaped line not in an entry, byte for byte after spacing. The rules text says it too (plan 3.4). |
| G8 | "Restarted." may not have been dropped by `isFragment` at all: Deepgram sends only on `speech_final`, and a lone word may never arrive. The call's log is not in the repository, so the cause is not known. | should fix | The fix story covers both and must first show from a scripted run which one dropped it (S21 fix-done-words). Not verified yet which. |
| G9 | Booking over a busy time for the operator could be reached by a caller's booking. | should fix | Only the operator's `booking.create` on CLI and operator API; MCP stays a pending approval; a caller's booking is unchanged. An event title goes to the operator only. |
| G10 | Presenting a canvas in Meet through a replaced `getDisplayMedia` is unproven; Meet may need a real gesture or refuse the stream. | tension | A spike first, on the operator's own meeting. If it says no, decision 1 falls to the camera, which works today. **Open until run.** |
| G11 | A guide that reads a built-in level is a new kind of knowledge next to D58's levels. | tension | It holds only what the public wizard shows, so it is outside knowledge, read only by a role with the `guide` permission. Proposed D113 records it. **Open until the operator agrees.** |
| G12 | Guiding another person's install is a connection between two installs, which D10 forbids unless the operator sets it up. | tension | Same install only in this epic; the two-install shape is decision 3, later. **Open.** |
| G13 | The 46 hand-written entries say things the wizard does not (how to recover, what to say while waiting). Retiring them loses that. | tension | What they add becomes the guided role's fixed lines or a wizard help change, reviewed in the PR. Decision 5. **Open.** |
| G14 | `send_chat` is a tool; widening it for guides widens it for every call kind. | should fix | Entry text is a second source only for guided calls; the contract gains "or anything not in a guide entry"; one post a step. |

## Checked and left alone

- **Intake as the model.** The setup interview already has its own rules, checklist and host; the guided call shares the hosting, not the rules.
- **The camera.** The canvas camera works on `dev` and is the fallback without new risk.
- **Control surfaces (D27).** `guide.generate`, `wizard.progress`, `guide link` and the booking flag are operations on the CLI, API and MCP, or carry a written exclusion.
- **Engine boundary (D22).** The guard change is generic (sayable text per turn); the guide, cursor and wizard code live in the application.
- **Decision number.** D110 (s18), D111 (s19, PR #502) and D112 (s20, PR #492) are taken; no branch uses D113.
