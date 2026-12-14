-- Which finished calls were handed to the memory's search of earlier conversations (M6-03). A call
-- without a row is handed over at the next start, so calls from before this version, and one that was
-- cut short, are added once. Ids only, never text; a row goes with its call when the person is erased.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table conversation_index (
  call_id text primary key references calls (id) on delete cascade
) strict;
