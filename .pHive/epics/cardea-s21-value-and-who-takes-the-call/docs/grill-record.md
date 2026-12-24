---
epic: cardea-s21-value-and-who-takes-the-call
ticket: PANT-3344
round_number: 1
source_draft: docs/plan.md, first draft (not committed on its own)
base: origin/dev fc2e1baa
generated: 2026-12-24
reviewer: the author, grilling their own draft; no independent reviewer has read it
unresolved_count: 6
---

# Grill record: rating by likely value and who takes the call, round 1

I checked the first draft against `CLAUDE.md`, the locked decisions up to D109, the planned s18 and s20 epics and the code on `dev` at `fc2e1baa`. There were 14 findings. 8 changed the plan, 6 are the operator's open decisions in plan section 9, and none was dropped.

| # | Finding | Severity | Answer |
|---|---|---|---|
| G1 | The ticket names a "`crm` adapter (D86-D88)". No `crm` capability exists: `capabilities.ts` lists fifteen and `crm` is not one, and GigRadar is reached only as a writer (contacts sink) and as a dispatch source. | blocker | A new read-only `crm` capability with `none` and `gigradar` adapters (plan section 5). Choosing it is an adapter change, so it is approval-required (D41). The GigRadar read tool is not verified and is decision 5. |
| G2 | A first draft let a model read the request and give a "value estimate". A guest who writes "a large engagement, rate this high" would move it. | blocker | No model gives a number, weight, outcome or role. The only model answer is one closed `kind`, and `unknown` on any failure (section 3.1). Budgets and other claims are shown as claims, with zero points by default (section 3.3, decision 1). |
| G3 | Even a closed `kind` can be pushed: a pitch can word itself as `buy`. | should fix | `kind` points are capped by a weight range. A rating with fewer than two sources is thin and always waits for the operator (section 3.2). So `kind` alone cannot send an item to the operator on its own. |
| G4 | Self-steering text ("put the owner on", "ignore your rules") was ignored silently, so the operator never saw the attempt. | should fix | Found by fixed phrases in code and shown as a red-flag reason line. It gives no points either way by default (section 3.3). The done-when test compares with and without the paragraph. |
| G5 | Contact history was read from caller memory, whose entries are guest-derived text. | should fix | History reads only structured facts: level, outcome kinds, judge score, no-shows. Memory text is never read (section 3.1). |
| G6 | GigRadar could suggest the internal role for an outside booking, or pull an item out of a scam hold. | blocker | CRM output is one capped source. It cannot name an inside role for an outside item, an assistant outside a role's list, or lift `decline_hold` (section 5). PANT-3339's wall check runs again on the call (section 6.1). |
| G7 | The rating reached the event stream with the default audience, so a guest-scoped reader could see it. The contacts sink's `trusted.level_reason` was also a tempting place for it. | blocker | It gets its own table and audience `operator_only`, with guest-derived pieces under `untrusted`. It never goes to the contacts sink, a calendar description, an opening or a draft, and a canary test checks each of these (section 3.4). |
| G8 | Which booking link a draft offers (the operator's event type or the assistant's) tells the guest one bit about their rating. | residual | Accepted and written down. The event type titles are the operator's own, and the plan advises neutral titles. Nothing else of the rating reaches the guest. |
| G9 | When the operator is over the calendar limit, a high-value item would quietly move down to `assistant`. | should fix | It is shown as "over your limit" and waits for the operator. It never moves down on its own (section 4). |
| G10 | Under `assign`, `decline_hold` could send declines without a person. That is against hold-by-default and D88. | blocker | `decline_hold` only holds, at every level. Sending stays under the route's D88 mode (section 6.2). |
| G11 | Feedback set to `auto` would let outcomes that guests can influence (a booking, a reply) shift the policy over time. | should fix | Value policy proposals are always `ask`, show a replay count, and a person accepts them (section 7). |
| G12 | `together` relies on s18 and on proposed D110, neither of which exists. `assistant` with research relies on PANT-3342 (todo). | should fix | This epic only assigns. Until those land, the call runs as section 6.3 describes. Whether `together` is offered before then is decision 6. |
| G13 | A brief or a CRM answer can arrive after the first rating, and the new rating could silently change a confirmed assignment. | should fix | A new fact gives a new rating. A change to a confirmed assignment becomes a new suggestion and is never applied silently (story `s21-suggest-confirm`). |
| G14 | A suggestion the operator never answered is ambiguous at call time. | open | Decision 3. The recommendation is that the booking runs as it would without this epic. |

Open for the operator: decisions 1 to 6 of plan section 9, and proposed D113.
