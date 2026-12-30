-- PANT-4250 (s42-sound): the sound of a meeting, kept on this computer. `sound_id` names the one recording of a
-- running meeting and `sound_began_at` the time its file begins at, so that a dropped connection or a killed service
-- goes on with the same file. `audio_end_ms` is set when the sound of a call stopped before its transcript did: the
-- offset from the call's start, in ms. Null when it did not, or is not known.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table meeting_runs add column sound_id text;
alter table meeting_runs add column sound_began_at text;
alter table calls add column audio_end_ms integer check (audio_end_ms is null or audio_end_ms >= 0);
