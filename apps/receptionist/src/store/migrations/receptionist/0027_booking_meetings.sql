-- Meetings the operator or the receptionist sets up, with invites (PANT-2718).
-- `origin` is 'caller' for a caller's booking and 'operator' for `booking.create`.
-- `guests_json` is a JSON array of { name, email }; `meeting_link` is 1, 0 or NULL (the setting decides).
ALTER TABLE booking_requests ADD COLUMN title TEXT;
ALTER TABLE booking_requests ADD COLUMN guests_json TEXT;
ALTER TABLE booking_requests ADD COLUMN meeting_link INTEGER;
ALTER TABLE booking_requests ADD COLUMN meeting_url TEXT;
ALTER TABLE booking_requests ADD COLUMN origin TEXT NOT NULL DEFAULT 'caller';
