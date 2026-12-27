-- PANT-3654: a phone caller who got nobody and left no word is a missed call (`src/calls/missed.ts`).
-- `missed` is its kind: `forward_failed` (put through, nobody took it, no message), `silent` (hung up before a
-- word), `busy` (the line answered busy, no conversation ran) or `unseen` (the phone company lists a call Cardea
-- never saw). Null for every other call. `carrier_call_id` is the phone company's id of an unseen call, so a
-- call read from its list is stored once however often the list is read; null for every other call.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column missed text check (missed in ('forward_failed', 'silent', 'busy', 'unseen'));
alter table calls add column carrier_call_id text;
create unique index calls_carrier_call_id on calls (carrier_call_id) where carrier_call_id is not null;
