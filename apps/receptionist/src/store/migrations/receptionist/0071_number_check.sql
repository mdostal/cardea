-- PANT-3622: what the phone network said about the calling number (STIR/SHAKEN), as the call's phone channel
-- read it from a signature-checked request. Null for a call off the phone or written before this was kept.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column number_check text
  check (number_check is null or number_check in ('verified', 'not_verified', 'unchecked'));
