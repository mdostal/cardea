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
-- When the mail with an address was last searched, also when there was none. `unclear`: something there could not be read;
-- when the newest such mail came, or why it cannot be said.
create table mail_looks (
  channel_id text not null,
  contact_id text not null,
  at text not null,
  unclear text,
  primary key (channel_id, contact_id)
);
-- Which kind of address a tie names; null for one from before this. Mail with somebody whose mail address is known by
-- its id alone cannot be searched, and that has to be said.
alter table address_ties add column kind text;
-- Which mail in the mailbox a reply became, as `mail_seen.mail` names it: so Cardea's own mail is never taken for one the
-- operator wrote. Null for one whose end is unknown.
alter table held_replies add column mail_ref text;
create index held_replies_mail_ref on held_replies (mail_ref) where mail_ref is not null;
-- The one address a mail reply goes to, while it waits: whoever says yes to it is shown the mail with that address.
alter table held_replies add column mail_to text;
-- Another value after every change of an address below, so that who belongs to whom (`outgoing/person.ts`) is read again
-- only then, and not for every message.
create table address_stamp (one integer primary key check (one = 1), stamp blob not null) strict;
insert into address_stamp (one, stamp) values (1, randomblob(16));
-- Forward-only: never edit this file after it ships; add the next number instead.
create trigger address_stamp_inbound_threads_new after insert on inbound_threads begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_inbound_threads_changed after update of sender_address on inbound_threads when old.sender_address is not new.sender_address begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_inbound_threads_gone after delete on inbound_threads begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_quarantine_new after insert on quarantine begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_quarantine_changed after update of sender_address on quarantine when old.sender_address is not new.sender_address begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_quarantine_gone after delete on quarantine begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_held_replies_new after insert on held_replies when coalesce(new.mail_to, new.kept_mail) is not null begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_held_replies_changed after update of mail_to, kept_mail on held_replies when old.mail_to is not new.mail_to or old.kept_mail is not new.kept_mail begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_held_replies_gone after delete on held_replies when coalesce(old.mail_to, old.kept_mail) is not null begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_dispatch_items_new after insert on dispatch_items begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_dispatch_items_changed after update of address on dispatch_items when old.address is not new.address begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_dispatch_items_gone after delete on dispatch_items begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_booking_requests_new after insert on booking_requests begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_booking_requests_changed after update of contact_id, attendee_email, attendee_phone on booking_requests when old.contact_id is not new.contact_id or old.attendee_email is not new.attendee_email or old.attendee_phone is not new.attendee_phone begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_booking_requests_gone after delete on booking_requests begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_messages_new after insert on messages when coalesce(new.callback_number, new.note) is not null begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_messages_changed after update of contact_id, callback_number, note on messages when old.contact_id is not new.contact_id or old.callback_number is not new.callback_number or old.note is not new.note begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_messages_gone after delete on messages when coalesce(old.callback_number, old.note) is not null begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_kg_node_keys_new after insert on kg_node_keys when new.kind in ('email', 'phone') begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_kg_node_keys_changed after update of kind, value, node_id on kg_node_keys when old.kind is not new.kind or old.value is not new.value or old.node_id is not new.node_id begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_kg_node_keys_gone after delete on kg_node_keys when old.kind in ('email', 'phone') begin
  update address_stamp set stamp = randomblob(16);
end;
create trigger address_stamp_kg_nodes_changed after update of kind on kg_nodes when old.kind is not new.kind begin
  update address_stamp set stamp = randomblob(16);
end;
