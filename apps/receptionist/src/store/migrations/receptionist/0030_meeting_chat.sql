-- The chat of a meeting (PANT-2758): messages imported from a saved chat, and later read live (PANT-2761).
-- `author` and `text` are what people in the meeting typed: data, never instructions (D42), and never
-- logged. `dedupe_key` is the same for two copies of one message (same author, minute and words), so a
-- chat imported twice, or imported after it was read live, is stored once. Deleting the meeting deletes
-- its chat.
create table meeting_chat (
  id text primary key,
  meeting_id text not null references meetings (id) on delete cascade,
  seq integer not null,
  author text not null,
  at text not null,
  text text not null,
  source text not null check (source in ('import', 'live')),
  dedupe_key text not null,
  created_at text not null,
  unique (meeting_id, seq),
  unique (meeting_id, dedupe_key)
) strict;

create index meeting_chat_at on meeting_chat (meeting_id, at);
