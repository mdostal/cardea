-- Cover for me (s19). A meeting the operator gave its own cover setting has a row in `meeting_cover`: the
-- mode (notes or cover) and N, the whole minutes it waits for the operator, each null to follow the role.
-- Any other meeting follows its role's `meetings.cover` settings. It holds no word of the meeting.
-- Deleting the meeting deletes the row. (0054 to 0056 are taken by other open pull requests.)
create table meeting_cover (
  meeting_id text primary key references meetings (id) on delete cascade,
  mode text check (mode in ('notes', 'cover')),
  after_minutes integer check (after_minutes between 1 and 30),
  set_at text not null
) strict;
