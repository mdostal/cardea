-- When each transcript line was said (s7-turn-times, PANT-3310).
--
-- `call_turns.at_ms` is the line's offset in milliseconds from the start of the call: when the voice
-- runtime or the meeting capture handed the line over, or when a text channel's message arrived.
-- Null for every turn of a call stored before this column, which then shows no time.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table call_turns add column at_ms integer check (at_ms is null or at_ms >= 0);
