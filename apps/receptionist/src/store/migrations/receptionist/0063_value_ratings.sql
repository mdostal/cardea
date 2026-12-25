-- s21-value-rating (PANT-3402): the value rating of each booking and inbound mail thread, with every
-- earlier rating kept. A new fact (a brief arriving late) adds the next version; nothing is replaced.
-- Operator only: the guest channel, guest tokens, meeting openings and drafts never read this table.
-- Fact names, notes, bands and red flags are fixed words from code. `claims_json` and the `ref` of a
-- reason can hold text that came from outside, so the operations return them as untrusted data.
CREATE TABLE value_ratings (
  item_kind TEXT NOT NULL CHECK(item_kind IN ('booking', 'thread')),
  channel_id TEXT NOT NULL DEFAULT '',
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 100),
  band TEXT NOT NULL CHECK(band IN ('operator', 'together', 'assistant')),
  thin INTEGER NOT NULL CHECK(thin IN (0, 1)),
  hold TEXT CHECK(hold IS NULL OR hold IN ('decline_hold')),
  kind TEXT NOT NULL CHECK(kind IN ('buy', 'hire', 'partner', 'advice', 'pitch_to_us', 'other', 'unknown')),
  reasons_json TEXT NOT NULL,
  claims_json TEXT NOT NULL,
  red_flags_json TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  -- What the rating was worked out from, so the same facts are not rated twice.
  fingerprint TEXT NOT NULL,
  -- The request text the kind was given for, so an unchanged request is not classified again.
  request_hash TEXT NOT NULL,
  rated_at TEXT NOT NULL,
  PRIMARY KEY(item_kind, channel_id, item_id, version)
) STRICT;
CREATE INDEX value_ratings_at ON value_ratings(rated_at);
