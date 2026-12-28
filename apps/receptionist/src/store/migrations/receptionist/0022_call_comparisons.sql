-- Queue and result share a row. Never put the other recorder's text in call turns or memory.
create table call_comparisons (
  call_id text primary key references calls(id) on delete cascade,
  source text not null,
  state text not null default 'waiting' check(state in ('waiting','compared','no_match','failed')),
  result text,
  last_failed integer not null default 0
) strict;
create index comparisons_waiting on call_comparisons(state) where state = 'waiting';
