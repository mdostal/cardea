CREATE TABLE existing_numbers (
  id TEXT PRIMARY KEY,
  e164 TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  carrier TEXT NOT NULL DEFAULT 'other',
  state TEXT NOT NULL CHECK(state IN ('forward_pending', 'forward_verified', 'porting', 'ported', 'retired')),
  test_started_at TEXT,
  test_arrived_at TEXT,
  last_test_at TEXT,
  last_test_result TEXT CHECK(last_test_result IS NULL OR last_test_result IN ('reached', 'not_reached', 'call_failed')),
  verified_by TEXT CHECK(verified_by IS NULL OR verified_by IN ('forward', 'port')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_existing_numbers_state ON existing_numbers(state, updated_at DESC);
