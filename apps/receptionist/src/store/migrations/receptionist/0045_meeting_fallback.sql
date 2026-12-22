-- Notetaker fallback (PANT-2763, D97): the offer of local capture once a notetaker is out of a meeting.
-- One row per meeting, written by the first signal, so the operator is told once. `signal` is that first
-- signal; `objection` turns on, and stays on, once any signal was a removal or a refusal at the door, and
-- then no room audio of the meeting is captured. `answer` is what the operator did with the offer: a
-- capture they started, or the offer dismissed. No text from the meeting is kept here. Deleting the
-- meeting deletes the row.
create table meeting_fallbacks (
  meeting_id text primary key references meetings (id) on delete cascade,
  signal text not null check (
    signal in ('not_admitted', 'removed', 'ended_early', 'notetaker_removed', 'notetaker_not_admitted', 'notetaker_not_invited', 'reported_removed', 'reported_not_invited')
  ),
  objection integer not null check (objection in (0, 1)),
  offered_at text not null,
  answer text check (answer in ('voice_notes', 'capture', 'dismissed')),
  answered_at text,
  check ((answer is null) = (answered_at is null))
) strict;
