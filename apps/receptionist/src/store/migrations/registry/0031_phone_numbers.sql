-- The install's phone numbers (PANT-3521): a receptionist can have several, and one number reaches exactly one
-- receptionist (the primary key). The first number of a receptionist also stays in its own settings, as before;
-- `cardea start` and the next change write the numbers of existing installs here, so none is lost.
--   adapter_id, number_id   the phone company's adapter, and its own id of the number
--   assistant, others_json  who answers this number: the default, and the others that take turns with it when the
--                           role picks by weight. Null: the receptionist's line or role decides, as before.
--   state                   `let_go`: Cardea answers it no more. The phone company may still charge for it.
--   waiting_start           1 while calls reach it only after the next start (a tunnel's address is new then)
--   problem                 why the phone company does not send its calls here yet, in Cardea's own words
-- Numbers 0029 and 0030 are left to work in flight.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table phone_numbers (
  e164 text primary key,
  receptionist_id text not null,
  adapter_id text not null,
  number_id text not null,
  label text,
  assistant text,
  others_json text not null default '[]',
  state text not null default 'in_use' check (state in ('in_use', 'let_go')),
  waiting_start integer not null default 0 check (waiting_start in (0, 1)),
  problem text,
  created_at integer not null,
  updated_at integer not null
) strict;

create index phone_numbers_receptionist on phone_numbers (receptionist_id);
