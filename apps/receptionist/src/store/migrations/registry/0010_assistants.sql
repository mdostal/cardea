-- Assistants and roles (PANT-3333, D108): an assistant is who answers (name and manner); a role is what
-- answers (a receptionist, with its audience, knowledge levels, permissions and memory). One assistant list
-- per install, and per role the assistant it uses by default and the others it allows.
-- A receptionist with no role_assistants row keeps its own name and character: an assistant locked to it.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table assistants (
  slug text primary key,
  name text not null,
  personality_json text,
  character_of text,
  created_at integer not null,
  updated_at integer not null
) strict;

create table role_assistants (
  receptionist_id text primary key,
  audience text not null check (audience in ('outside', 'inside')),
  default_assistant text not null,
  allowed_json text not null default '[]',
  updated_at integer not null
) strict;
