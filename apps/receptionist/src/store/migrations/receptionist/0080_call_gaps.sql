-- PANT-4247 (s42-nothing-lost): one meeting is one call, also when its connection dropped or the service was killed.
-- `call_gaps` is each stretch Cardea was not in the meeting, as offsets from the call's start in ms; `to_ms` is null
-- when it did not get back in. `call_parts` is each later conversation written into the call: its own session id,
-- which the live view still names, and where in the call it began. No words are kept here.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table call_gaps (
  call_id text not null references calls (id) on delete cascade,
  idx integer not null check (idx >= 0),
  from_ms integer not null check (from_ms >= 0),
  to_ms integer check (to_ms >= from_ms),
  why text not null check (why in ('connection', 'restart')),
  primary key (call_id, idx)
) strict;

create table call_parts (
  session_id text primary key,
  call_id text not null references calls (id) on delete cascade,
  starts_ms integer not null check (starts_ms >= 0)
) strict;
create index call_parts_call on call_parts (call_id);
