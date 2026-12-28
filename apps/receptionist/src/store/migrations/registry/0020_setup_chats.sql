-- The setup chat of an install (PANT-3394): one conversation that ends in a draft of assistants and roles,
-- before there is any receptionist. One is open at a time.
-- draft_json: the draft as written so far. lines_json: what was said, with secrets already taken out.
-- made_json: what "Create" made or asked for, by the ids of the draft.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table setup_chats (
  id text primary key,
  state text not null check (state in ('open', 'done', 'dropped')),
  draft_json text not null,
  lines_json text not null,
  made_json text not null default '{}',
  waiting integer not null default 0 check (waiting in (0, 1)),
  created_at text not null,
  updated_at text not null
) strict;
create unique index setup_chats_one_open on setup_chats (state) where state = 'open';
