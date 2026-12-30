-- PANT-4247 (s42-nothing-lost): a joined meeting's words are written while it runs, so that a service that is
-- killed loses none of them. `meeting_runs` has a row for each meeting this service is in or walks into: what it is
-- there for, why it is leaving, who said "stop recording", and how often a start walked back in. `meeting_live` is
-- one conversation that is being held, and `meeting_live_lines` its words so far, each with its offset from
-- `started_at` in ms. The write that stores the call deletes them; what is found at a start is written as a call then.
-- `continues` is the call this conversation goes on with (one meeting, one transcript). Words, speakers: outside
-- text, never interpreted here. Deleting the meeting deletes all of it.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_runs (
  meeting_id text primary key references meetings (id) on delete cascade,
  purpose text not null check (purpose in ('conversation', 'notes', 'interview')),
  leaving text,
  silenced text check (silenced in ('caller', 'operator')),
  restarts integer not null default 0 check (restarts >= 0),
  updated_at text not null
) strict;

create table meeting_live (
  call_id text primary key,
  meeting_id text not null references meetings (id) on delete cascade,
  contact_id text not null,
  started_at text not null,
  channel_id text not null,
  runtime_id text not null,
  model_id text not null,
  rules_hash text not null,
  continues text,
  stopped_at_turn integer check (stopped_at_turn >= 0)
) strict;
create index meeting_live_meeting on meeting_live (meeting_id);
create index meeting_live_contact on meeting_live (contact_id);

create table meeting_live_lines (
  call_id text not null references meeting_live (call_id) on delete cascade,
  idx integer not null check (idx >= 0),
  role text not null check (role in ('party', 'assistant', 'operator')),
  text text not null,
  speaker text,
  at_ms integer not null check (at_ms >= 0),
  primary key (call_id, idx)
) strict;
