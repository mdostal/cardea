-- The operator's "worth it" mark on a rated item (s21-value-feedback, PANT-3407, D106): one mark per item,
-- with the outcome, number, kind and revision it had when marked, so a pattern over enough marks can propose
-- a value policy change for a person to accept. Ids, enums and numbers only, never guest text.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table value_feedback (
  slug text not null,
  item_kind text not null check (item_kind in ('booking', 'thread')),
  channel_id text not null,
  item_id text not null,
  worth_it integer not null check (worth_it in (0, 1)),
  outcome text not null check (outcome in ('operator', 'together', 'assistant', 'decline_hold')),
  score integer not null,
  kind text not null,
  -- Where the item came from and its event type, for the per-kind rules: fixed values, never guest text.
  source text not null check (source in ('booking', 'mail', 'linkedin')),
  event_type text not null,
  rating_version integer not null,
  policy_revision integer not null,
  marked_at integer not null,
  primary key (slug, item_kind, channel_id, item_id)
) strict;
