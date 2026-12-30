-- PANT-4301: listen only, take part or run the meeting, and what is missing when nobody was heard.
-- `meeting_stance` is the choice made on one meeting (`meetings.stance`): how Cardea is there, and whether it answers
-- its name while it only listens. A null column takes the calendar's choice, then the receptionist's. Deleting the
-- meeting deletes the row.
-- `meeting_runs.listened`: it only listened at some time in this meeting, and so stays by those leave rules to the end,
-- also after a restart.
-- `call_gaps` takes a third reason, `not_heard`: Cardea was in the meeting and no word reached it. SQLite cannot
-- change a check in place, so the table is written again with the same rows.
-- Forward-only: never edit this file after it ships; add the next number instead. (0086 to 0089 are kept for others.)
create table meeting_stance (
  meeting_id text primary key references meetings (id) on delete cascade,
  stance text check (stance in ('auto', 'host', 'meeting', 'screen', 'notes')),
  answer_to_name integer check (answer_to_name in (0, 1)),
  updated_at text not null
) strict;

alter table meeting_runs add column listened integer not null default 0 check (listened in (0, 1));

create table call_gaps_next (
  call_id text not null references calls (id) on delete cascade,
  idx integer not null check (idx >= 0),
  from_ms integer not null check (from_ms >= 0),
  to_ms integer check (to_ms >= from_ms),
  why text not null check (why in ('connection', 'restart', 'not_heard')),
  primary key (call_id, idx)
) strict;
insert into call_gaps_next (call_id, idx, from_ms, to_ms, why) select call_id, idx, from_ms, to_ms, why from call_gaps;
drop table call_gaps;
alter table call_gaps_next rename to call_gaps;

-- The same choice for the meetings of one of the operator's own calendars, by the calendar's id.
create table calendar_stance (
  calendar text primary key,
  stance text check (stance in ('auto', 'host', 'meeting', 'screen', 'notes')),
  answer_to_name integer check (answer_to_name in (0, 1)),
  updated_at text not null
) strict;
