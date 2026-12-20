-- PANT-2939 (S13.10, D86, D87): dispatches a pipeline product handed this receptionist, their
-- people, the outcomes read back, and the optional signed webhook the outcomes go to. Everything a
-- pipeline wrote (names, addresses, reasons, wording, context) is outside text: stored and returned
-- only as untrusted data, never as an instruction to a model. No CRM or campaign logic lives here.
CREATE TABLE dispatches (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  list_ref TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL CHECK(channel IN ('email','linkedin','call')),
  connection TEXT NOT NULL,
  reason TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  wording TEXT NOT NULL,
  follow_up_after_days INTEGER,
  follow_up_wording TEXT,
  follow_up_max INTEGER NOT NULL DEFAULT 0,
  context_json TEXT NOT NULL DEFAULT '[]',
  submitted_via TEXT NOT NULL,
  created_at TEXT NOT NULL,
  cancelled_at TEXT
) STRICT;
-- A pipeline resubmitting its list (a retried approval) changes nothing.
CREATE UNIQUE INDEX dispatches_list ON dispatches(source, list_ref) WHERE list_ref != '';
CREATE INDEX dispatches_at ON dispatches(created_at);

CREATE TABLE dispatch_items (
  id TEXT PRIMARY KEY,
  dispatch_id TEXT NOT NULL REFERENCES dispatches(id),
  position INTEGER NOT NULL,
  ref TEXT NOT NULL,
  name TEXT,
  address TEXT NOT NULL,
  note TEXT,
  contact_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','drafted','sent','replied','closed','skipped','cancelled')),
  skip_reason TEXT,
  thread TEXT,
  reply_id TEXT,
  autonomy TEXT,
  send TEXT CHECK(send IS NULL OR send IN ('on_approval','by_hand')),
  attempts INTEGER NOT NULL DEFAULT 0,
  -- One worker prepares a person at a time: the claim holds until this time, or until it is released.
  claimed_until TEXT,
  follow_ups_made INTEGER NOT NULL DEFAULT 0,
  drafted_at TEXT,
  sent_at TEXT,
  follow_up_due_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(dispatch_id, ref)
) STRICT;
CREATE INDEX dispatch_items_state ON dispatch_items(state);
CREATE INDEX dispatch_items_thread ON dispatch_items(thread);
CREATE INDEX dispatch_items_contact ON dispatch_items(contact_id);

-- One row per outcome, in the order they happened: `seq` is the cursor a pipeline reads from. The
-- webhook columns say whether and when it went out.
CREATE TABLE dispatch_outcomes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  dispatch_id TEXT NOT NULL REFERENCES dispatches(id),
  item_id TEXT NOT NULL REFERENCES dispatch_items(id),
  kind TEXT NOT NULL CHECK(kind IN (
    'dispatched','sent','replied','connected','voicemail','booked','opted_out','flagged_scam',
    'handover_notes','skipped','cancelled')),
  at TEXT NOT NULL,
  -- What the outcome is about: `first`, `f1` for a follow-up, or the message that was answered.
  message_ref TEXT NOT NULL DEFAULT '',
  thread TEXT,
  detail TEXT,
  notes TEXT,
  delivered_at TEXT,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  delivery_next_at TEXT,
  delivery_error TEXT,
  UNIQUE(item_id, kind, message_ref)
) STRICT;
CREATE INDEX dispatch_outcomes_at ON dispatch_outcomes(at);
CREATE INDEX dispatch_outcomes_undelivered ON dispatch_outcomes(delivered_at) WHERE delivered_at IS NULL;

-- The one signed webhook of a receptionist. `secret` was made here, shown once at the terminal.
CREATE TABLE dispatch_webhook (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  secret_shown_at TEXT,
  created_at TEXT NOT NULL,
  changed_by TEXT NOT NULL
) STRICT;
