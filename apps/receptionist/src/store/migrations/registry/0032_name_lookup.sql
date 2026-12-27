-- PANT-3641: whether the phone company looks up the registered name (CNAM) of each caller to this number. Off unless
-- the operator turned it on with numbers.name_lookup; the phone company bills every call while it is on.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table phone_lines add column name_lookup integer not null default 0 check (name_lookup in (0, 1));
