-- Install desk rules (S13.16, PANT-3239, D103): every approved revision of the install's routing rules,
-- append-only, and the typed reason a terminal approval was rejected.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table desk_rule_revisions (
  revision integer primary key check (revision >= 1),
  rules_json text not null,
  approval_id text not null,
  created_at integer not null
) strict;

-- Set only on approval_rejected rows: why a terminal approval did not apply (a fixed code, never a value).
alter table system_audit add column rejected_reason text;
