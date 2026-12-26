-- Every phone number of the install (PANT-3521). The account is the receptionist whose phone company account holds the
-- number and its signing keys; the target answers it, and only that changes on a move. No target: it was let go.
-- Numbers 0029 and 0030 are left to work in flight.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table phone_lines (
  number text primary key,
  account_id text not null references receptionists(id) on delete cascade,
  target_id text references receptionists(id) on delete set null,
  carrier text not null,
  channel text not null,
  provider_id text not null,
  route text not null unique,
  label text not null default '',
  assistant text,
  allowed text not null default '[]',
  bound integer not null default 0 check (bound in (0, 1)),
  problem text,
  last_call integer
) strict;
