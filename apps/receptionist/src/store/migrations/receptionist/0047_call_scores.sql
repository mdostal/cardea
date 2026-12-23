-- The scorecard of a finished call (PANT-3286): one per call; judging again replaces it.
-- `result` holds quotes of the call, so it goes as soon as any of the call's text does (retention, erasure).
create table call_scores (
  call_id text primary key references calls(id) on delete cascade,
  score integer not null check (score between 0 and 100),
  judge_model text not null,
  judged_at text not null,
  result text not null
) strict;

create trigger forget_call_score_turns after delete on call_turns
begin
  delete from call_scores where call_id = old.call_id;
end;

create trigger forget_call_score_events after delete on call_events
begin
  delete from call_scores where call_id = old.call_id;
end;
