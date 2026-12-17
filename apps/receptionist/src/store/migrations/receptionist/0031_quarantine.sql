-- PANT-2942 (S13.7): messages triage quarantined for scam signals, per receptionist, with their signals.
-- A quarantined thread is never replied to and never booked; the operator may release it (protected).
CREATE TABLE quarantine (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  message_id TEXT NOT NULL DEFAULT '',
  sender_address TEXT NOT NULL,
  sender_name TEXT,
  subject TEXT,
  excerpt TEXT NOT NULL,
  signals_json TEXT NOT NULL,
  notes_json TEXT NOT NULL,
  known_contact INTEGER NOT NULL DEFAULT 0 CHECK(known_contact IN (0, 1)),
  state TEXT NOT NULL CHECK(state IN ('quarantined', 'released')),
  quarantined_at TEXT NOT NULL,
  released_at TEXT,
  released_by TEXT,
  UNIQUE(channel_id, thread_id, message_id)
) STRICT;
CREATE INDEX quarantine_thread ON quarantine(channel_id, thread_id, state);
CREATE INDEX quarantine_at ON quarantine(quarantined_at);
