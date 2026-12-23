-- The improvement loop (PANT-3316, D106): every change it applied as one version, and the changes it kept that wait
-- for a person to agree. Values are JSON of the settings they change: operator-side text the loop drafted, never
-- the words of a call. A version is undone by putting `before_json` back; a proposal is accepted, or goes stale
-- when the setting changed since it was drafted.
create table improve_versions (
  id text primary key,
  seq integer not null unique,
  call_id text,
  created_at text not null,
  -- JSON objects keyed by setting key; a key missing from before_json was not set.
  before_json text not null,
  after_json text not null,
  undone_at text
) strict;

create table improve_proposals (
  id text primary key,
  call_id text,
  created_at text not null,
  setting_key text not null,
  kind text not null,
  before_json text,
  after_json text not null,
  why text not null,
  area text not null,
  from_score integer not null check (from_score between 0 and 100),
  to_score integer not null check (to_score between 0 and 100),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'stale')),
  decided_at text,
  version_id text references improve_versions(id)
) strict;

create index improve_proposals_pending on improve_proposals (status, created_at);
