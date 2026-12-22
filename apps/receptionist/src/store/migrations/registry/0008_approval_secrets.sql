-- D41: a protected value given with a request that waits for approval (a calendar link chosen in the
-- browser). It is kept here, never in `approvals.input_json`, and deleted when the approval is decided
-- or expires, so a refused or expired request leaves no trace of it.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table approval_secrets (
  approval_id text not null references approvals(id) on delete cascade,
  field text not null,
  value text not null,
  primary key (approval_id, field)
) strict;
