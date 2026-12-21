-- A held move is a request against an existing booking, never a second invitation.
ALTER TABLE booking_requests ADD COLUMN move_of TEXT;
ALTER TABLE booking_requests ADD COLUMN move_from TEXT;
CREATE UNIQUE INDEX one_pending_move ON booking_requests(move_of)
  WHERE move_of IS NOT NULL AND state IN ('requested', 'booking');
