-- How a role picks the assistant of a call (PANT-3359, D108): `default` answers every call with the role's
-- default assistant; `mix` shares the calls between the assistants weighted in mix_json, every one of them on
-- the role's list. mix_json: {"weights": {"<assistant>": 1..100}, "keep_per_contact": true|false}; null with
-- `default`. Numbered 0014 to leave 0013 to the line assistants and desk screening in flight.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table role_assistants add column pick text not null default 'default' check (pick in ('default', 'mix'));
alter table role_assistants add column mix_json text;
