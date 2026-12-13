-- Recording (s1-recording-minimum, D26, D42). A call says how it was recorded: `audio` when the
-- carrier recorded it, `transcript_only` otherwise; null for a call written before this migration.
-- `audio_recording_id` is the carrier's id of the audio recording, never the audio or an address.
-- `audit_log.reason` is set only on `recording_state_changed` rows: `caller_request` or `operator`.
-- Those rows reuse `session_id`, `from_value`, `to_value` and `surface`; none of them holds text.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table calls add column recording_mode text check (recording_mode in ('audio', 'transcript_only'));
alter table calls add column audio_recording_id text;
alter table audit_log add column reason text;
