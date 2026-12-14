-- One contact across channels (c4-contact-identity-linking, channels plan 4.4).
--
-- `contact_links` maps an identity on one channel to the contact it belongs to: one hop, two derived
-- contact ids, never the platform's own id of an account or a phone number. A row is made by an
-- operation a person approved, or by a pairing code proved on both channels.
-- `pairing_codes` holds a hash of each six-digit code, and whose it is. Rows are kept a day, for the
-- limit on how many one identity may ask for. `pairing_attempts` holds who keyed a wrong code and
-- when, for the limits on guessing; kept in the file so a restart does not give new guesses.
-- `audit_log.contact_id` is the contact an alias was linked to or unlinked from.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table contact_links (
  alias_contact_id text primary key,
  contact_id text not null,
  alias_kind text not null,
  linked_by text not null check (linked_by in ('operator', 'pairing')),
  approval_id text,
  created_at text not null,
  check (alias_contact_id <> contact_id)
) strict;
create index contact_links_contact_id_idx on contact_links (contact_id);

create table pairing_codes (
  code_hash text primary key,
  alias_contact_id text not null,
  alias_kind text not null,
  expires_at integer not null,
  used_at integer
) strict;
create index pairing_codes_alias_idx on pairing_codes (alias_contact_id);

create table pairing_attempts (
  contact_id text not null,
  at integer not null
) strict;
create index pairing_attempts_at_idx on pairing_attempts (at);

alter table audit_log add column contact_id text;
