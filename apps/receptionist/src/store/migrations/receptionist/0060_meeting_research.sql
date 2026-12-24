-- One meeting's override of the role's research settings (PANT-3342), set by the operator through
-- `meetings.research`; never read from the invitation's own text. A null column is the role's own value.
-- No row: the role's settings answer. Deleting the meeting deletes it.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table meeting_research (
  meeting_id text primary key references meetings (id) on delete cascade,
  in_calls text check (in_calls in ('off', 'when_hosting', 'always')),
  depth text check (depth in ('basic', 'deep')),
  drive integer check (drive in (0, 1)),
  set_at text not null
) strict;
