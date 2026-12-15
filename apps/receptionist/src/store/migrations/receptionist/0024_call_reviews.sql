-- Operator reviews of finished calls and meetings (s7-call-review, D63).
-- One review per call; updating a review replaces its rating, note and tags.
create table call_reviews (
  call_id text primary key references calls(id) on delete cascade,
  rating text not null check (rating in ('good', 'needs_work')),
  note text not null default '',
  tags_json text not null default '[]',
  reviewed_at text not null,
  updated_at text not null
) strict;

create index call_reviews_rating_at on call_reviews(rating, reviewed_at desc);
