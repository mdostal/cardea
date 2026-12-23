-- Shared LinkedIn intake through the install desk (S13.17, PANT-3240, D103).
-- Forward-only: never edit this file after it ships; add the next number instead.

-- The install's enrolled connection per provider (the lease): one active row per provider, so a second
-- enrollment is refused rather than registered twice. `generation` is the fence: it goes up at each
-- enrollment, and every item records the generation it was admitted under. A drained connection keeps its
-- row and its items; only an active one admits arrivals.
create table desk_connections (
  connection_id text primary key,
  provider text not null check (provider in ('linkedin')),
  account text not null,
  generation integer not null check (generation >= 1),
  state text not null check (state in ('active', 'drained')),
  created_at integer not null,
  updated_at integer not null
) strict;
create unique index desk_connections_one_lease on desk_connections (provider) where state = 'active';

-- One row per arrival, deduplicated by connection and stable provider item id (or a manual paste's
-- submission id). `staged_json` holds the current item only, until the destination has it or it is held.
create table desk_items (
  id text primary key,
  connection_id text not null references desk_connections (connection_id),
  generation integer not null,
  dedupe_key text not null,
  source text not null,
  thread_key text not null,
  revision integer not null,
  state text not null check (state in ('received', 'assigned', 'delivered', 'held')),
  rule text,
  destination text,
  category text,
  class text,
  verdict text,
  sender_flags_json text not null default '[]',
  hold_reason text,
  reply_id text,
  staged_json text,
  -- A worker's claim on the item until this time (ms); a crashed worker's claim simply runs out.
  lease_until integer,
  received_at integer not null,
  updated_at integer not null,
  unique (connection_id, dedupe_key)
) strict;
create index desk_items_thread on desk_items (connection_id, thread_key, received_at);

-- Every step of every item, in order: the item history and the desk's event outbox (D47). Ids, enums and
-- fixed reason codes only, never the sender's text.
create table desk_item_events (
  seq integer primary key autoincrement,
  item_id text not null references desk_items (id),
  type text not null,
  actor text not null check (actor in ('router', 'operator')),
  reason text,
  data_json text not null,
  at integer not null
) strict;
create index desk_item_events_item on desk_item_events (item_id, seq);
