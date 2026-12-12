-- The registry, instance.db: one row per receptionist and the install-level audit.
-- Forward-only: never edit this file after it ships; add 0002_*.sql instead.

create table meta (
  key text primary key,
  value text not null
) strict;

create table receptionists (
  id text primary key,
  slug text not null unique,
  brand text not null,
  blurb text not null,
  state text not null default 'ready' check (state in ('ready', 'blocked')),
  last_error text,
  created_at text not null
) strict;

create table system_audit (
  id text primary key,
  kind text not null,
  at text not null,
  receptionist_id text
) strict;

create table schema_migrations (
  version text primary key,
  name text not null,
  applied_at text not null
) strict;
