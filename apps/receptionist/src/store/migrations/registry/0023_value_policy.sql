-- The operator's value policy (s21-value-policy, PANT-3403, D117): every approved revision of the install's
-- value policy, append-only, and the outcome it decided for each rated item. Outcomes are install-wide
-- because the operator's calendar limits are: one operator, whichever receptionist the item came in on.
-- Both hold ids, enums, numbers and fixed codes only, never guest text.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table value_policy_revisions (
  revision integer primary key check (revision >= 1),
  policy_json text not null,
  approval_id text not null,
  created_at integer not null
) strict;

create table value_outcomes (
  slug text not null,
  item_kind text not null check (item_kind in ('booking', 'thread')),
  channel_id text not null,
  item_id text not null,
  rating_version integer not null,
  policy_revision integer not null,
  score integer not null,
  outcome text not null check (outcome in ('operator', 'together', 'assistant', 'decline_hold')),
  decided_by text not null,
  over_limit integer not null check (over_limit in (0, 1)),
  waits integer not null check (waits in (0, 1)),
  pair_json text,
  notes_json text not null,
  -- The local day and the Monday of the week the call is on, in the policy's zone; null for a thread.
  day text,
  week text,
  decided_at integer not null,
  primary key (slug, item_kind, channel_id, item_id)
) strict;

create index value_outcomes_day on value_outcomes (day);
create index value_outcomes_week on value_outcomes (week);
