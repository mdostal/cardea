-- One-use booking links sent to a caller who would rather choose a time themselves (PANT-2727).
-- A link row has state 'link_sent' or 'link_failed'; its `slot_start` is when the caller asked for the
-- link, since no time was chosen. `link_url` is the provider's one-use link, shown to the operator only.
ALTER TABLE booking_requests ADD COLUMN link_url TEXT;
ALTER TABLE booking_requests ADD COLUMN link_expires_at TEXT;
