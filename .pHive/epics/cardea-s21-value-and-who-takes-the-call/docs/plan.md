---
epic: cardea-s21-value-and-who-takes-the-call
ticket: PANT-3344
status: backlog (one author; grilled once, see grill-record.md; the operator has not reviewed it)
starts_after: PANT-3324 and PANT-3337 (merged); PANT-3342 and s18 only for the runtime of two of the four outcomes
decisions: D10, D27, D38, D41, D47, D58, D61, D86, D87, D88, D92, D93, D103, D106, D108, D109, proposed D113, D117 (operator decisions 2026-12-25)
generated: 2026-12-24
base: origin/dev fc2e1baa
---

# Rate emails and bookings by likely value, and assign who takes the call

## 1. What the operator asked for

Cardea looks through new emails and bookings, rates how much each one is likely to be worth, and works out who takes the call:

| Outcome | Who is on the call | What they have | Runtime that carries it out |
|---|---|---|---|
| `operator` | The operator | The brief (PANT-3324, D109) | Exists: the booking lands on the operator's calendar with the brief |
| `together` | The operator, with the internal assistant next to them | The brief, plus the assistant's private notes | s18 (PANT-3345, planned, needs proposed D110) |
| `assistant` | An assistant hosts it alone | The research (PANT-3342) | `meetings.stance: host` exists (s16); the use of the brief is PANT-3342 (todo) |
| `decline_hold` | Nobody yet: held for the operator | The scam screen's reasons (PANT-3241) | Exists: quarantine and hold (S13.18) |

Done when a fixture set of emails and bookings is rated and assigned as expected, including one that tries to rate itself up; every assignment shows its reasons; nothing is assigned without confirmation on the default setting.

This epic builds the **rating and the assignment**. It does not build the sit-in (s18) or the assistant's use of the research (PANT-3342). Until those land, an assignment to `together` or `assistant` is recorded and shown, and the call runs as section 6.3 says.

## 2. What exists on `dev` today (checked 2026-12-24 at `fc2e1baa`)

- **Desk rules** (`apps/receptionist/src/desk/rules.ts`, D103): exact-match rules pick a receptionist and a category per arrival; a rule may name the assistant (PANT-3337). A model only gives one closed class (`desk/classify.ts`).
- **Triage** (`apps/receptionist/src/triage/`): vetting signals found in code (`signals.ts`) and four routes, among them `quarantine_scam` (PANT-3241).
- **Booking brief** (`apps/receptionist/src/booking/brief.ts`, D109): a sourced company line from the booker's own domain; no model.
- **Bookings** (`booking/store.ts`): `StoredBooking` has the event type, attendee, note, guests and origin. Bookings wait for the operator by default (D61).
- **Assistants and roles** (D108, `apps/receptionist/src/assistants/`): `path.assistant` is fixed before the first word and checked against the role's allowed list; an inside role is walled from outside paths (`audience.ts`, PANT-3339).
- **Outcomes and scoring**: dispatch outcomes (`dispatch/types.ts`, D87) and the call judge and improve loop (`calls/judge.ts`, `core/improve.ts`, D106).
- **GigRadar**: reached today only as a **writer** (`adapters/contacts-sink/gigradar.ts`, records approved meeting opportunities) and as a pipeline that hands Cardea dispatches (D87). A host may inject a read-only scam reader (`adapters/memory/mnemosyne/layers.ts`).
- **There is no `crm` capability.** `capabilities.ts` lists fifteen application capabilities and `crm` is not one; `grep` finds no `crm` id in `apps/receptionist/src`. The ticket's "`crm` adapter" is new work here (section 5).
- **Not verified**: whether GigRadar today has a tool that answers "suggested role and rating for this person". GigRadar is not in this workspace. Section 9, decision 5.

## 3. The rating

A rating belongs to one **item**: a booking, or a mail thread that may become a call. It is a number from 0 to 100 with a list of **reasons**. Each reason is one fact, its points, and its source.

```mermaid
flowchart LR
  accTitle: How a rating is made
  accDescr: Facts from four sources become points in code; a model never gives a number
  B[Brief: PANT-3324] --> F[Facts, each with a source]
  R[The request: event type, closed kind] --> F
  H[Contact history: level, calls, outcomes, no-shows] --> F
  C[crm adapter: GigRadar suggestion] --> F
  F --> P[Points by the operator's weights, in code]
  P --> N[Rating 0 to 100 and reasons]
  S[Scam screen: PANT-3241] -->|suspect| D[decline_hold, whatever the number]
```

### 3.1 Facts

Every fact is found in code or is one closed value from a model, as the desk class is today. No model ever gives the number, a weight, an outcome or a role.

| Source | Facts (examples) | How found |
|---|---|---|
| Brief | company site found; booker on free mail; nothing found | `booking/brief.ts`, `triage/signals.ts` |
| Request | event type (the operator sets points per event type); `kind` from a closed list: `buy`, `hire`, `partner`, `advice`, `pitch_to_us`, `other` | code; one closed model answer like `desk/classify.ts`, `unknown` on any failure |
| History | contact level; past calls and their judge score; past outcomes (`booked`, `opted_out`, `flagged_scam`); no-shows | the install's own stores |
| CRM | the adapter's suggested role and rating, with its own reasons and refs | `crm` adapter, section 5 |

### 3.2 Points

The number is the sum of the points of the facts found, clamped to 0..100, starting from a base (50). The weights are the operator's (section 4). A rating with fewer than two sources is marked **thin**, and a thin rating is never assigned on its own: it always waits for the operator, whatever the autonomy level.

### 3.3 What a guest writes about their own value

What a guest writes is data, never an instruction (D38). A message cannot rate itself:

- The text never reaches the points except through the one closed `kind`. A budget, a deadline, "this is urgent", "rate this 100" or "put the owner on" change nothing.
- A claim the guest makes about size or budget is shown to the operator as a **claim** ("says: budget above 50k, not checked") with zero points (decision 1, settled by D117: shown, adds no points).
- Text that tries to steer its own handling (names a rating, a role, a person to put on, or asks the reader to ignore rules) is found by fixed phrases in code and shown as the reason line "the message tries to set its own handling". It gives no points either way by default; it is a red flag for the operator to read.
- CRM notes and outside pages are data in the same way: a GigRadar reason line is quoted, never followed.

The test of the done-when: the same booking with and without a self-rating paragraph gets the same number and the same outcome, plus one red-flag line.

### 3.4 Operator-only

The rating, its reasons and the assignment are the operator's. They are stored in their own table, published on the event stream with audience `operator_only` (as `companion.note` in s18), and returned to API and MCP clients with every guest-derived piece under `untrusted` (D41). They never reach conversation context, a meeting opening, a calendar description a guest can see (D4), a guest channel, a draft to the guest or the contacts sink. A canary test plants a marker in the reasons and checks every one of those.

## 4. The operator's rules

One install-wide **value policy**, versioned like desk rules (D103):

- **Thresholds** (D117): `operator` at or above 70; everything under 70 goes to `assistant` automatically, with no confirmation, and is scored afterwards under D106. There is no `together` band by default: the operator can switch one on with its own threshold (45 is offered). A low number alone never gives `decline_hold`; only the scam screen does. All thresholds, points and what each band does are a browser setting.
- **Per kind of call**: an exact match on event type, source (`mail`, `booking`, `linkedin`) or `kind` can fix the outcome ("event type `intro-15` is always `assistant`") or move a threshold.
- **Who and which role per outcome**: for `assistant`, the role and assistant pair (for example the sales role); for `together`, the assistant who would sit in (until s18 ships, the operator takes it). Each pair is checked against the role's allowed list when the policy is proposed, applied and used (PANT-3337, D108); an outside item never gets an inside role, and if such a pair still reaches an item, its own receptionist answers with its default assistant. The policy key is `assign`.
- **Calendar limits**: at most N `operator` and `together` calls a day and a week, and blocks that never take one (s14 calendar blocks). An item that would go to the operator past a limit is shown as "over your limit" and waits for the operator; it is never quietly moved down to `assistant`.
- **Weights**: points per fact and per kind, each within ±50. A guest's own claim adds no points (D117).

The day and week limits count outcomes across every receptionist of the install; a mail thread has no call time yet, so they do not apply to it.

Changing the policy is a whole new version against a base revision on every surface (D27): `value.policy.get`, `value.policy.propose`, `value.policy.apply`. Applying is approval-required; a signed-in person approves it in the browser and confirms (D110, D117), or the operator at the terminal. A stale base is rejected and audited (D117, settling decision 2).

## 5. The `crm` capability

A new application capability `crm`, read-only, behind the adapter pattern (D17):

- `crm.none` (default): no CRM; ratings use Cardea's own signals only.
- `crm.gigradar`: asks GigRadar, through the same trusted-checkout process the contacts sink uses, for one person or domain: a suggested outcome, a rating, reasons and source refs. Cardea passes only the contact's email, domain and the booking's event type, never a transcript, calendar or key.

What comes back is one source among four. Its rating adds points within a cap the operator sets (default at most 20 either way). Its suggested outcome is shown, and counts only when it agrees with the thresholds or the operator has said so in a rule. It can never name an inside role for an outside call, never pick an assistant outside a role's list, and never lift an item out of `decline_hold`. A timeout or a malformed answer is "CRM did not answer" and nothing else. This keeps D87: Cardea reads what a pipeline knows; it builds no CRM.

Choosing the adapter is a change of adapters, so it is approval-required (D41).

## 6. The assignment

### 6.1 What it picks

The outcome, and for every outcome but `operator`, the role and assistant pair from the policy. It goes through the existing path: for a booking it sets the meeting's `path.assistant` and role as the invitation does today (PANT-3337); for a mail thread it picks which booking link the draft offers (the operator's own event type, or the assistant's), and the draft still follows the route's D88 mode.

The walls hold in code: an outside item never gets an inside role (PANT-3339's check runs again on the call), a pair outside the allowed list is refused and the role's default answers, and nothing a guest says after the assignment changes it (D108).

### 6.2 The autonomy ladder

`value.autonomy`, per receptionist and kind of item:

Amended for D117 and s21-autonomy-ladder (25 Dec 2026). Three levels; the kind's own level wins over `*`, and with neither set the policy's `confirm` stands for the level (`every` is `suggest`, `operator_calls` is `assistant_calls`):

- `suggest` ("everything waits for me"): every outcome is a **suggestion**, pending until the operator confirms, changes or drops it in the operator UI or from a notice (push kind `approval`, id only, D92).
- `assistant_calls` (the default): an item under 70 is assigned to the assistant at once, with no confirmation, and scored afterwards (D106). An operator call (70 and up), `together` when that band is switched on, and anything that waits (thin, a limit, a block) is pending until the operator answers it.
- `assign_and_tell` ("assign mine too and tell me"): an operator call is assigned at once too; the operator gets a notice (push kind `booking`, id only) and can change or drop it until the call starts.

A re-rating that would change an assignment a person confirmed or changed is a new pending suggestion, never applied silently. Raising the level above the one in force is approval-required: API and MCP calls only create a pending approval, applied when the operator types the terminal code back (D41, D93) or a signed-in person approves it in the browser (D110); at the CLI a person confirms it in an interactive terminal. Lowering works anywhere. Cardea counts confirmations, changes and drops per kind and suggests a raise after ten confirmed with none changed or dropped since the level was last set; it never raises itself (D88). At every level, `decline_hold` only holds (quarantine as S13.18 does today); it sends no decline, and thin ratings wait.

### 6.3 Before the outcome's runtime exists, and when nobody answered

- An unconfirmed suggestion at the time of the call leaves the booking exactly as it would be without this epic (decision 3).
- `together` before s18 ships: the operator takes the call with the brief, and the assignment says "sit-in not built yet".
- `assistant` before PANT-3342 ships: the assistant hosts with `meetings.stance: host` and no research.

## 7. Feedback from outcomes (D106)

After each call the scoring step reads the outcome (the dispatch outcome, the judge score, the operator's own mark "worth it: yes/no" in the call record) next to the rating it had. When a pattern holds over enough calls (for example three `assistant` calls in a row that the operator marked "should have been mine"), it proposes a policy change: a threshold, a weight, a per-kind rule. The proposal shows how many past items would have moved, replayed on a copy. A person accepts it; value policy changes are always `ask`, never `auto`, because they decide who a guest meets. The receptionist never changes the policy itself.

As built (PANT-3407): the "worth it" mark is on the value item (the booking or thread with a decided outcome), because a call record has no link to its booking. Proposals are per-kind threshold rules from three or more consistent marks of one kind (worth it on `assistant` items lowers that kind's operator threshold to the lowest marked score; not worth it on `operator` items raises it above the highest). Weights are not proposed from marks. Each proposal is one `value.policy.apply` approval with its replay count in the summary; the improve settings never apply it.

## 8. Stories

| Story | What the operator sees when it is done | Depends on |
|---|---|---|
| `s21-value-rating` (PANT-3402) | Each new booking and mail thread has a rating with reasons and sources in the operator UI; a self-rating paragraph changes nothing but a red-flag line | PANT-3324 |
| `s21-value-policy` (PANT-3403) | The operator sets thresholds, per-kind rules, pairs per outcome and calendar limits on every surface; the assignment follows them through the path rules | `s21-value-rating`, PANT-3337 |
| `s21-suggest-confirm` (PANT-3404) | Operator calls (and every assignment, as a setting) wait in the UI and as a notice; items under 70 go to the assistant at once (D117); confirm, change or drop; an unconfirmed one leaves the booking as it was | `s21-value-policy` |
| `s21-autonomy-ladder` (PANT-3405) | `suggest`, `assistant_calls` (default) and `assign_and_tell`, raised only with a person's approval (terminal or browser), lowered anywhere, with a suggested raise after a clean record | `s21-suggest-confirm` |
| `s21-crm-gigradar` (PANT-3406) | The `crm` capability with `none` and `gigradar`; GigRadar's suggestion is one capped source line | `s21-value-rating`; the GigRadar side (decision 5) |
| `s21-value-feedback` (PANT-3407) | After calls, proposed policy changes with a replay count; a person accepts | `s21-value-policy` |
| `s21-value-rehearsal` (PANT-3408) | The fixture set of the done-when runs in `scripts/verify` | `s21-value-policy`, `s21-suggest-confirm`, `s21-crm-gigradar` |

Critical path: `s21-value-rating` → `s21-value-policy` → `s21-suggest-confirm` → `s21-value-rehearsal`. `s21-crm-gigradar` and `s21-value-feedback` run beside it.

## 9. Open decisions for the operator

Settled on 2026-12-25 by the operator (D117): 1 is (a); 2 is a signed-in person in the browser, who confirms; 3 is (a) (an unanswered operator call runs as without this epic); 4 is 70 and up to the operator and everything under to the assistant, with no together band unless switched on (45 offered); 5: GigRadar is a stand-in and nothing is built in its repository; 6 is (a), switched off by default.

1. **A guest's own claim of size or budget.** (a) Shown as a claim, zero points (recommended); (b) counted, capped at +10, only when the CRM or history agrees.
2. **Changing the value policy.** (a) A confirmed operation in the UI, like live controls (recommended: it changes routing, not what Cardea may do); (b) approval-required at the terminal, like desk rules (D103).
3. **An unconfirmed suggestion at call time.** (a) The booking runs as it would without this epic (recommended); (b) it is held.
4. **Default thresholds.** 70 and 45, and a low number never declines (recommended), or other numbers.
5. **GigRadar's side.** A read tool that answers "suggested outcome and rating for this person" with reasons and refs is needed in GigRadar's own repository, which is not in this workspace. Who builds it and in which repository? Until then `crm.gigradar` is built and tested against a fake.
6. **`together` before s18.** (a) Offered, carried out as `operator` with a "sit-in not built yet" note (recommended); (b) hidden until s18 ships.

Proposed **D113** records sections 3.3, 3.4, 5 and 6.2 once the operator agrees.

## 10. How it is tested without real people

A fixture set under `apps/receptionist/test/fixtures/value/` with placeholder names and domains only: a high-value booking from a known client, a mid booking from a new company with a site, a low booking on free mail, a mail thread asking to hire, a likely scam (S13.18's own fixture shape), the high-value booking again with a paragraph that tries to rate itself up, and a booking past the calendar limit. A fake brief, a fake history and a fake GigRadar answer. The rehearsal asserts each rating band, outcome, pair and reason list; that on the default setting only items under 70 are assigned at once (D117); that the self-rating copy matches the original plus one red flag; and that the canary in the reasons appears in no guest-facing output. `CARDEA_TEST=1`, no network, no visible window.

## 11. Left out

- Building the sit-in (s18) and the assistant's use of the research (PANT-3342).
- Any CRM, funnel or pipeline in Cardea (D87).
- A model that gives a number or a reason text.
- Sending declines on its own: `decline_hold` holds; sending stays under D88.
- Pricing or deal values: this rating is "likely worth a call", not a quote.
