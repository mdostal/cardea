-- One receptionist's own file, receptionists/<slug>/cardea.db.
-- Forward-only: never edit this file after it ships; add 0002_*.sql instead.

create table meta (
  key text primary key,
  value text not null
) strict;

create table profile (
  singleton integer primary key check (singleton = 1),
  brand text not null,
  blurb text not null,
  created_at text not null
) strict;

create table audit_log (
  id text primary key,
  kind text not null,
  actor text not null,
  at text not null,
  receptionist_id text not null
) strict;

create table schema_migrations (
  version text primary key,
  name text not null,
  applied_at text not null
) strict;
