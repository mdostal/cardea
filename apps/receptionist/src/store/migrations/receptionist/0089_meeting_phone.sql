-- PANT-4256 (s45-dial-in): a meeting joined by its phone number. `meeting_phone` holds, for a
-- meeting that would take the last call the phone account holds, when the operator was told and when they said yes. `meeting_phone_calls` holds the phone company's ids of the
-- calls into a running meeting: a service that was killed ends them by id before it dials again. The rows go when the
-- run is over. An id is no phone number; neither table holds one.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_phone (
  meeting_id text primary key references meetings (id) on delete cascade,
  told_at text,
  last_call_at text
) strict;
create table meeting_phone_calls (
  call_id text primary key,
  meeting_id text not null references meetings (id) on delete cascade,
  placed_at text not null
) strict;
create index meeting_phone_calls_by_meeting on meeting_phone_calls (meeting_id);
