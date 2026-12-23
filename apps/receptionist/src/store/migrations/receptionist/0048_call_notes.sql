-- Call notes like a meeting note taker (PANT-3308, s7-call-notes): points grouped by topic and action
-- items with their owner, written by the receptionist's model after the call. Queue and result share a
-- row, as for comparisons. `result` is model-written text from caller words: untrusted, read only with
-- `read_sensitive`, and removed with the transcript. Deleting the call deletes the row.
create table call_notes (
  call_id text primary key references calls (id) on delete cascade,
  state text not null default 'waiting' check (state in ('waiting', 'written', 'failed')),
  result text,
  failures integer not null default 0
) strict;
create index call_notes_waiting on call_notes (state) where state = 'waiting';
