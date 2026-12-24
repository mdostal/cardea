-- The assistant one meeting's invitation names (PANT-3337, D108), set by the operator; never read from the
-- invitation's own text. It must be one the receptionist's role allows, checked when it is stored and again
-- when the meeting is joined. No row: the role's default answers. Deleting the meeting deletes it.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table meeting_assistants (
  meeting_id text primary key references meetings (id) on delete cascade,
  assistant text not null,
  set_at text not null
) strict;
