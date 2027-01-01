-- PANT-4524: a running meeting in which the assistant was told to be quiet: `rest` for the rest of the meeting, `now`
-- until `quiet_until`; `quiet_by`: on the operator's page or by a voice in the room. Kept so that a return or a restart
-- finds it quiet still. `lifted_at`, `lifted_sign`: a voice in the room lifted it, and how sure it was that this was the
-- operator. `sent_on`: somebody who may not tell it that was told so once.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table meeting_runs add column quiet text check (quiet in ('rest', 'now'));
alter table meeting_runs add column quiet_until text;
alter table meeting_runs add column quiet_by text check (quiet_by in ('page', 'voice'));
alter table meeting_runs add column lifted_at text;
alter table meeting_runs add column lifted_sign text check (lifted_sign in ('confirmed', 'likely'));
alter table meeting_runs add column sent_on integer not null default 0 check (sent_on in (0, 1));
