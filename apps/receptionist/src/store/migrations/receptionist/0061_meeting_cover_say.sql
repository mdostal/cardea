-- Cover for me (s19-ask-first). What the operator said ahead of time about one meeting
-- (`meetings.cover.say`): `late` (start without asking once somebody is there) or `wait` (notes only until
-- the operator arrives). One row per meeting; a later word replaces the earlier one. It holds no word of
-- the meeting. Deleting the meeting deletes the row. (0058 to 0060 are taken by other open pull requests.)
create table meeting_cover_say (
  meeting_id text primary key references meetings (id) on delete cascade,
  say text not null check (say in ('late', 'wait')),
  said_at text not null
) strict;
