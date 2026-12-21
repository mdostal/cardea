-- The contacts outbox (PANT-2881, D81, D41): every proposal to a contact book waits here for the
-- operator unless `contacts_sink.auto_send` is on. One row is one person from one conversation.
-- `idempotency_key` is the sink's own key (`cardea:<install>:<kind>:<ref>:<contact>`), so the same
-- conversation offered twice is one row and a retry of a send reaches the sink as the same record.
-- `proposal_json` holds the ContactProposal as built: what the other party said stays in its
-- `untrusted` half. `last_error` is a short fixed code or a Cardea-written sentence, never sink text.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table contacts_outbox (
  id text primary key,
  receptionist_id text not null,
  state text not null check (state in ('waiting', 'sent', 'dropped', 'failed')),
  idempotency_key text not null,
  source_kind text not null,
  source_ref text not null,
  contact_id text not null check (length(contact_id) = 27 and substr(contact_id, 1, 3) = 'ct_'),
  proposal_json text not null,
  attempts integer not null default 0,
  last_error text,
  sink_adapter text,
  sink_record text,
  sink_status text,
  created_at text not null,
  updated_at text not null,
  sent_at text,
  dropped_at text,
  unique (receptionist_id, idempotency_key)
) strict;

create index idx_contacts_outbox_open on contacts_outbox (receptionist_id, state, created_at);
create index idx_contacts_outbox_contact on contacts_outbox (contact_id);
