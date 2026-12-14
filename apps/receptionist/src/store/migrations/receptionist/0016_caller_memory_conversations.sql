-- Caller memory conversations table + FTS5 index, and caller_assurance on calls (M6-01).
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column caller_assurance text not null default 'claimed'
  check (caller_assurance in ('claimed', 'carrier_attested', 'verified'));

update calls set caller_assurance = 'carrier_attested' where memory_note = 'remembered';

create table memory_conversations (
  conversation_id text primary key,
  contact_id text not null,
  day text not null,
  started_at text not null,
  channel text not null,
  text text not null,
  indexed_at text not null
);

create index memory_conversations_contact_day_idx on memory_conversations (contact_id, day desc);

create virtual table memory_conversations_fts using fts5(
  conversation_id unindexed,
  contact_id unindexed,
  day,
  body,
  tokenize = 'porter unicode61'
);
