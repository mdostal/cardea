-- The operator's answers to value outcomes (s21-suggest-confirm, PANT-3404, D117): each outcome the policy
-- decides for a rated item becomes one suggestion. Under the default setting an assistant outcome that does
-- not wait is assigned at once (`auto`); an operator or together outcome, an item that waits, and every
-- outcome under the "every assignment waits for me" setting stay `pending` until the operator confirms,
-- changes or drops it. A newer suggestion for the same item supersedes an older pending one; an answered
-- one stays as the record of what was assigned. Ids, enums, numbers and fixed codes only, never guest text.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table value_suggestions (
  id text primary key,
  slug text not null,
  item_kind text not null check (item_kind in ('booking', 'thread')),
  channel_id text not null,
  item_id text not null,
  -- The rating's request kind, for the counts per kind (s21-autonomy-ladder).
  request_kind text not null,
  rating_version integer not null,
  policy_revision integer not null,
  score integer not null,
  proposed text not null check (proposed in ('operator', 'together', 'assistant', 'decline_hold')),
  proposed_pair_json text,
  waits integer not null check (waits in (0, 1)),
  state text not null check (state in ('pending', 'auto', 'confirmed', 'changed', 'dropped', 'superseded')),
  -- What was assigned: the proposal when confirmed or auto, the operator's choice when changed.
  assigned text check (assigned in ('operator', 'together', 'assistant', 'decline_hold')),
  assigned_pair_json text,
  created_at integer not null,
  answered_at integer
) strict;

create index value_suggestions_item on value_suggestions (slug, item_kind, channel_id, item_id, created_at);
create index value_suggestions_state on value_suggestions (slug, state, created_at);
