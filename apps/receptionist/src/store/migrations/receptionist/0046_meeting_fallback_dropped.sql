-- Kick recovery (PANT-2764): a run whose connection dropped and whose one rejoin did not get back in
-- leaves the fallback signal `dropped`. It is not an objection: nobody in the meeting removed it. SQLite
-- cannot change a check, so the table is rebuilt with the same rows.
create table meeting_fallbacks_next (
  meeting_id text primary key references meetings (id) on delete cascade,
  signal text not null check (
    signal in ('not_admitted', 'removed', 'ended_early', 'dropped', 'notetaker_removed', 'notetaker_not_admitted', 'notetaker_not_invited', 'reported_removed', 'reported_not_invited')
  ),
  objection integer not null check (objection in (0, 1)),
  offered_at text not null,
  answer text check (answer in ('voice_notes', 'capture', 'dismissed')),
  answered_at text,
  check ((answer is null) = (answered_at is null))
) strict;
insert into meeting_fallbacks_next (meeting_id, signal, objection, offered_at, answer, answered_at)
  select meeting_id, signal, objection, offered_at, answer, answered_at from meeting_fallbacks;
drop table meeting_fallbacks;
alter table meeting_fallbacks_next rename to meeting_fallbacks;
