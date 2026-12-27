-- PANT-3457: a request kind the model could not give (it timed out, failed, or no model was set up yet)
-- is asked again on later sweeps, with a growing wait and a small limit on calls. One row per item while
-- its kind is still owed for this request text; an answer from the model (even one outside the list)
-- removes the row, and so does a changed request text. Holds ids, counts and times only.
CREATE TABLE value_kind_tries (
  item_kind TEXT NOT NULL CHECK(item_kind IN ('booking', 'thread')),
  channel_id TEXT NOT NULL DEFAULT '',
  item_id TEXT NOT NULL,
  -- The request text the failed calls were for.
  request_hash TEXT NOT NULL,
  -- Model calls that failed or timed out for this text; a missing model is not a call.
  failures INTEGER NOT NULL CHECK(failures >= 0),
  -- Not asked again before this time.
  next_try_at TEXT NOT NULL,
  PRIMARY KEY(item_kind, channel_id, item_id)
) STRICT;
