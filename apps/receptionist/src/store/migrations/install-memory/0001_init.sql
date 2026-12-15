-- Install-wide caller memory store (<home>/install/memory.db, D58, S8-02).
-- Holds caller cards (via adapter_kv), last_receptionist, memory_conversations (+ FTS5),
-- conversation_index and conversation_vectors. Calls and transcripts stay in each receptionist's file.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table schema_migrations (
  version text primary key,
  name text not null,
  applied_at text not null
) strict;

create table meta (
  key text primary key,
  value text not null
) strict;

create table adapter_kv (
  key text primary key,
  value text not null
) strict;

create table caller_last_receptionist (
  contact_id text primary key,
  receptionist_id text not null,
  updated_at text not null
) strict;

create table memory_conversations (
  conversation_id text primary key,
  contact_id text not null,
  source_receptionist_id text not null default '',
  day text not null,
  started_at text not null,
  channel text not null,
  text text not null,
  indexed_at text not null
);

create index memory_conversations_contact_day_idx
  on memory_conversations (contact_id, day desc);

create virtual table memory_conversations_fts using fts5(
  conversation_id unindexed,
  contact_id unindexed,
  day,
  body,
  tokenize = 'porter unicode61'
);

create table conversation_index (
  call_id text primary key,
  contact_id text not null default '',
  source_receptionist_id text not null default ''
) strict;

create table conversation_vectors (
  call_id text not null,
  passage_idx integer not null,
  contact_id text not null,
  source_receptionist_id text not null default '',
  day text not null,
  model text not null,
  passage text not null,
  vector blob not null,
  primary key (call_id, passage_idx)
) strict;

create index conversation_vectors_contact_model
  on conversation_vectors (contact_id, model);
