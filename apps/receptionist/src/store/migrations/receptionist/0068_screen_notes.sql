-- The operator's own notes on the call screen (s24-own-notes, proposed D125). The operator types them during a
-- meeting; they stay with the meeting, so the call record shows them next to the notes by topic. `text` is the
-- operator's own words: read with `read_sensitive`, never handed to a model. Transcript retention removes them
-- by `created_at` and with the meeting's call, erasing a person removes the notes of their meetings and calls,
-- and deleting the meeting deletes them.
create table screen_notes (
  id text primary key,
  meeting_id text not null references meetings (id) on delete cascade,
  text text not null,
  pinned integer not null default 0 check (pinned in (0, 1)),
  created_at text not null,
  edited_at text
) strict;
create index screen_notes_meeting on screen_notes (meeting_id, created_at);
