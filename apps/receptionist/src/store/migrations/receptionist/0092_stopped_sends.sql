-- PANT-4339: why a held reply was not sent (or will not be, as things stand), in words for the operator, and the send
-- whose end is not known. A reply with `send_unknown` counts as sent until the operator says it did not go out.
-- `wait_reason` says the same for a call of a dispatch that waits.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table held_replies add column stop_reason text;
alter table held_replies add column send_unknown integer not null default 0 check (send_unknown in (0, 1));
alter table dispatch_items add column wait_reason text;
