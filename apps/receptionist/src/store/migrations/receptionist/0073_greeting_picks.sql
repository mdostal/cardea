-- PANT-3657: the greeting each caller was given last. Written once, as the call is answered, so the line that is
-- spoken, the transcript and the model's copy are the same one; `open` is 1 until a call of that contact is recorded
-- (or six hours). Kept afterwards so the next call does not open with the same words. `line` is the greeting as it was
-- said, `parts_json` the lines of the list it was made of. The contact id is a salted hash, never a number or an
-- address. Erasing the person and the retention of contacts delete the row.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table greeting_picks (
  contact_id text primary key,
  assistant text not null,
  line text not null,
  parts_json text not null,
  picked_at integer not null,
  open integer not null default 1 check (open in (0, 1))
) strict;
