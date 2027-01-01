-- The full notes of a meeting on their way to the operator (PANT-4251): one row per meeting, made before
-- anything is sent. sending: in flight, and tried again when the service stopped in the middle; failed: tried
-- again while attempts stay under the cap; sent is final, until more of the meeting's calls have notes than
-- `calls` says. reason is a fixed word, never text from a meeting or a provider.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table note_deliveries (
  meeting_id text primary key references meetings (id) on delete cascade,
  state text not null check (state in ('sending', 'sent', 'failed')),
  attempts integer not null default 0,
  calls integer not null default 0,
  reason text,
  updated_at text not null
) strict;
