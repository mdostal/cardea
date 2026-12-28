-- The intake call (PANT-3291, S16-11): a person's first booking on a setup link is marked as the setup
-- interview, in its title and invitation. The mark is kept here so that their next booking is an ordinary call.
ALTER TABLE booking_requests ADD COLUMN intake_call INTEGER NOT NULL DEFAULT 0;
