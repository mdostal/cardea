-- The account owns the signing keys. Only the destination changes on a move.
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
  bound integer not null default 0,
  last_call integer
) strict;
