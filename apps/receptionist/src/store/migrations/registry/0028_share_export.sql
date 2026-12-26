-- Exporting an approved share (s23-export, PANT-3500, docs/plan.md section 5.1 of cardea-s23-improve-for-others).
--   share_config.repository  the public repository a prefilled issue link is made for, as owner/name. No default:
--                            null until a person sets it (D41, D110). Without it an export writes the file only.
--   share_audit              recreated so its action may also be 'exported' or 'repository'. An export row holds the
--                            share id, kinds, hash and surface; a repository row holds the surface only. Still no
--                            column for any text, folder or address.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table share_config add column repository text;

create table share_audit_next (
  id integer primary key autoincrement,
  at integer not null,
  action text not null check (
    action in ('on', 'off', 'prepared', 'approved', 'edited', 'dropped', 'exported', 'repository')
  ),
  share_id text,
  kinds text,
  hash text,
  via text not null,
  approval_id text
) strict;

insert into share_audit_next (id, at, action, share_id, kinds, hash, via, approval_id)
  select id, at, action, share_id, kinds, hash, via, approval_id from share_audit;

drop table share_audit;

alter table share_audit_next rename to share_audit;
