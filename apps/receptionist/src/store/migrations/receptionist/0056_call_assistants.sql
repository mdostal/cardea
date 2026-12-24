-- Which assistant answered each call, and how it was picked (PANT-3359, D108): `default`, `requested` (named
-- by the line, invitation or desk rule), `mix` (picked by weight) or `returning` (the assistant a person met
-- before). Null on calls from before assistants were recorded.
-- assistant_picks: the assistant a person was last given from this role's mix, so they meet it again. `open`
-- is 1 from the pick until the call it was made for is recorded, so every read in one call gets the same one.
-- The contact id is a salted hash, never a number or an address. Numbered 0056 to leave 0054 and 0055 to the
-- meeting assistants and booking briefs in flight.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column assistant text;
alter table calls add column assistant_from text
  check (assistant_from is null or assistant_from in ('default', 'requested', 'mix', 'returning'));

create table assistant_picks (
  contact_id text primary key,
  assistant text not null,
  picked_at integer not null,
  assistant_from text not null default 'mix' check (assistant_from in ('mix', 'returning')),
  open integer not null default 1 check (open in (0, 1))
) strict;
