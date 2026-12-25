-- The autonomy ladder of value assignments (s21-autonomy-ladder, PANT-3405, D117): per receptionist and
-- request kind (or `*` for every kind of that receptionist), how far Cardea assigns on its own.
--   suggest          every assignment waits for the operator
--   assistant_calls  the default (D117): an assistant call assigns itself, an operator call waits
--   assign_and_tell  an operator or together call is assigned at once too, with a notice; the operator can
--                    still change or drop it until the call starts
-- A thin rating, a call over a limit or in a block, and a scam hold wait (or hold) at every level. A raise is
-- applied only from an approval a person gave at the terminal or, signed in, in the browser (D41, D110);
-- `approval_id` names it. Lowering is written directly. Ids, enums and numbers only.
-- `told` on a suggestion marks one assigned at once under `assign_and_tell`: it came with a notice.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table value_autonomy (
  slug text not null,
  request_kind text not null,
  level text not null check (level in ('suggest', 'assistant_calls', 'assign_and_tell')),
  changed_at integer not null,
  approval_id text,
  primary key (slug, request_kind)
) strict;

alter table value_suggestions add column told integer not null default 0 check (told in (0, 1));
