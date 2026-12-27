-- PANT-3657: the greetings an assistant picks from as it answers, one row per assistant slug, derived ones included.
-- In a table of its own, so nothing that rewrites the assistant's row can drop them. `greetings_json` holds the lines,
-- each with its kind and switch, and the kinds that are switched off; an assistant with no row says today's line.
-- Numbered 0034 to leave 0033 to the operator call in flight.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table assistant_greetings (
  slug text primary key,
  greetings_json text not null,
  updated_at integer not null
) strict;
