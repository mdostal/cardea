-- PANT-3747 (D157): who rang which line, for the operator. `caller_number` is the caller's number in E.164 as the
-- phone company sent it: outside data, shown only with `read_sensitive`, deleted with the transcript and with the
-- person. `number_withheld` is 1 when no readable number came with the call, 0 when one did. `line_id` is the id
-- (`phone_lines.line_id` in instance.db) of the line that was dialled: random, never the number, and it stays when
-- the number moves to another receptionist. All three are null off the phone and for a call from before.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column caller_number text;
alter table calls add column number_withheld integer check (number_withheld in (0, 1));
alter table calls add column line_id text;
create index calls_line on calls (line_id, ended_at) where line_id is not null;
-- A list across receptionists asks for the message and the booking of each call, over every call when it searches.
create index messages_call_id on messages (call_id) where call_id is not null;
create index booking_requests_contact on booking_requests (contact_id, created_at) where contact_id is not null;
