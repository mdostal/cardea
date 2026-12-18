-- D87. One store per receptionist. A claimed draft is never automatically
-- retried after an ambiguous provider write.
CREATE TABLE dispatches (
  id TEXT PRIMARY KEY, channel TEXT NOT NULL, packet TEXT NOT NULL,
  created_at TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE dispatch_people (
  id TEXT PRIMARY KEY, dispatch_id TEXT NOT NULL REFERENCES dispatches(id),
  address TEXT NOT NULL, thread TEXT, state TEXT NOT NULL, held TEXT,
  UNIQUE(dispatch_id,address)
) STRICT;
CREATE INDEX dispatch_thread ON dispatch_people(thread);
CREATE TABLE dispatch_outcomes (
  id TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES dispatch_people(id),
  kind TEXT NOT NULL, ref TEXT NOT NULL, at TEXT NOT NULL,
  UNIQUE(person,kind,ref)
) STRICT;
CREATE INDEX dispatch_since ON dispatch_outcomes(at);
