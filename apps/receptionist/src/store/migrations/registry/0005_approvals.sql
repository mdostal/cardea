-- Pending approvals for safety-critical operations (F6b, D41) and typed approval audit columns.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table approvals (
  id text primary key,
  operation text not null,
  receptionist_slug text,
  input_json text not null,
  input_hash text not null,
  summary text not null,
  surface text not null check (surface in ('cli', 'api', 'mcp')),
  created_at integer not null,
  expires_at integer not null,
  status text not null check (status in ('pending', 'applied', 'expired', 'refused'))
) strict;

create unique index approvals_pending_dedup
  on approvals (operation, input_hash)
  where status = 'pending';

-- Set only on approval_requested, approval_applied and approval_refused rows: typed fields only.
alter table system_audit add column operation text;
alter table system_audit add column approval_id text;
alter table system_audit add column requesting_surface text;
alter table system_audit add column approver text;
