-- Networking mode (PANT-2766). A meeting the operator chose to attend as a networking event has a row in
-- `meeting_networking`; any other meeting is in the standard mode. `meeting_intro` holds one row per room
-- of such a meeting in which the room was invited to introduce itself: the row is written before the intro
-- is asked for or posted, so it is posted at most once per room, also across a rejoin. It holds the room's
-- number and what happened, never a word of the meeting. Deleting the meeting deletes both.
create table meeting_networking (
  meeting_id text primary key references meetings (id) on delete cascade,
  set_at text not null
) strict;

create table meeting_intro (
  meeting_id text not null references meetings (id) on delete cascade,
  room integer not null check (room >= 0),
  outcome text not null check (outcome in ('invited', 'asked', 'posted', 'declined', 'lapsed', 'failed', 'skipped')),
  at text not null,
  primary key (meeting_id, room)
) strict;
