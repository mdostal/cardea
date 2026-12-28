-- The operator can start recording again on a live call (ui-recording-toggle, D26), and the carrier then
-- makes another recording. `audio_recording_id` (0006) stays the first one; the others of the same call
-- are a JSON list of ids here, null when there is none. Ids only, never audio or an address.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column more_audio_recording_ids text;
