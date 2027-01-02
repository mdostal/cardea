# Dispatch and outcomes (S13.10 and S13.15, D86–D88)

A pipeline outside Cardea (a lead product, a CRM, a script) can hand an outbound-role receptionist a **message or call list**. Cardea does the communicating (D86): it prepares one message or places one approved call per person on the receptionist's own connection, under that connection's autonomy mode (D88), and reports what happened as **outcomes**. Cardea keeps no CRM and no campaign logic; the pipeline owns the list, the targeting and the follow-up policy (D87).

Everything here is off until someone submits a list. With no pipeline, nothing in this page exists for the operator, and `dispatch.*` and `outcomes.*` are only on the operator surfaces (CLI, operator API, MCP); none is on the public listener.

## A list

```json
{
  "source": "pipeline-one",
  "list_ref": "week-51",
  "channel": "email",
  "connection": "channel.gmail",
  "reason": "A follow-up on the proposal we sent",
  "subject": "The proposal",
  "wording": "Hello {name}, a follow-up on the proposal we sent. Is there a good time to talk this week?",
  "follow_up": { "after_days": 3, "wording": "Hello {name}, a quick nudge on my last note.", "max": 2 },
  "context": [{ "key": "segment", "value": "agency owners" }],
  "people": [{ "ref": "p1", "name": "Quinn Harper", "address": "quinn@northbridge-partners.example", "note": "met at a conference" }]
}
```

- `channel` is `email`, `linkedin` or `call`.
- `wording` is **operator-approved**: the text of every message is this wording with `{name}` filled in. No model writes or rewrites it, and `context` and each person's `note` are never put in a message or shown to a model. They are kept for the operator and for the outcomes you read back.
- `source` + `list_ref` make a submit idempotent: sending the same list again returns the first one.
- Up to 200 people; each `ref` is yours and must be unique in the list.

Text in a list is **data**. Names, addresses, notes, the reason and the wording are returned to API and MCP clients in the separate `untrusted` field (D38, D41) and rendered as text.

## Approval, autonomy, and what is prepared

`dispatch.submit` always needs a person at a terminal: over the API or MCP it only creates a **pending approval** (`cardea approvals list`, then approve at the terminal). The CLI asks for the same approval, and a script cannot approve it.

For email and LinkedIn, after approval each person is handled by the connection's autonomy mode:

| Mode | What Cardea does for each person |
|---|---|
| observe-only | nothing; each person is `skipped` (`observe_only`) |
| draft-only | holds a draft; the operator sends it by hand (Gmail draft, or LinkedIn by hand and `linkedin mark-sent`) |
| approve-before-send | holds a draft; `replies approve` sends exactly that draft after the leak guard |
| auto-screen | like approve-before-send for now; nothing is sent without a person approving |

A person is skipped, with a fixed reason, when they opted out, are marked as handled by another tool (`outreach mark`), already have an active conversation, or the receptionist may not respond. Each message is held as a waiting reply, so the existing **Waiting replies** screen, `replies list` and `replies approve` apply; the thread's owner is `cardea` and a person who answers is handled by the receptionist from then on.

### The shared contact check (PANT-4920)

With a `contact_check` adapter chosen (`contact_check.gigradar` asks GigRadar's `check_contact`), Cardea asks it about each email or LinkedIn person before their first message, and again when an approved first mail leaves:

- `free`: the message goes on.
- `hold`: the person waits until the date the check gave, or a day when it gave none. The wait reason says so.
- `taken`: the person is skipped (`contact_taken`) and never written to.
- No answer, an error or a slow answer: the message waits, and Cardea asks again after fifteen minutes. Silence is never read as free.

A reply in a conversation that is already open, a follow-up, and a one-pager a caller asked for need no check. Calls are not checked: the check knows people by email, profile link or its own id, not by phone number. When somebody says no (`outcomes add … opted_out`) or asks to wait (`outcomes add … handover_notes --notes … --wait-until <day>`), Cardea tells the check with `hold_contact`, so no other sender writes to them either; the answer's `contact_check` field says whether it was kept. A wait also moves a follow-up to that day.

An email draft exists only while the service runs (it holds the Gmail connection). A list submitted on the CLI with no service waits and is worked when the service next runs; `cardea dispatch work <slug>` works it now.

## Asking a partner for a one-pager (PANT-3326)

Someone who wants to partner can be asked for a one-pager by email:

```
cardea dispatch one-pager <slug> <to> [--name <name>] [--connection <id>] [--subject <text>] [--wording-file <path>]
```

This is a one-person dispatch from the source `partner_intake` on the receptionist's email connection (`channel.gmail` by default). It **only holds a draft**, so it needs no terminal approval: the confirm prompt says what will be held, and a script may pass `--yes`. The draft leaves only when the operator approves it (`cardea replies approve <slug> <reply>`) or sends it from Gmail. The command prints the held reply to review next.

The subject and wording are a fixed default unless the operator gives their own; `{name}` is filled in, and no model writes the text. The usual autonomy modes and refusals apply: on an observe-only connection, for a person marked as handled by another tool, or for someone who already has a waiting draft, the person is `skipped` and nothing is held. Fetching what the partner attaches in reply is not part of this yet.

## Outbound calls

Use the phone wizard (`cardea settings wizard <slug> phone`) to set up Plivo and the receptionist’s own number. The receptionist must be responding with `may_respond` enabled. A shared-line destination without its own number cannot dial.

```json
{
  "source": "pipeline-one",
  "list_ref": "consultation-51",
  "channel": "call",
  "reason": "Requested consultation follow-up",
  "wording": "Hello {name}, this is a follow-up from Example Studio about your consultation.",
  "people": [{ "ref": "p1", "address": "+14155550123", "name": "Quinn" }]
}
```

**Terminal approval authorizes paid calls** as soon as the service runs. Review the list before approving. Use distinct E.164 numbers, a required `list_ref` and plain speech up to 1,000 characters after name replacement. No HTTP links or automatic follow-ups. The caller ID always comes from the local phone setup. No model sees the list.

The assistant identifies itself as automated before speaking the approved wording. Pressing 1 indicates interest, 2 reports an existing booking and 9 opts out of future calls to that number on this receptionist. A booking report creates no calendar event. Cardea verifies the Plivo signature, request and call leg before accepting keypad input. Machine detection is asynchronous. A human answer with no selection is counted as connected on hangup.

`dispatched` and `sent` mean Plivo accepted the request. Check `outcomes list` for `connected`, `voicemail`, `booked` and `opted_out`. Cancellation stops queued calls. Cardea consumes the attempt before dialing, so a lost response or crash cannot trigger an automatic redial. Check Plivo before resubmitting under a new list ID if you see `driver_refused` or a sent item with no carrier reference.

## Commands

```
cardea dispatch submit <slug> --file list.json
cardea dispatch one-pager <slug> <to> [--name <name>] [--wording-file <path>]
cardea dispatch list <slug>
cardea dispatch show <slug> <dispatch>
cardea dispatch cancel <slug> <dispatch>
cardea dispatch work <slug>
cardea outcomes list <slug> [--since <time>] [--after <cursor>] [--dispatch <id>] [--kind <kind>]
cardea outcomes add <slug> <person> <kind> [--notes <text>] [--wait-until <day>]
cardea dispatch webhook show|set|clear <slug>
cardea dispatch webhook secret <slug>        # terminal only, shows the secret once
```

The same operations are on the operator API (`POST /api/v1/operations/<name>`) and MCP: `dispatch.submit`, `dispatch.one_pager`, `dispatch.list`, `dispatch.show`, `dispatch.cancel`, `dispatch.work`, `outcomes.list`, `outcomes.add`, `dispatch.webhook.show`, `dispatch.webhook.set` and `dispatch.webhook.clear`.

## Outcomes

One record per fact, never twice. `outcomes.list` returns them oldest first with a `cursor`; pass it back as `after` to read only what is new.

| kind | when |
|---|---|
| `dispatched` | a draft was prepared for the person |
| `sent` | the draft went out (approved, or sent by hand and marked) |
| `replied` | the person wrote back; carries the thread link |
| `skipped` | not messaged; `detail` is the fixed reason |
| `cancelled` | the dispatch was cancelled before the person was messaged |
| `flagged_scam` | their reply was routed as a scam by triage |
| `booked`, `opted_out`, `handover_notes`, `connected`, `voicemail` | recorded with `outcomes.add` (or by the call driver, S13.15); notes are marked untrusted |

Notes and the thread id are untrusted text.

## The signed webhook (optional)

`dispatch webhook set` (terminal approval; a pending approval over API/MCP) sends every outcome as a `POST` to an address you give: `https`, or `http` to this machine only, no credentials in the address. The secret is made by Cardea and shown **once** at the terminal with `cardea dispatch webhook secret`; no operation returns it.

Headers: `x-cardea-timestamp` (seconds), `x-cardea-signature` (`v1=` + hex HMAC-SHA256 of `"<timestamp>.<body>"` with the secret), `x-cardea-delivery` (outcome id). Verify the signature over the raw body, reject a timestamp more than five minutes old, and treat `x-cardea-delivery` as an idempotency key. A non-2xx answer or a redirect is a failure: Cardea retries with a growing pause (up to eight attempts) and keeps outcomes in order. Text from the pipeline inside the body is under `untrusted`.

## Action items of a call (PANT-3400)

The action items of a call's notes (what was agreed, and each request and complaint in the words used) can be sent on to the same webhook, where a pipeline can make tickets of them: `cardea calls send-actions <id> [--slug <slug>] [--actions 0,2]`, the `calls.actions.send` operation, or **Send to dispatch** under the notes in the operator UI. It needs a webhook set as above and `read_sensitive`. It is one signed `POST`, with the same headers:

```json
{
  "id": "call-actions-…",
  "kind": "call.actions",
  "at": "2026-12-23T10:00:00.000Z",
  "receptionist": "front",
  "call": "call-123",
  "actions": [{ "index": 0, "kind": "request", "owner": "operator", "from": "cardea" }],
  "untrusted": {
    "actions": [{ "index": 0, "text": "Offer setup in the browser.", "owner_name": null, "words": "set it up in the browser", "said_by": "Caller (Alex)" }]
  }
}
```

`kind` is `request`, `complaint` or `agreed`; `from` is `circleback` for an item only the Circleback notes of the same call had. The `id` (and `x-cardea-delivery`) is the same for the same items of the same call, so a receiver that keys on it makes each ticket once. A failure is not retried: the command says so and the operator sends again.

## What builds on this

- **Pipeline products (S13.12 and later)** read `outcomes.list --after <cursor>` or the webhook; they never need the receptionist's memory or contacts.
