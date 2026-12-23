-- Operator-only material (D109). Never project these columns into StoredBooking.
-- brief_public holds public research only: a JSON array of { claim, source }, so a
-- hosting assistant can later be handed this part alone (PANT-3342).
-- brief_private holds the operator's notes from the booking itself and never leaves the operator.
ALTER TABLE booking_requests ADD COLUMN brief_public TEXT;
ALTER TABLE booking_requests ADD COLUMN brief_private TEXT;
ALTER TABLE booking_requests ADD COLUMN brief_slot TEXT;
ALTER TABLE booking_requests ADD COLUMN brief_checked INTEGER;
ALTER TABLE booking_requests ADD COLUMN brief_sent TEXT;
