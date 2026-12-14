-- Which finished calls still have to update their caller's card, and which did (M6-02). A row is
-- written with its call, so a call whose update was cut short is found again at the next start, and it
-- goes with its call when the person is erased. Ids and states only, never text.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table card_updates (
  call_id text primary key references calls (id) on delete cascade,
  -- waiting: to do. done: on the card. failed: the retry failed too. expired: its transcript was deleted.
  state text not null check (state in ('waiting', 'done', 'failed', 'expired')),
  attempts integer not null default 0
) strict;

create index card_updates_state on card_updates (state);
