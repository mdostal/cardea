-- PANT-4311 (s45-order): the ways into a meeting that are live now, of every receptionist of the install, so that two are
-- never in one meeting at once: not two ways, not two receptionists, not two running copies of Cardea on the same data.
-- A row is written before a way starts and goes when the holder is out, which may be long after its meeting is over. Until
-- then the holder renews `seen_at`; a holder that has not done so for a while is gone, and its row is taken over.
-- `start_id` is a random word of the running program, never its host or its process number.
-- `meeting_way_rooms` are the rooms it is in: a keyed hash of the service and the meeting's own number there. No link, no
-- number, no title.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_ways_live (
  holder text primary key,
  receptionist_id text not null references receptionists (id) on delete cascade,
  meeting_id text not null,
  way text not null,
  start_id text not null,
  seen_at text not null
) strict;
create index meeting_ways_live_meeting on meeting_ways_live (meeting_id);

create table meeting_way_rooms (
  holder text not null references meeting_ways_live (holder) on delete cascade,
  room text not null,
  primary key (holder, room)
) strict, without rowid;
create index meeting_way_rooms_room on meeting_way_rooms (room);
