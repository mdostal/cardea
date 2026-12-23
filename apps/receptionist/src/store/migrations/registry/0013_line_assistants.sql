-- The assistant a receptionist's line names (PANT-3337, D108): calls that come in on the receptionist's number
-- are answered by this assistant instead of the role's default. It must be one the role allows, checked when
-- it is stored and again on every call. No row: the role's default answers.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table line_assistants (
  receptionist_id text primary key,
  assistant text not null,
  updated_at integer not null
) strict;
