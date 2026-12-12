-- Calls, their turns and the messages taken (s1-call-records-ops, D35). One receptionist's own
-- file holds only its own rows (D10). Every row is written once, in one transaction at call end,
-- never in the audio path; only `messages.read_at` changes later (`messages.mark_read`).
-- Caller-derived columns (caller_name, callback_number, reason, note, summary, call_turns.text) are
-- untrusted data: the operations return them only as marked untrusted fields (D41).
-- Numbered 0004: 0002 and 0003 are reserved for foundation migrations (f6b audit columns).
-- Forward-only: never edit this file after it ships; add the next number instead.

create table calls (
  id text primary key,
  contact_id text not null,
  started_at text not null,
  ended_at text not null,
  channel_id text not null,
  runtime_id text not null,
  model_id text not null,
  rules_hash text not null,
  outcome_kind text not null check (outcome_kind in ('forwarded', 'message_taken', 'ended')),
  outcome_json text not null,
  counters_json text not null,
  recording_state text not null check (recording_state in ('on', 'off', 'stopped')),
  transcript_stopped_at_turn integer,
  summary text,
  memory_note text
) strict;

create index calls_ended_at on calls (ended_at);

create table call_turns (
  call_id text not null references calls (id),
  idx integer not null,
  role text not null check (role in ('party', 'assistant', 'operator')),
  text text not null,
  primary key (call_id, idx)
) strict;

create table messages (
  id text primary key,
  call_id text references calls (id),
  contact_id text not null,
  caller_name text,
  callback_number text,
  reason text,
  note text,
  summary text not null,
  summary_provenance text not null check (summary_provenance = 'summary'),
  created_at text not null,
  read_at text
) strict;

create index messages_created_at on messages (created_at);

-- Typed audit columns for `call_recorded` and `message_read`: ids and enums only, never text.
alter table audit_log add column subject_id text;
alter table audit_log add column outcome_kind text;
alter table audit_log add column runtime_id text;
alter table audit_log add column model_id text;
