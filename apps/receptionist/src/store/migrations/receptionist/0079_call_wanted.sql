-- PANT-4179 (s36-wanted): "Did you want this call?" One mark per call: `yes`, `no` or `spam`. It marks the caller, apart
-- from `call_reviews`, which marks the receptionist's work. `set_by` says who pressed it: a `person` (the terminal, the
-- browser or a script on the API) or an `ai_client` (MCP), whose marks are kept as such and left out of comparisons.
-- Taking a mark back deletes the row. Erasing or sweeping the call deletes it with the call.
-- No mark changes how a later call is handled: only the operations and the conversation filters read this table.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table call_wanted (
  call_id text primary key references calls(id) on delete cascade,
  mark text not null check (mark in ('yes', 'no', 'spam')),
  set_by text not null check (set_by in ('person', 'ai_client')),
  marked_at text not null,
  updated_at text not null
) strict;

create index call_wanted_mark on call_wanted(mark);
