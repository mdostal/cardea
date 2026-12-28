-- "Improve for others" (s23-setting-and-approval, PANT-3499, docs/plan.md sections 4.1 to 4.3 of
-- cardea-s23-improve-for-others). Install-wide, in instance.db.
--   share_config  the setting share.improve_for_others, off by default. Switching it on is applied only from a
--                 person's confirmation at the terminal or an approval a person gave (D41, D110).
--   shares        one row per share: its id (the file's random share_id), the receptionist it came from, its
--                 state, the exact bytes of the lesson file and their sha256, the kinds and the candidates it
--                 came from. A dropped share keeps only its candidates, so they are not prepared again.
--   share_audit   each change: the action, the share id, the kinds, the hash and the surface. There is no
--                 column for any text; the audit never holds a lesson.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table share_config (
  id integer primary key check (id = 1),
  improve_for_others integer not null default 0 check (improve_for_others in (0, 1)),
  changed_at integer not null,
  approval_id text
) strict;

create table shares (
  id text primary key check (length(id) = 16),
  receptionist text not null,
  state text not null check (state in ('waiting', 'approved', 'dropped')),
  body text,
  hash text check (hash is null or length(hash) = 64),
  kinds text not null,
  sources_json text not null,
  created_at integer not null,
  decided_at integer,
  check ((state = 'dropped') = (body is null)),
  check ((body is null) = (hash is null))
) strict;

create table share_audit (
  id integer primary key autoincrement,
  at integer not null,
  action text not null check (action in ('on', 'off', 'prepared', 'approved', 'edited', 'dropped')),
  share_id text,
  kinds text,
  hash text,
  via text not null,
  approval_id text
) strict;
