-- What the operator said a conversation was, and whether it is put away (PANT-4926): `calls.label` marks one `real`,
-- `test` or `spam`, and `calls.archive` takes it out of the list of conversations without deleting anything. A call
-- row is written once at its end, so this sits beside it. No row, or a null label, is a conversation nobody marked.
-- A `test` counts as the operator's own test and a `spam` as spam, whatever channel it came in on; `real` changes
-- nothing of where it is listed. The row goes with its call, however the call is deleted.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table call_labels (
  call_id text primary key,
  label text check (label in ('real', 'test', 'spam')),
  archived_at text,
  updated_at text not null
) strict;

create index call_labels_archived on call_labels (archived_at) where archived_at is not null;

create trigger call_labels_follow_call after delete on calls
begin
  delete from call_labels where call_id = old.id;
end;
