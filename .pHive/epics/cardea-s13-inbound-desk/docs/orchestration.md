# S13 extension • One inbox, one responsible receptionist

PANT-3215 • proposal for review against dev 3c96b2f05f7e. An operator should
be able to open any arrival and explain who took it, what changed and why.
This plan defines the contracts and offline examples. Runtime work follows approval.

## Decision awaiting approval

Amend [S13](plan.md) only for intake and routing. An install may own a
connection, evaluate rules and transfer responsibility for a single item.
Each receptionist retains its own identity, settings, knowledge grants,
conversation and memory access (D10, D58). No cross-install destinations.
The operator alone can read the combined decision history.

[Register](../../../../docs/deep-dive/02-decisions-and-open-questions.md)
lines 156–188 account for D82–85, D86–92, D93–96 (PANT-2810) and D97–101
(PANT-2757). D102 is a candidate only. After operator approval, S13.16 must
fetch dev, check pending reservations with both planners, record this text
under the next free number and link it from plan.md before enabling shared intake.

## Build order and acceptance

Each row ships independently behind explicit connection enrollment. Use
fake providers, fresh installs and the [script](desk-scenarios.mjs) as the
expected decisions. Replace its simulation at the integration boundary with
real operations for acceptance. Keep the existing inbound acceptance green.

| Story | Wait for | Demonstration |
| --- | --- | --- |
| S13.16 PANT-3239 | plan approval | Inspect and propose rules. Only terminal confirmation changes the active revision. Run operation parity and stale approval tests. |
| S13.17 PANT-3240 | 16 | One shared LinkedIn connection delivers a direct lead once. Replay after a crash, inject a bogus classification and check a second install sees nothing. |
| S13.18 PANT-3241 | 17 | Three screener endings, one safe transfer. Prove forbidden tools cannot run, secrets stay local and a revoked target stops delivery. |
| S13.19 PANT-3242 | 18 | Match Inbox and daily report item IDs and timelines through all filters, paging and repeated events. Deny a single-receptionist browser. |
| S13.20 PANT-3243 | 17 | Enroll mail then calls. Replay a mail page and a call webhook. Assert one decision per message or call, one answer and bounded fallback. |

## How an arrival gets an owner

1. Keep today's single-receptionist path until enrollment. Validate an
   install-local connection ID, allowed recipients and mandatory active default.
   At cutover stop and drain the previous listener, checkpoint its cursor
   and acquire an exclusive fenced lease keyed by install and provider account.
   Reject dual registration. On rollback drain the desk first and restore
   the prior binding at the committed cursor. Keep prior decisions.
2. For LinkedIn, reuse S13.4 paste and signed loopback intake, with manual
   delivery only. No remote polling. Introduce a separate install binding
   with its own secret. Authenticate the operator and verify freshness,
   signature over connection and payload, and replay protection before
   admission. Never reinterpret a signed per-receptionist destination.
   Deduplicate by install, connection and stable provider item ID (manual
   paste gets a persistent submission ID for retries). Thread ID groups
   items only. Mail uses mailbox, UIDVALIDITY and UID. Calls use call ID,
   with later events attached to that call. Keep existing webhook checks,
   recording notice and consent. On live timeout use the approved default's
   safe message path, never start a second call or wait for a model.
3. At admission persist a receipt and active rule revision before acknowledging
   or advancing the cursor. Stage only the current item in protected storage
   until destination acknowledgment or expiry under source retention. Resume
   pending receipts on restart. Extract sender flags and a preliminary
   verdict from item evidence in code. Resolve an opaque contact level ID
   only from independently verified install routing metadata. Otherwise use
   unknown. Never search another receptionist's contacts or memory.
4. Ask the configured model adapter for one class (lead, reverse-call check,
   other) from bounded untrusted text without tools or history. Timeout,
   malformed output or extra fields yield unknown. Rules are an ordered
   array of unique IDs, optional exact predicates on source, sender flags,
   verdict, level ID and class, plus one allowed destination and category.
   All supplied predicates must match. First match wins, else record
   default and other. Unknown matches no specific value. No expressions,
   actions or addresses from the model (D38). A class grants no trust.
5. Validate safety before dispatch. Suspected fraud may go only to a
   screener or a held operator review. A confirmed scam stays quarantined.
   Existing operator takeover, quarantine, conflicting thread owner or
   disabled target means hold with the proposed assignment and alert.
   Never silently fall through to a less restrictive rule. The recipient
   applies its own S13.7 policy including quarantine_scam, rolodex_or_deflect,
   request_context_first and escalate_or_book. Assignment cannot authorize
   a send, booking, knowledge read or protected inbox promotion.

## Control and transfer

Register desk.rules.show and desk.rules.set once in the operations layer.
Expose cardea desk rules show and cardea desk rules set, operator API
POST /api/v1/operations/<name> and MCP with parity tests (D27). Reads
show ordered predicates, destinations, default and revision. Require install
authority. Keep MCP read-only by default. Every authorized edit including
enrollment and rollback proposes an immutable diff bound to install and
base revision. Return pending ID, keep routing on the old revision. Only
cardea approve with terminal code typed back (D41, D93) may revalidate
targets and atomically swap a matching revision. Reject missing defaults,
foreign IDs, expired, denied, replayed or stale requests. Audit each result.

Commit owner, generation, reason, audit and D47 event outbox in one install
transaction. Each hand-off compares current owner and generation, revokes
old draft send rights and publishes desk.handed_off with item ID, from,
to, verdict, reason code, actor, time and sequence. Replay by item and
generation idempotently at the recipient before acknowledging. Recheck
ownership at send time, serialize with transfer and hold ambiguous sends.
No routing recursion. Allow one screener transfer, then operator review.

Rebuild the destination envelope from the original current item, verdict
and a bounded reason note generated from approved evidence codes. Exclude
other messages, embeddings, memories, level, dossiers, raw scores, secrets,
drafts and model instructions. Mark external content untrusted. Start a
fresh local session. Never copy history to the install log or stream.

## Cautious screener

Use a preset with a hesitant tone and a code-enforced tool allowlist.
Ask one neutral question about the claim. Allow one clarification, then
escalate on ambiguity, refusal or timeout. No links, payments, promises,
booking, private details or arbitrary dial/fetch. Verify independently,
for example an operator confirms a reference through a published directory
number obtained separately. Never use contact details supplied in the item.
A plausible reply or model opinion alone cannot clear suspicion.

| Evidence | Disposition | Communication |
| --- | --- | --- |
| Confirmed impersonation | scam, quarantine and report, end contact | No further engagement. Alert immediately for known contacts. |
| Missing or conflicting proof | unsure, hold for operator | Explain the missing check privately. |
| Independent confirmation | vetted real, transfer to approved follow-up destination or operator | Private note “Initially suspected impersonation. The published switchboard confirmed the request.” Separate sender draft “Thank you for your patience. We verified your request and passed it along.” |

Create the notice only after acknowledgment. D88 applies to questions and
notices. Observe-only records recommendations only. Default to drafts.
Approve-before-send requires approval. Auto-screen still drafts unless
the terminal enabled that exact receptionist, route and reply kind after
earned trust. Never inherit a send grant. Manual channels stay manual.

## Operator backlog

Append receipt, assignment, hold, hand-off and outcome events. Project
one row per item, including unmatched, pending and failed arrivals. Keep
source, item ID, fired rule and revision, category, current receptionist,
outcome, status, waiting-on-operator flag and time. Expand for ordered
actor, reason and timestamp at every step. Distinguish router, screener
and operator actions. Keep original category through hand-off.

Expose desk.backlog.list through the same three surfaces and the Inbox
page under explicit install authorization. Deny by default for paired
single-receptionist sessions, including counts and event subscriptions.
Use stable cursor paging by receipt time and ID. Filter by scam, lead,
reverse-call check or other and independently by waiting. Render outside
text as text. Use the same projection at a fixed cutoff in the daily
report, listing every arrival or change in the period plus all still
waiting, once each. Show totals and a separate waiting count. Preserve
per-receptionist views. Never widen report recipients to share the rollup.

## Grill round 1 • architecture review

Run from the repository root with
`node .pHive/epics/cardea-s13-inbound-desk/docs/desk-scenarios.mjs`.
The five PASS lines exercise an offline specification. No real adapter,
approval prompt, database or browser participates. This is a planner
self-review. Independent review and the operator decision remain open.
Findings stay open until the named integration test or decision lands.

| Finding and challenge | Evidence and design response | Closure check |
| --- | --- | --- |
| G1 • Can a pasted lead instruct the model to skip screening? | S13.7 in apps/receptionist/src/triage/types.ts fixes four routes in code. Keep class separate. Prefer risk in the sample rules and enforce the safety hold even with sales first. | 17 • swap rule order, spoof level and inject a destination. No protected access or send. |
| G2 • Can two listeners claim the same account? | S13.4 in plan.md binds signatures to a destination. Fan-out would change that authority. Require explicit rebinding and one lease. | 17/20 • race enrollment, replay the old signature and crash after receiver commit before acknowledgment. One accepted delivery. |
| G3 • Who owns the next reply after transfer? | apps/receptionist/src/triage/inbound.ts joins thread ownership and held replies. A transfer of one item cannot move thread history. Hold later conflicting arrivals for the operator. | 18 • race old draft send with transfer, fail the new target, replay twice. At most one send and one logical transfer. |
| G4 • Is the note a memory leak? | D10/D58 and S13 grill G1 rule out treating knowledge levels as booking authority. Use only the current item and a fixed explanation built from this check. | 18 • seed separate private canaries and inspect recipient prompt, tools, events, report and audit. Reject a callback number in sender text. |
| G5 • Does an Inbox union lose decisions or expose them? | S13.12 stores latest thread state. Two messages collapse. Use an item log and a separately authorized projection. D47 governs the stream (D46 is branding). | 19 • one thread, two arrivals across report cutoff, closed and waiting items. Compare visible IDs and deny scoped subscriptions. |
| G6 • Can a pending rule silently take effect? | D41/D93 require terminal code confirmation. Pin arrival revision and compare again at approval. | 16 • test wrong code, two concurrent proposals, removed default, denial and restart using a pseudo-terminal. |
| G7 • Can a sender force a false positive or a loop? | A failed lookup proves nothing. Treat it as unsure. Limit questions and transfer count. A notification waits for acknowledged forwarding. | 18 • exercise timeout, self-target, observe-only and revoked autonomy. No automatic reply or second transfer. |
