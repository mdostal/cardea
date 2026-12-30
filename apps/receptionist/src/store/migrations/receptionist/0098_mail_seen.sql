-- PANT-4341: what a search of the operator's own mailbox found of the mail with one person, by address. The check
-- before sending reads it beside `message_record`, so mail the operator wrote by hand counts as well. It is a look and
-- no archive: each search replaces what it found before, and everything goes a day after it was read, when the
-- connection stops, and with the person (`contacts forget`).
-- `ref` and `thread_id` are named as in `message_record`, never as the service names them. `words` is the service's own
-- short preview. `mail` names the mail itself, the same whichever connection found it.
create table mail_seen (
  channel_id text not null,
  contact_id text not null,
  ref text not null,
  mail text not null,
  thread_id text not null,
  direction text not null check (direction in ('heard', 'left')),
  at text not null,
  words text,
  primary key (channel_id, contact_id, ref)
);
create index mail_seen_contact on mail_seen (contact_id, at);
-- When the mail with an address was last searched, also when there was none. `unclear`: something there could not be read.
create table mail_looks (
  channel_id text not null,
  contact_id text not null,
  at text not null,
  unclear integer not null default 0,
  primary key (channel_id, contact_id)
);
-- Which kind of address a tie names; null for one from before this. Mail with somebody whose mail address is known by
-- its id alone cannot be searched, and that has to be said.
alter table address_ties add column kind text;
-- Which mail in the mailbox a reply became, as `mail_seen.mail` names it: so Cardea's own mail is never taken for one the
-- operator wrote. Null for one whose end is unknown.
alter table held_replies add column mail_ref text;
create index held_replies_mail_ref on held_replies (mail_ref) where mail_ref is not null;
-- Forward-only: never edit this file after it ships; add the next number instead.
