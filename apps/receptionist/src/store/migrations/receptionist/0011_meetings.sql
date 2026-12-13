-- Meetings and how each one ended up (j3-meetings-store-policy-ops, meetings plan 4.7, 4.10). One
-- receptionist's own file holds only its own meetings (D10).
--
-- One row is one occurrence: an event uid and the start it was first given, so every date of a series
-- has its own state and its own approval. `title`, `organiser` and `event_uid` were written by whoever
-- sent the invitation: they are data, and the operations return the first two only as marked untrusted
-- fields and the third not at all (D41).
--
-- The way in (a link, or a number and digits) is in `meeting_targets` and nowhere else. Nothing here is
-- encrypted at rest, so a target is deleted as soon as its meeting ends or will not be joined, and the
-- copy a backup makes holds none.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table meetings (
  id text primary key,
  origin text not null check (origin in ('invitation', 'operator')),
  event_uid text not null,
  original_start text not null,
  sequence integer not null,
  starts_at text not null,
  ends_at text not null,
  state text not null check (state in
    ('held', 'scheduled', 'declined', 'joining', 'in_meeting', 'ended', 'missed', 'cancelled', 'skipped', 'failed')),
  reason text,
  platform text not null check (platform in ('zoom', 'google_meet', 'teams', 'webex', 'unknown')),
  way_in text not null check (way_in in ('link', 'dial_in', 'both', 'none')),
  joiner_id text,
  organiser text,
  title text,
  created_at text not null,
  updated_at text not null,
  unique (event_uid, original_start)
) strict;

create index meetings_starts_at on meetings (starts_at);
create index meetings_organiser on meetings (organiser);

create table meeting_states (
  meeting_id text not null references meetings (id) on delete cascade,
  idx integer not null,
  state text not null,
  reason text,
  at text not null,
  primary key (meeting_id, idx)
) strict;

create table meeting_targets (
  meeting_id text primary key references meetings (id) on delete cascade,
  link text,
  e164 text,
  digits text
) strict;

-- The meeting a conversation was held in and why the receptionist left it; null for every other call.
alter table calls add column meeting_id text;
alter table calls add column leave_reason text;
