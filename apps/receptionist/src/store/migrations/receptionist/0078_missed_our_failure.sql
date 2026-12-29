-- PANT-4160: a call that ended because something of ours broke is a missed call of its own kind, `our_failure`
-- (`src/calls/missed.ts`). The check on `calls.missed` (0075) cannot be changed in place, so the column is made anew.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column missed_kind text
  check (missed_kind in ('forward_failed', 'silent', 'busy', 'unseen', 'our_failure'));
update calls set missed_kind = missed where missed is not null;
alter table calls drop column missed;
alter table calls rename column missed_kind to missed;
