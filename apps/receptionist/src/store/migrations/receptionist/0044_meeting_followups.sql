-- The follow-up packet of a meeting (PANT-2767): one row per reviewed person, keyed by the stable `person`
-- of their `meeting_contacts` row. `offer`, `need` and `draft` are derived from what people said and typed:
-- data, never instructions (D42), and never logged. `draft` is a suggested line for the outreach product to
-- pick up (D55); Cardea never sends it. Derived data expires with its sources: deleting the meeting, the
-- person's review row, or the chat line or labelled turn a quote came from deletes the row.
create table meeting_followups (
  meeting_id text not null references meetings (id) on delete cascade,
  person text not null,
  fit integer not null check (fit >= 0),
  segments text not null check (json_valid(segments)),
  offer text check (offer is null or json_valid(offer)),
  need text check (need is null or json_valid(need)),
  draft text,
  built_at text not null,
  primary key (meeting_id, person)
) strict;

create trigger forget_followup_contact after delete on meeting_contacts
begin
  delete from meeting_followups where meeting_id = old.meeting_id and person = old.person;
end;

create trigger forget_followup_chat after delete on meeting_chat
begin
  delete from meeting_followups where meeting_id = old.meeting_id
    and (offer ->> 'message' = old.id or need ->> 'message' = old.id);
end;

create trigger forget_followup_turn after delete on call_turns
when old.speaker is not null
begin
  delete from meeting_followups where meeting_id = (select meeting_id from calls where id = old.call_id)
    and (offer ->> 'message' = old.call_id || ':' || old.idx or need ->> 'message' = old.call_id || ':' || old.idx);
end;
