-- Migration 0079 (PANT-3807): a held reply Cardea would send in the owner's name can need an approval in Human Review first
-- (`src/replies/review.ts`). `review_state` says where that stands: null when no approval is asked for it (the
-- setting was off when it was looked at), `unavailable` (Human Review could not be reached or is not set up:
-- nothing is sent), `refused` (Human Review would not take the request), `asked` (waiting for a person),
-- `denied`, `expired`, `cancelled`, `stale` (a new message arrived before it was asked), `thread_changed` (a new
-- message arrived before the approval was used), `used` (the approval was used once), `done` (the result went
-- back). `review_request_id`/`review_request_hash` name the request and its exact version; `review_text_hash` is
-- the hash of the text it was asked for, so one changed character asks again; `review_thread_state` is the
-- conversation state it was asked with. `review_outcome` is what happened when it was sent: `sent`, `failed` or
-- `unknown`; `review_note` a fixed line on why (never the other party's text).
-- `thread_heard` counts the messages heard in each thread and keeps the last one's reference, so a new message
-- changes the thread state an approval was given for, on every text channel, across restarts.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table held_replies add column review_state text check (review_state in (
  'unavailable', 'refused', 'asked', 'denied', 'expired', 'cancelled', 'stale', 'thread_changed', 'used', 'done'
));
alter table held_replies add column review_request_id text;
alter table held_replies add column review_request_hash text;
alter table held_replies add column review_text_hash text;
alter table held_replies add column review_thread_state text;
alter table held_replies add column review_outcome text check (review_outcome in ('sent', 'failed', 'unknown'));
alter table held_replies add column review_note text;
alter table held_replies add column review_at text;

create table thread_heard (
  channel_id text not null,
  thread_id text not null,
  message_ref text not null,
  heard integer not null default 1,
  at text not null,
  primary key (channel_id, thread_id)
) strict;
