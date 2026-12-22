# Meetings you attend

PANT-2757 records the plan in [epic.yaml](../epic.yaml). Its four tracks index the eleven build tickets in the [first grill](../../../grill/round-1-meetings-you-attend.md). The operator can bring a saved chat, observe their own tab or send a receptionist. Each route contributes to one meeting record. Only a participant can speak for the operator in the room.

## What is already on dev

- PANT-2758 and PANT-2761 share [chat storage](../../../../docs/live-meet-chat.md). D98 supersedes the storage ban in J3.87. Keep the regression in `apps/receptionist/test/meetings/behaviour.chat.test.ts` for screening. Rendered messages can be missed, so allow a saved import afterwards.
- PANT-2759 adds [review](../../../../docs/meeting-contacts.md). For PANT-2760 use the existing Rolodex sink and held meeting proposals (PRs #332 and #333). Reconcile remaining acceptance evidence against D81 and D99 before closing that ticket. Do not add a direct job-search integration. File export remains optional future work.
- PANT-2765 and PANT-2766 cover [room moves](../../../../docs/meetings.md#breakout-rooms) and [networking](../../../../docs/networking-mode.md) (D100–D101). The grill flagged spoofed invitations. The shipped matcher cannot authenticate a host. Even typed matching can combine with automatic posting if both protected options are enabled. Leave both off by default. The operator approves the content independently of any invitation.

## Remaining work and boundaries

Start PANT-2762 on Linux. Defer macOS capture to a separate adapter. For PANT-2763 and PANT-2764 treat a removal as an objection. No invisible switch to local recording. Without a bot, ask each time and record actual notice before opening audio. Pause if a new participant has not been told. D51 has no override. Require distinct exit fixtures before enabling retry.

PANT-2767 consumes reviewed evidence. Keep recipient outreach outside Cardea. PANT-2776 is independent of capture. Reuse calendar creation to avoid two bookings. Treat admission as an operator decision when provider identity or host rights are unclear. A typed label cannot establish either.

## Acceptance for every story

- Keep external systems behind adapters (D16–D19). Cover new settings and operations on CLI, API and MCP with parity tests (D27). Preserve documented human-only exclusions such as answering a pending intro. Protected remote changes wait for terminal approval (D41).
- Chat, names, transcripts and derived fields are data under D42. Return them under `untrusted` to API and MCP clients, render as text only and exclude them from logs. Scope storage and deletion to the receptionist and meeting. Verify erasure of derived proposals separately.
- Use synthetic fixtures or scrubbed page states (PANT-2802). Keep personal details, addresses, numbers, links, credentials and the operator's introduction out of the repository (D60). Run automated tests offline with fakes and `CARDEA_TEST=1`.
- Record each live check separately with consenting test participants and redacted outcomes (PANT-2803). Use a real signed-in browser for Meet. Story status reflects ticket delivery at planning time. Live checks here specify acceptance and do not attest to a run.
- Push a ticket branch from `dev`, run `scripts/verify` locally and include the result in one PR to `dev` per ticket. No GitHub Actions.
