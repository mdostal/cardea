-- PANT-3758: a meeting from one of the operator's own calendars that they pressed "Send" for. `calendar` is the
-- id of the calendar it was read from, so that a later move or cancellation there is followed; null when the
-- receptionist was invited and never sent. `withdrawn` is 1 once the operator took it back: the meeting then
-- stays out, whatever a calendar says, until they send for it again. A calendar's other events are never stored.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_sent_for (
  meeting_id text primary key references meetings (id) on delete cascade,
  calendar text,
  withdrawn integer not null default 0 check (withdrawn in (0, 1)),
  updated_at text not null
) strict;
