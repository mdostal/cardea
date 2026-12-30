-- PANT-4339: what had been heard when a reply was written, so one that waited does not go out on top of a newer
-- message, and whether its words may be kept.
-- `record_seq` is the last row of `message_record` at that moment; `keep_words` is what the recording policy said then.
-- Both are null for a reply from before this version: it is then judged by the time it was written.
-- `parts_left`: a long answer goes out in parts, and when one of them was stopped the rest is held. That many parts of
-- the same answer left before it, so the rest may follow them; any other reply may not.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table held_replies add column record_seq integer;
alter table held_replies add column keep_words integer check (keep_words in (0, 1));
alter table held_replies add column parts_left integer not null default 0 check (parts_left >= 0);
