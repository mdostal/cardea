-- The daily morning brief to the operator (PANT-3340): one per install.
-- Forward-only: never edit this file after it ships; add the next number instead.

-- The one settings row. destination_json is null while the brief is off; it names a receptionist and one of
-- its connections (a mail connection that sends to its own mailbox, or an operator_only channel), never an
-- address. time is the local wall-clock time HH:MM in zone, an IANA time zone name.
create table daily_brief_config (
  id integer primary key check (id = 1),
  destination_json text,
  time text not null,
  zone text not null,
  missed text not null check (missed in ('late', 'skip')),
  empty text not null check (empty in ('send', 'skip')),
  include_text integer not null check (include_text in (0, 1)),
  updated_at text not null
) strict;

-- One row per local day, claimed before anything is sent, so a restart never sends that day again.
-- sending: claimed and in flight (a crash leaves it so, and that day is not sent twice); failed: may be
-- claimed again while attempts stay under the cap; sent and skipped are final.
create table daily_brief_days (
  day text primary key,
  state text not null check (state in ('sending', 'sent', 'skipped', 'failed')),
  reason text,
  attempts integer not null default 0,
  due_at text not null,
  updated_at text not null
) strict;

-- A send the operator asked for on a surface that does not hold the connections (the CLI); the running
-- service sends it on its next tick and deletes the row.
create table daily_brief_requests (
  id integer primary key,
  requested_at text not null
) strict;
