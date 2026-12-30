-- PANT-4312 (s45-after): the meeting service's own transcript, looked for after the meeting. One row for each meeting
-- that has this way: `planned` before it is joined, with a copy of the link, for the meeting's own is deleted when it is
-- over; `waiting` once it is over; then `found`, `not_there` with why, `own_words` when Cardea heard all of it itself, or
-- `objected`. The link goes when it is found, objected to or too late, and is in no backup. `next_at`, `tries` and
-- `until` are written before the service is asked, so a restart asks no sooner and no more often.
-- `meeting_transcript_found` is each transcript that was stored, by the service's own id of it: the same one is stored
-- once. What it said is in the call (`call_id`), and goes with the meeting: see 0097.
-- `stopped`: the recording was stopped at some time in this meeting, by whomever, also when it went on later. What was
-- said then is in no gap and is asked for by nobody, so nothing is fetched for that meeting. Set, too, when a person in it is forgotten: the service still has their words.
-- `until`: a day after the meeting, written in the write that ends it, so that no link is kept longer whatever comes of
-- the looking. `not_after`: the operator took it out then, or it had to go then by what the operator set: nothing that
-- was said later is fetched. It is cleared when it is in again. Another entry for the same room counts as well: the look
-- writes the earlier time here.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_transcripts (
  meeting_id text primary key references meetings (id) on delete cascade,
  link text,
  state text not null check (state in ('planned', 'waiting', 'found', 'not_there', 'own_words', 'objected')),
  reason text,
  asked integer not null default 0 check (asked in (0, 1)),
  stopped integer not null default 0 check (stopped in (0, 1)),
  tries integer not null default 0 check (tries >= 0),
  over_at text,
  next_at text,
  until text,
  not_after text,
  updated_at text not null
) strict;
create index meeting_transcripts_waiting on meeting_transcripts (next_at) where state = 'waiting';

create table meeting_transcript_found (
  meeting_id text not null references meetings (id) on delete cascade,
  adapter_id text not null,
  service_id text not null,
  call_id text not null,
  lines integer not null check (lines >= 0),
  found_at text not null,
  primary key (meeting_id, adapter_id, service_id)
) strict;

create trigger meeting_transcript_due after update of state on meetings when new.state in ('ended', 'failed') begin
  update meeting_transcripts set state = 'waiting', over_at = new.updated_at, updated_at = new.updated_at,
      -- It may well have gone on without Cardea: then its planned end counts, as in transcripts/look.ts (endOf).
      until = strftime('%Y-%m-%dT%H:%M:%fZ', case when new.origin = 'invitation' and new.ends_at > new.updated_at
          and (new.state = 'failed' or new.reason in ('max_minutes', 'silent', 'operator', 'drain', 'lost', 'room_failed', 'cancelled'))
        then new.ends_at else new.updated_at end, '+24 hours'),
      not_after = case when new.reason in ('operator', 'handed_over', 'max_minutes', 'scheduled_end')
        then coalesce(not_after, new.updated_at) else not_after end
    where meeting_id = new.id and state = 'planned';
end;
-- It stayed out because of another entry for the same meeting: what is fetched, if anything, is fetched for that one.
create trigger meeting_transcript_elsewhere after update of state on meetings
  when new.state = 'failed' and new.reason in ('already_there', 'kept_out') begin
  update meeting_transcripts set state = 'not_there', reason = 'another_entry', link = null, next_at = null,
      updated_at = new.updated_at
    where meeting_id = new.id;
end;
-- Written as it is told to go, so it holds when the service is killed before it is out.
create trigger meeting_transcript_not_after after update of leaving on meeting_runs begin
  update meeting_transcripts set not_after = case
      when new.leaving in ('operator', 'handed_over', 'max_minutes', 'scheduled_end') then coalesce(not_after, new.updated_at)
      when new.leaving is null then null else not_after end
    where meeting_id = new.meeting_id and state = 'planned';
end;
create trigger meeting_transcript_stopped after update of silenced on meeting_runs when new.silenced is not null begin
  update meeting_transcripts set stopped = 1 where meeting_id = new.meeting_id;
end;
create trigger meeting_transcript_objected after insert on meeting_objections begin
  update meeting_transcripts set state = 'objected', reason = null, link = null, next_at = null, updated_at = new.at
    where meeting_id = new.meeting_id and state <> 'found';
end;
