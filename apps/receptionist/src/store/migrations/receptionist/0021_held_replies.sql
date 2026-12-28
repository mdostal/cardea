CREATE TABLE held_replies (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  thread_kind TEXT NOT NULL DEFAULT 'direct',
  in_reply_to TEXT,
  contact_id TEXT NOT NULL,
  draft_text TEXT NOT NULL,
  edited_text TEXT,
  sent_text TEXT,
  state TEXT NOT NULL CHECK (state IN ('held', 'sending', 'sent', 'dropped')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  sent_at TEXT,
  dropped_at TEXT,
  drop_reason TEXT
);

CREATE INDEX idx_held_replies_state_created ON held_replies(state, created_at DESC);
CREATE INDEX idx_held_replies_session_state ON held_replies(session_id, state);
CREATE UNIQUE INDEX idx_held_replies_one_held_per_session ON held_replies(session_id) WHERE state IN ('held', 'sending');
