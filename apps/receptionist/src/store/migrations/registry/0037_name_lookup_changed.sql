-- PANT-4168: when Cardea found the registered-name lookup changed at the phone company, not here (ms). Cardea takes
-- over what the company has and the page says so; null when the last change was made in Cardea.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table phone_lines add column name_lookup_changed_at integer;
