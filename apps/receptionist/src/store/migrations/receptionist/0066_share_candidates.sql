-- Candidates of "improve for others" (s23-candidates). A version of the improvement loop keeps what it was kept
-- for: the area it raised, the score before and the score in the replay. A version applied before this, or by
-- hand, has none and is never a candidate.
alter table improve_versions add column area text;
alter table improve_versions add column from_score integer check (from_score between 0 and 100);
alter table improve_versions add column to_score integer check (to_score between 0 and 100);

-- A person's own score per scorecard area of a reviewed call: a JSON object of area to a whole number from 0 to
-- 100, empty when the person gave none. Numbers only, never text.
alter table call_reviews add column areas_json text not null default '{}';
