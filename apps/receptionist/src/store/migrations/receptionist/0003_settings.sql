-- The settings of one receptionist (R0.15): the settings document, the revision a running service
-- compares, the key-value table adapters store in, and the typed audit columns of a settings change.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table settings (
  singleton integer primary key check (singleton = 1),
  document text not null,
  updated_at text not null
) strict;

-- The storage of adapters that ask for it. The shape is fixed here; the code over it comes later.
CREATE TABLE adapter_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Bumped in the transaction of every settings change; 0 means no settings were stored yet.
insert into meta (key, value) values ('settings_revision', '0') on conflict (key) do nothing;

-- Set only on settings_changed and adapter_changed rows; every one is an id or a closed value
-- checked by the audit writer. No setting value other than the listed ones is ever written.
alter table audit_log add column setting_key text;
alter table audit_log add column from_value text;
alter table audit_log add column to_value text;
alter table audit_log add column surface text;
alter table audit_log add column os_user text;
alter table audit_log add column confirmed_via text;
alter table audit_log add column seeded integer;
