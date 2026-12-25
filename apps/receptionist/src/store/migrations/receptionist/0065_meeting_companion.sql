-- The internal assistant sitting in (s18-sit-in). A meeting the operator switched it on or off for has a row
-- in `meeting_companion`; a series switched on by a rule on its invitation has a row in
-- `meeting_companion_series`, keyed by the event uid every meeting of the series shares. Any other meeting
-- follows `meetings.companion.sit_in`, which is off unless the operator chose every attended meeting.
-- Neither holds a word of a meeting. Deleting the meeting deletes its row.
create table meeting_companion (
  meeting_id text primary key references meetings (id) on delete cascade,
  companion text not null check (companion in ('on', 'off')),
  set_at text not null
) strict;

create table meeting_companion_series (
  event_uid text primary key,
  set_at text not null
) strict;
