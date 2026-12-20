-- Level and handover updates commit together. Only the originating receptionist
-- can open or complete a handover. The level belongs to the install (D58).
CREATE TABLE handovers (
  id TEXT PRIMARY KEY,
  receptionist_id TEXT NOT NULL,
  source TEXT NOT NULL,
  contact_id TEXT NOT NULL CHECK(length(contact_id) = 27 AND substr(contact_id, 1, 3) = 'ct_' AND substr(contact_id, 4) NOT GLOB '*[^a-f0-9]*'),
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

CREATE INDEX idx_handovers_contact_id ON handovers(contact_id, created_at DESC);
CREATE INDEX idx_handovers_status ON handovers(status, updated_at DESC);

CREATE TABLE contact_levels (
  contact_id TEXT PRIMARY KEY CHECK(length(contact_id) = 27 AND substr(contact_id, 1, 3) = 'ct_' AND substr(contact_id, 4) NOT GLOB '*[^a-f0-9]*'),
  source_receptionist_id TEXT NOT NULL,
  person_name TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL,
  reason TEXT NOT NULL,
  handover_id TEXT REFERENCES handovers(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_contact_levels_level ON contact_levels(level, updated_at DESC);
