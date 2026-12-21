# Moving a caller booking (PANT-3213)

A verified or carrier-attested contact can ask to move one upcoming booking with this receptionist. Offer the normal policy-filtered free times. The booking_reschedule action takes only an offered optionId. Decline ambiguous matches, claimed identities, meetings and adapters without an in-place move. Keep titles, attendee details and provider identifiers out of conversation.

The booking queue holds moves by default. Inspect the move and original booking with `cardea booking list <slug>`, then approve or refuse the request as usual. Approval must reject a changed or cancelled original. For direct moves set `booking.reschedule_mode` to `book` on a receptionist in book mode. The default is `hold`.

Verify with a scripted Google fake call, checking the original event and its invitees. Try another contact, forged identifiers and unoffered slots. None should change the calendar or create a request.
