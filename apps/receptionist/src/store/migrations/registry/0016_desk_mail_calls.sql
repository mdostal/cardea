-- Shared mail and incoming calls through the install desk (S13.20, PANT-3243, D103).
-- Forward-only: never edit this file after it ships; add the next number instead.

-- A desk connection may now be a shared mailbox or the install's call line as well as LinkedIn. SQLite
-- cannot change a check constraint in place, so the table is rebuilt. Items reference it, so the rows go
-- through a keep table and back into the rebuilt one under its own name; inserting them again settles the
-- foreign keys the drop left open before this transaction commits.
pragma defer_foreign_keys = on;
create table desk_connections_keep (
  connection_id text primary key,
  provider text not null,
  account text not null,
  generation integer not null,
  state text not null,
  created_at integer not null,
  updated_at integer not null
) strict;
insert into desk_connections_keep select connection_id, provider, account, generation, state, created_at, updated_at from desk_connections;
drop table desk_connections;
create table desk_connections (
  connection_id text primary key,
  provider text not null check (provider in ('linkedin', 'mail', 'call')),
  account text not null,
  generation integer not null check (generation >= 1),
  state text not null check (state in ('active', 'drained')),
  created_at integer not null,
  updated_at integer not null
) strict;
insert into desk_connections select connection_id, provider, account, generation, state, created_at, updated_at from desk_connections_keep;
drop table desk_connections_keep;
create unique index desk_connections_one_lease on desk_connections (provider) where state = 'active';

-- Who answers a call item: set once, by whichever of the decision or its time limit gets there first, and
-- never changed after. Null for mail and LinkedIn items.
alter table desk_items add column answer text;

-- One mail cursor per connection and mailbox. It is moved in the same transaction that stores the page's
-- receipts, and only forward within one UIDVALIDITY; a new UIDVALIDITY starts a new epoch.
create table desk_cursors (
  connection_id text not null references desk_connections (connection_id),
  mailbox text not null,
  uid_validity text not null,
  next_uid integer not null check (next_uid >= 1),
  updated_at integer not null,
  primary key (connection_id, mailbox)
) strict;
