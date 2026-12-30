-- PANT-4248: which receptionist takes notes in one of the operator's own meetings, so that two with the same switch
-- never both go. `meeting_key` is a digest of the event or of its link and start: it says nothing about the meeting.
-- `left_out` is 1 once the operator said "Not this one": then no receptionist goes. A row is deleted after `ends_at`.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_note_claims (
  meeting_key text primary key,
  receptionist_id text not null references receptionists (id) on delete cascade,
  left_out integer not null default 0 check (left_out in (0, 1)),
  ends_at text not null
) strict;
