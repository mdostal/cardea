-- What of a booking's research a meeting call had (PANT-3342): each public finding read for the call, with its
-- source page, and the turn in which the assistant mentioned it (null: not mentioned). The guest's reaction is the
-- next guest turn in `call_turns`, so it is kept, shown and removed with the transcript. Page text: data, shown to
-- the operator as untrusted. Deleting the call deletes the rows.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table call_research (
  call_id text not null references calls (id) on delete cascade,
  idx integer not null,
  claim text not null,
  source text not null,
  said_at integer,
  primary key (call_id, idx)
) strict;
