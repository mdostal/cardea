-- Maps pre-D58 per-receptionist contact ids to the install-salted contact id (s8-install-contact-identity).
-- Rows whose contact id could not be re-derived keep their old id and are joined through this table.
create table if not exists old_contact_ids (
  old_contact_id text primary key,
  new_contact_id text not null,
  migrated_at text not null
);
create index if not exists idx_old_contact_ids_new on old_contact_ids (new_contact_id);
