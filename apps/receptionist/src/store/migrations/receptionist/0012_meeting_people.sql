-- Who else is expected in a meeting, and who the meeting service said was speaking
-- (j3-meeting-screening, meetings plan 4.4, 4.9).
--
-- `other_attendees` is a count and `operator_attends` a flag: no guest's address is stored. Both are
-- null and 0 for a meeting joined by hand, where nobody knows.
-- `call_turns.speaker` is the meeting service's own label of who spoke: text from outside, kept for the
-- operator, never identity and never given to a model. Null for every turn without one.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table meetings add column other_attendees integer;
alter table meetings add column operator_attends integer not null default 0;
alter table call_turns add column speaker text;
