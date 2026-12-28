-- Recording playback (PANT-3311, s7-recording-playback): how long after the call started its first
-- carrier recording began, in milliseconds, so a transcript line can be played at its place in the audio.
-- Null for a call without audio and for every call written before this.
alter table calls add column audio_lead_ms integer check (audio_lead_ms is null or audio_lead_ms >= 0);
