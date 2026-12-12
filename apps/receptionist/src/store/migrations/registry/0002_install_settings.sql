-- The install-level settings (first key: public_base_url) and the typed audit columns of a change.
-- Forward-only: never edit this file after it ships; add 0003_*.sql instead.

create table install_settings (
  key text primary key,
  value text not null,
  updated_at text not null
) strict;

-- Set only on install_setting_changed rows: the key that changed and who changed it, never the value.
alter table system_audit add column setting_key text;
alter table system_audit add column surface text;
alter table system_audit add column os_user text;
