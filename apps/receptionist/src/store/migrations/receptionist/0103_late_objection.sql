-- PANT-4313 (s45-meet-after): somebody's no may be written down after the service's transcript was fetched (a note-taker
-- that is reported as removed days later). What was fetched for that meeting goes then, as when the meeting is deleted
-- (0097), and nothing more is looked for. Cardea's own words stay as they are, and notes that were made of both are
-- written again from those alone; the old ones hold what has to go, so they go at once.
-- Forward-only: never edit this file after it ships; add the next number instead.
create trigger forget_fetched_after_objection after insert on meeting_objections
  when exists (select 1 from meeting_transcript_found where meeting_id = new.meeting_id) begin
  update call_notes set state = 'waiting', result = null, failures = 0 where call_id in
    (select t.call_id from call_turns t join calls c on c.id = t.call_id where c.meeting_id = new.meeting_id and t.source is not null);
  delete from call_action_items where call_id in
    (select t.call_id from call_turns t join calls c on c.id = t.call_id where c.meeting_id = new.meeting_id and t.source is not null);
  delete from call_turns where source is not null and call_id in (select id from calls where meeting_id = new.meeting_id);
  delete from calls where meeting_id = new.meeting_id and channel_id = 'channel.transcript';
  delete from meeting_transcript_found where meeting_id = new.meeting_id;
  update meeting_transcripts set state = 'objected', reason = null, link = null, next_at = null, updated_at = new.at
    where meeting_id = new.meeting_id;
end;
