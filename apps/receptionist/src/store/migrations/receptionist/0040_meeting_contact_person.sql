-- The person a meeting contact row stands for (PANT-2884). The row id rotates on every edit and refill
-- so an old confirmation cannot approve changed data; `person` stays, so the proposal the row put in the
-- contacts outbox is the same proposal after an edit. Rows from before keep their id as their person.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table meeting_contacts add column person text;
update meeting_contacts set person = id where person is null;
