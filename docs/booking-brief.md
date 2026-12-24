# Booking research (PANT-3324, D109)

For a future confirmed booking, quote a public company description and the stated purpose on the operator’s Meetings screen. Use only a validated company host from the attendee address or a domain in the note. Never send the note or the attendee’s address to a lookup service. No model interprets the result.

The brief is mostly for the operator. Store the public research (each claim with its source page) apart from the operator's private notes (who, the stated purpose, the company domain taken from the booking, and the questions). An assistant that hosts the call may use the public part by setting; that setting comes in PANT-3342. With no setting turned on, no brief text reaches the conversation model, the opening or a guest channel.

Keep research separate from the conversation booking record. Recheck the slot and cancellation after network I/O. Compare the displayed text including the slot with the last notice before dispatch. Test with fake public pages, malicious text, free mail, moved and cancelled bookings, and separate operator and guest channels. Verify all three control surfaces and the UI with scripts/verify.

The running service checks ready receptionists every 30 seconds and revisits pages hourly. A move makes the brief due immediately on the next check. Only a changed brief (including a changed time) triggers another notice. The public lookup reads the HTTPS homepage only and follows no redirects. For a personal email address, include a company domain such as studio.example in the booking note. If the page has no description, the brief says so.

Use `cardea brief show studio BOOKING_ID` or `cardea brief refresh studio BOOKING_ID`. The matching operator API and MCP operations are `brief.show` and `brief.refresh`, with `slug` and `id`. Refresh queues changed notices for the running service. The operator UI reads the same data under `bookings[i].brief` in the untrusted fields of `booking.list`.

Running operator-only channels with a notice destination receive a link. To include outside text as well, confirm `cardea settings set studio notices.include_brief true` in an interactive terminal. This switch is independent of message summaries. As with other notices, delivery is best effort.
