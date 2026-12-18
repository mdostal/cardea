-- PANT-2943 (S13.12): the latest triage of each inbound thread, per receptionist, for the Inbox page.
-- One row per connection and thread, replaced by each new message's triage. Sender, subject and the
-- short preview came from outside: they are shown only as untrusted text. Signals and notes are fixed
-- words from code.
CREATE TABLE inbound_threads (
  channel_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL DEFAULT '',
  sender_address TEXT NOT NULL,
  sender_name TEXT,
  subject TEXT,
  preview TEXT NOT NULL,
  route TEXT NOT NULL CHECK(route IN ('quarantine_scam','rolodex_or_deflect','request_context_first','escalate_or_book')),
  held INTEGER NOT NULL CHECK(held IN (0, 1)),
  verified INTEGER NOT NULL CHECK(verified IN (0, 1)),
  seller INTEGER NOT NULL CHECK(seller IN (0, 1)),
  known_contact INTEGER NOT NULL DEFAULT 0 CHECK(known_contact IN (0, 1)),
  signals_json TEXT NOT NULL,
  notes_json TEXT NOT NULL,
  received_at TEXT NOT NULL,
  triaged_at TEXT NOT NULL,
  messages INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(channel_id, thread_id)
) STRICT;
CREATE INDEX inbound_threads_at ON inbound_threads(triaged_at);
