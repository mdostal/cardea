-- PANT-4248: a meeting this receptionist takes notes in because the operator organised or accepted it and switched
-- "Take notes in my meetings" on for `calendar`. `claims` are the names (digests) it is known by among the assistants
-- of the install, as a JSON list. `uncovered_at` is since when nobody goes to it, because of another meeting at that
-- time or the daily number, and `told_at` when the operator was told. A meeting that is not one of theirs is never stored.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table meeting_notes_for (
  meeting_id text primary key references meetings (id) on delete cascade,
  calendar text not null,
  claims text not null check (json_valid(claims)),
  uncovered_at text,
  told_at text,
  updated_at text not null
) strict;
