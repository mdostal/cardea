-- PANT-4339: what is being sent to whom right now, by any receptionist of the install, so that two never write to one
-- person at the same moment, and a send whose end is unknown counts as sent (D180, D181).
-- It holds derived ids, channel, time and state. Never words, a title, a name or an address.
-- state: claimed (up to `until`, then free), handed (the service was called), sent, unknown.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table outgoing_sends (
  send_id text primary key,
  receptionist_id text not null references receptionists (id) on delete cascade,
  channel_id text not null,
  purpose text not null,
  message_ref text not null,
  state text not null check (state in ('claimed', 'handed', 'sent', 'unknown')),
  at text not null,
  until text not null
) strict;
create index outgoing_sends_state on outgoing_sends (state, at);

create table outgoing_send_people (
  send_id text not null references outgoing_sends (send_id) on delete cascade,
  contact_id text not null,
  primary key (send_id, contact_id)
) strict, without rowid;
create index outgoing_send_people_contact on outgoing_send_people (contact_id);
