-- Operator-only material. Never project these columns into StoredBooking.
ALTER TABLE booking_requests ADD COLUMN brief_text TEXT;
ALTER TABLE booking_requests ADD COLUMN brief_slot TEXT;
ALTER TABLE booking_requests ADD COLUMN brief_checked INTEGER;
ALTER TABLE booking_requests ADD COLUMN brief_sent TEXT;
