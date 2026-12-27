-- PANT-3658 (s29-meeting-notes): each action item of a call's notes is a row of its own, so a tick
-- stays when anything else writes the notes (the comparison with Circleback adds its own items here
-- instead of writing the whole notes value back). `idx` is the item's place in the notes, 0 first, as
-- `calls.actions.send` numbers them. Text, owner name, words, speaker and the words that named the day
-- are model-written from caller words: untrusted, read only with `read_sensitive`, and removed with the
-- notes. `due` is a day (YYYY-MM-DD) only when one was named on the call. Notes stored before this get
-- their rows the first time they are read. Deleting the call deletes its items.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table call_action_items (
  call_id text not null references calls (id) on delete cascade,
  idx integer not null check (idx >= 0),
  text text not null,
  owner text not null check (owner in ('operator', 'caller', 'receptionist', 'someone', 'unassigned')),
  owner_name text,
  kind text not null check (kind in ('request', 'complaint', 'agreed')),
  words text,
  said_by text,
  source text not null default 'cardea' check (source in ('cardea', 'circleback')),
  due text check (due is null or due glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  due_words text,
  done_at text,
  primary key (call_id, idx)
) strict;
create index call_action_items_open on call_action_items (done_at, due);
