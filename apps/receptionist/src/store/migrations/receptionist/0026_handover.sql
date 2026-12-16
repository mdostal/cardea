CREATE TABLE handovers (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  contact_key TEXT NOT NULL,
  person_name TEXT NOT NULL DEFAULT '',
  person_email TEXT,
  person_phone TEXT,
  person_profile TEXT,
  thread_json TEXT NOT NULL,
  asked_for TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('waiting', 'handed_back')),
  outcome TEXT CHECK(outcome IS NULL OR outcome IN ('approved', 'booked', 'declined', 'message_taken', 'not_a_fit')),
  outcome_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_handovers_contact_key ON handovers(contact_key, created_at DESC);
CREATE INDEX idx_handovers_status ON handovers(status, updated_at DESC);

CREATE TABLE contact_levels (
  contact_key TEXT PRIMARY KEY,
  person_name TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL,
  reason TEXT NOT NULL,
  handover_id TEXT REFERENCES handovers(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_contact_levels_level ON contact_levels(level, updated_at DESC);
