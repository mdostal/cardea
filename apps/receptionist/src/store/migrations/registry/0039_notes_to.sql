-- Where the full notes of a meeting go (PANT-4251): one row per install, none while nothing was chosen.
-- destination_json names a receptionist and one of its connections, as the daily brief's does (0021), never an
-- address; null once turned off. since is when notes were last turned on: a meeting that was over before is
-- not sent.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table notes_to_config (
  id integer primary key check (id = 1),
  destination_json text,
  since text not null,
  updated_at text not null
) strict;
