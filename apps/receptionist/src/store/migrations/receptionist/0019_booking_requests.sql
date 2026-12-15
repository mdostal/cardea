-- Booking requests and Cardea-made bookings (d4-booking-contract, D4.16).
CREATE TABLE IF NOT EXISTS booking_requests (
  id TEXT PRIMARY KEY,
  contact_id TEXT,
  event_type_id TEXT NOT NULL,
  slot_start TEXT NOT NULL,
  slot_end TEXT,
  state TEXT NOT NULL,
  provider_booking_id TEXT,
  attendee_name TEXT NOT NULL,
  attendee_email TEXT,
  attendee_phone TEXT,
  attendee_time_zone TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_booking_requests_created ON booking_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_booking_requests_contact ON booking_requests(contact_id);
