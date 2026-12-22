-- Local capture (PANT-2762, D97): the operator hears a meeting from their own machine, with no bot in the
-- room. `meeting_captures` holds one row per start: the notice the operator gave before any audio was
-- opened, and how and why it stopped. An objection or a removal on a meeting is kept here, and stops
-- every later start of room audio on it. `meeting_capture_segments` holds what was transcribed: `speaker`
-- is `operator` for the microphone and `unknown` for a remote speaker nobody is sure of; `name` and
-- `text` are outside text (D42), stored as text, never logged. Deleting the meeting deletes both.
create table meeting_captures (
  id text primary key,
  meeting_id text not null references meetings (id) on delete cascade,
  tracks text not null check (tracks in ('room_and_mic', 'mic')),
  source text not null,
  notice text check (notice in ('chat', 'aloud')),
  notice_at text,
  started_at text not null,
  stopped_at text,
  stop_reason text check (stop_reason in ('done', 'objection', 'removed', 'source_ended', 'service_stopped')),
  audio_kept integer not null check (audio_kept in (0, 1)),
  created_at text not null,
  check (tracks = 'mic' or (notice is not null and notice_at is not null and notice_at <= started_at))
) strict;

create index meeting_captures_meeting on meeting_captures (meeting_id, started_at);

create table meeting_capture_segments (
  id text primary key,
  capture_id text not null references meeting_captures (id) on delete cascade,
  meeting_id text not null references meetings (id) on delete cascade,
  seq integer not null,
  track text not null check (track in ('room', 'mic')),
  speaker text not null check (speaker in ('operator', 'unknown', 'named')),
  name text,
  at text not null,
  text text not null,
  unique (capture_id, seq)
) strict;

create index meeting_capture_segments_meeting on meeting_capture_segments (meeting_id, at);
