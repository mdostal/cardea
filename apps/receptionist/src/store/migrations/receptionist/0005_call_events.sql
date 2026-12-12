-- The conversation events of a call (ui-event-store-ops, D46). Written once, at call end, in the
-- same transaction as the call row (`recordCall`); nothing is written while the call is live.
-- `data_json` holds ids, enums, numbers and booleans only; `untrusted_json` holds the caller and
-- model text as marked data (D41), and is null when the event carried none. Events after a
-- recording stop that would carry text are not written at all.
-- Numbered 0005: 0003 is reserved for a foundation migration (f6b audit columns).
-- Forward-only: never edit this file after it ships; add the next number instead.

create table call_events (
  call_id text not null references calls (id),
  seq integer not null,
  at text not null,
  type text not null,
  data_json text not null,
  untrusted_json text,
  primary key (call_id, seq)
) strict;
