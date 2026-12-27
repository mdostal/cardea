-- PANT-3654: what the missed-call check of each number needs. `connected_at` is when the number was given to Cardea
-- (ms), so a call the phone company lists from before then is never shown as missed; null for a number from before
-- this migration, which is checked from its first check on. `missed_checked_at` is the end of the last check of the
-- phone company's list (ms). `fallback_url` is the https address the phone company uses when Cardea cannot be
-- reached; null for none.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table phone_lines add column connected_at integer;
alter table phone_lines add column missed_checked_at integer;
alter table phone_lines add column fallback_url text check (fallback_url is null or fallback_url like 'https://%');
