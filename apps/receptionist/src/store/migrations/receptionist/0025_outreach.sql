CREATE TABLE outreach_marks (contact TEXT PRIMARY KEY) STRICT;
CREATE TABLE outreach_skips (
  channel TEXT NOT NULL,
  thread TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('marked','campaign','unknown')),
  checked_at TEXT NOT NULL,
  PRIMARY KEY(channel, thread)
) STRICT;
