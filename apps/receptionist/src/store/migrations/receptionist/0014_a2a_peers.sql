-- Other agents that may talk to this receptionist (c4-a2a-exposure, channels plan 4.6).
--
-- A peer is made by an operation a person approved; its token is made and shown once by a command at a
-- terminal, and only the hash is here. `token_hash` is null for a peer that has no token: a new one,
-- one whose token was rotated, and a removed one. A removed peer's row stays, so an audit row that
-- names it still means something, and it can never get a token again.
-- `audit_log.method` is what a peer's request asked for, in closed words.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table a2a_peers (
  id text primary key,
  label text not null,
  token_hash text unique,
  created_at text not null,
  rotated_at text,
  removed_at text,
  check (removed_at is null or token_hash is null)
) strict;

alter table audit_log add column method text;
