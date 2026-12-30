-- PANT-4311 (s45-order): a meeting has several ways in, tried in order and never two at once. `meeting_objections` is a
-- person's no, kept with the meeting for as long as the meeting is: after it no way goes in, nothing is captured and no
-- transcript is fetched, also not after a restart. It is written by the triggers below, in the write that stores what
-- happened, so a service that is killed right after still knows. The way that is live now is in the registry
-- (0044), for the whole install.
-- `meeting_way_tries` is what came of each way, closed words only. Deleting the meeting deletes all of it.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_objections (
  meeting_id text primary key references meetings (id) on delete cascade,
  why text not null check (why in ('refused', 'removed', 'asked_to_leave', 'stop_recording', 'notetaker', 'right_withdrawn')),
  at text not null
) strict;

-- Which room a meeting is in, as a keyed hash (rooms.ts), so that two entries for one room are known as such when their
-- links are gone already. It outlives the link and goes with the meeting.
create table meeting_rooms (
  meeting_id text not null references meetings (id) on delete cascade,
  room text not null,
  primary key (meeting_id, room)
) strict, without rowid;
create index meeting_rooms_room on meeting_rooms (room);

-- The people there were told that the sound is recorded, by whichever way in. A way that records sound after one that
-- could not says so first, also after a restart.
alter table meeting_runs add column told_sound integer not null default 0 check (told_sound in (0, 1));

create table meeting_way_tries (
  meeting_id text not null references meetings (id) on delete cascade,
  idx integer not null check (idx >= 0),
  way text not null,
  came text not null,
  at text not null,
  primary key (meeting_id, idx)
) strict;

-- `no_way_in`: every way that goes in by itself failed, and recording on this computer is next in the order: it only
-- asks. SQLite cannot change a check, so the table is rebuilt with the same rows.
create table meeting_fallbacks_next (
  meeting_id text primary key references meetings (id) on delete cascade,
  signal text not null check (
    signal in ('not_admitted', 'removed', 'ended_early', 'dropped', 'no_way_in', 'notetaker_removed', 'notetaker_not_admitted', 'notetaker_not_invited', 'reported_removed', 'reported_not_invited')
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

-- `not_admitted`, `locked`: somebody refused it at the door. A wait that only ran out has a word of its own since now,
-- and what was stored before counts as refused, as it did.
create trigger meeting_refused after update of state, reason on meetings
  when new.state in ('ended', 'failed') and new.reason in ('not_admitted', 'locked', 'removed', 'asked_to_leave') begin
  insert into meeting_objections (meeting_id, why, at)
    values (new.id, case when new.reason in ('not_admitted', 'locked') then 'refused' else new.reason end, new.updated_at)
    on conflict (meeting_id) do nothing;
end;
create trigger meeting_stop_asked after update of silenced on meeting_runs when new.silenced = 'caller' begin
  insert into meeting_objections (meeting_id, why, at) values (new.meeting_id, 'stop_recording', new.updated_at)
    on conflict (meeting_id) do nothing;
end;
-- It was sent away and said goodbye, and something else ended the meeting before it was out: the service was killed, or
-- the operator took it out in the same moment. Somebody's "wait" clears `leaving`, and then it is no no.
create trigger meeting_sent_away before delete on meeting_runs when old.leaving in ('asked_to_leave', 'removed') begin
  insert into meeting_objections (meeting_id, why, at)
    select old.meeting_id, old.leaving, old.updated_at from meetings where id = old.meeting_id
    on conflict (meeting_id) do nothing;
end;
create trigger meeting_capture_objected after update of stop_reason on meeting_captures
  when new.stop_reason in ('objection', 'removed') begin
  insert into meeting_objections (meeting_id, why, at)
    values (new.meeting_id, case new.stop_reason when 'removed' then 'removed' else 'stop_recording' end,
      coalesce(new.stopped_at, new.started_at))
    on conflict (meeting_id) do nothing;
end;
-- The other note-taker was removed or kept out: a no to notes. `not_admitted` and `removed` are Cardea's own, above.
create trigger meeting_notetaker_objected after insert on meeting_fallbacks
  when new.signal in ('notetaker_removed', 'notetaker_not_admitted', 'reported_removed') begin
  insert into meeting_objections (meeting_id, why, at) values (new.meeting_id, 'notetaker', new.offered_at)
    on conflict (meeting_id) do nothing;
end;
create trigger meeting_notetaker_objected_later after update of objection on meeting_fallbacks
  when new.objection = 1 and old.objection = 0 begin
  insert into meeting_objections (meeting_id, why, at) values (new.meeting_id, 'notetaker', new.offered_at)
    on conflict (meeting_id) do nothing;
end;

insert into meeting_objections (meeting_id, why, at)
  select id, case when reason in ('not_admitted', 'locked') then 'refused' else reason end, updated_at from meetings
    where state in ('ended', 'failed') and reason in ('not_admitted', 'locked', 'removed', 'asked_to_leave');
insert into meeting_objections (meeting_id, why, at)
  select meeting_id, 'stop_recording', updated_at from meeting_runs where silenced = 'caller'
    on conflict (meeting_id) do nothing;
insert into meeting_objections (meeting_id, why, at)
  select meeting_id, case stop_reason when 'removed' then 'removed' else 'stop_recording' end, started_at
    from meeting_captures where stop_reason in ('objection', 'removed')
    on conflict (meeting_id) do nothing;
insert into meeting_objections (meeting_id, why, at)
  select meeting_id, 'notetaker', offered_at from meeting_fallbacks
    where signal in ('notetaker_removed', 'notetaker_not_admitted', 'reported_removed')
    on conflict (meeting_id) do nothing;
