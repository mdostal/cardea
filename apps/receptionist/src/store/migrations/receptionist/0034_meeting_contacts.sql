-- A review decision does not modify the address book. Derived data expires with its sources.
create table meeting_contacts (
  id text primary key,
  meeting_id text not null references meetings(id) on delete cascade,
  state text not null check (state in ('draft','approved','rejected')),
  evidence text not null check (json_valid(evidence)),
  edited integer not null default 0
) strict;
create index meeting_contacts_by_meeting on meeting_contacts(meeting_id);

-- A transcript can be erased earlier than the meeting.
create trigger forget_meeting_contact after delete on call_turns
when old.speaker is not null
begin
  delete from meeting_contacts where meeting_id = (select meeting_id from calls where id = old.call_id)
    and exists (select 1 from json_each(evidence)
      where value ->> 'source' = 'transcript' and value ->> 'message' = old.call_id || ':' || old.idx);
end;
