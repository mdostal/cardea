-- What the operator UI calls each receptionist (PANT-3519): one install often runs several receptionists for the same
-- business, and the business name alone cannot tell them apart.
--   label  the operator's own name for it, shown to the operator only. Callers never hear it and it never goes to a
--          model. Null shows the name made from who answers and its job.
--   job    the ready-made role it was set up as (assistants/model.ts ROLE_TEMPLATES), written by setup. Null for one
--          made before this file: its job is read from the end of its short name, when that names one.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table receptionist_names (
  receptionist_id text primary key references receptionists (id) on delete cascade,
  label text,
  job text,
  updated_at integer not null
) strict;
