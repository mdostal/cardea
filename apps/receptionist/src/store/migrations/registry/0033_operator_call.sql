-- PANT-3665: the operator's own phone, the update agents leave for a call, and the calls placed to it. A call here
-- is in no receptionist's file, so no caller's card, search, score or memory can find it.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table operator_phone (
  one integer primary key check (one = 1),
  -- Rung by a status call. Only the right code, keyed on a call to `pending`, puts a number here.
  number text,
  confirmed_at integer,
  pending text,
  -- The role that holds the call; null picks the inside role, else the receptionist with the line.
  role text,
  agents integer not null default 1 check (agents in (0, 1)),
  -- Calls in a row that ended on wrong codes; at two, nothing is rung until a signed-in person allows it.
  bad_calls integer not null default 0,
  locked integer not null default 0 check (locked in (0, 1))
) strict;

create table operator_update (
  one integer primary key check (one = 1),
  body text not null,
  set_at integer not null,
  set_by text not null
) strict;

create table operator_calls (
  id text primary key,
  purpose text not null check (purpose in ('confirm', 'status')),
  asked_by text not null check (asked_by in ('person', 'agent')),
  state text not null,
  -- Written before the phone company is asked, so a crash never leads to a second call.
  placed_at integer not null,
  answered_at integer,
  ended_at integer,
  machine integer not null default 0 check (machine in (0, 1)),
  lines text not null default '[]',
  follow_ups text not null default '[]'
) strict;
create index operator_calls_placed on operator_calls (placed_at);
