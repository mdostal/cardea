-- Add 'removing' to receptionists.state and typed tombstone columns to system_audit (M5-11).
-- Forward-only: never edit this file after it ships; add the next number instead.
-- route_bindings references receptionists(id), so we preserve and re-attach it across the rebuild.

create table route_bindings_copy (
  route_id text primary key,
  receptionist_id text not null,
  adapter_id text not null,
  created_at text not null
) strict;

insert into route_bindings_copy (route_id, receptionist_id, adapter_id, created_at)
select route_id, receptionist_id, adapter_id, created_at from route_bindings;

drop table route_bindings;

create table receptionists_new (
  id text primary key,
  slug text not null unique,
  brand text not null,
  blurb text not null,
  state text not null default 'ready' check (state in ('ready', 'blocked', 'removing')),
  last_error text,
  created_at text not null
) strict;

insert into receptionists_new (id, slug, brand, blurb, state, last_error, created_at)
select id, slug, brand, blurb, state, last_error, created_at from receptionists;

drop table receptionists;

alter table receptionists_new rename to receptionists;

create table route_bindings (
  route_id text primary key,
  receptionist_id text not null references receptionists (id),
  adapter_id text not null,
  created_at text not null,
  unique (receptionist_id, adapter_id)
) strict;

insert into route_bindings (route_id, receptionist_id, adapter_id, created_at)
select route_id, receptionist_id, adapter_id, created_at from route_bindings_copy;

drop table route_bindings_copy;

-- Typed tombstone columns for receptionist_removed rows in system_audit.
alter table system_audit add column receptionist_slug text;
alter table system_audit add column removed_calls integer;
alter table system_audit add column removed_messages integer;
alter table system_audit add column removed_turns integer;
alter table system_audit add column removed_events integer;
