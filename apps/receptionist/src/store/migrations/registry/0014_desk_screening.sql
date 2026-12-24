-- The desk's cautious screener and its one safe hand-off (S13.18, PANT-3241, D103).
-- Forward-only: never edit this file after it ships; add the next number instead.
-- desk_item_events references desk_items(id), so it is copied aside and rebuilt after desk_items.

create table desk_item_events_copy (
  seq integer primary key,
  item_id text not null,
  type text not null,
  actor text not null,
  reason text,
  data_json text not null,
  at integer not null
) strict;

insert into desk_item_events_copy (seq, item_id, type, actor, reason, data_json, at)
select seq, item_id, type, actor, reason, data_json, at from desk_item_events;

drop table desk_item_events;

-- New states: `screening` (a suspected item sits with a cautious screener) and `quarantined` (the operator's
-- own check confirmed a scam). New columns: the screener that took the item, how many hand-offs it had
-- (at most one), how many clarifications arrived, the screening outcome, the drafted question and the
-- sender notice, and when the question was drafted (for the timeout).
create table desk_items_new (
  id text primary key,
  connection_id text not null references desk_connections (connection_id),
  generation integer not null,
  dedupe_key text not null,
  source text not null,
  thread_key text not null,
  revision integer not null,
  state text not null check (state in ('received', 'assigned', 'screening', 'delivered', 'held', 'quarantined')),
  rule text,
  destination text,
  category text,
  class text,
  verdict text,
  sender_flags_json text not null default '[]',
  hold_reason text,
  reply_id text,
  staged_json text,
  lease_until integer,
  received_at integer not null,
  updated_at integer not null,
  screener text,
  handoffs integer not null default 0 check (handoffs between 0 and 1),
  clarifications integer not null default 0,
  outcome text check (outcome is null or outcome in ('scam', 'unsure', 'vetted_real')),
  question_id text,
  notice_id text,
  asked_at integer,
  unique (connection_id, dedupe_key)
) strict;

insert into desk_items_new (id, connection_id, generation, dedupe_key, source, thread_key, revision, state, rule,
  destination, category, class, verdict, sender_flags_json, hold_reason, reply_id, staged_json, lease_until,
  received_at, updated_at)
select id, connection_id, generation, dedupe_key, source, thread_key, revision, state, rule, destination, category,
  class, verdict, sender_flags_json, hold_reason, reply_id, staged_json, lease_until, received_at, updated_at
from desk_items;

drop table desk_items;

alter table desk_items_new rename to desk_items;

create index desk_items_thread on desk_items (connection_id, thread_key, received_at);

-- The screener is an actor of its own, next to the router and the operator.
create table desk_item_events (
  seq integer primary key autoincrement,
  item_id text not null references desk_items (id),
  type text not null,
  actor text not null check (actor in ('router', 'screener', 'operator')),
  reason text,
  data_json text not null,
  at integer not null
) strict;

insert into desk_item_events (seq, item_id, type, actor, reason, data_json, at)
select seq, item_id, type, actor, reason, data_json, at from desk_item_events_copy;

drop table desk_item_events_copy;

create index desk_item_events_item on desk_item_events (item_id, seq);
