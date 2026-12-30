-- PANT-4312 (s45-after): lines of a call that Cardea did not hear itself. `call_turns.source` is the adapter whose
-- transcript a line is from, null for Cardea's own. They come after the call's own lines by `idx` and belong where
-- `at_ms` says. A call on the channel `channel.transcript` has no other lines. Deleting the meeting deletes what was
-- fetched for it, wherever it is; the notes of a call that keeps lines of its own are written again from those.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table call_turns add column source text;
create trigger forget_fetched_lines before delete on meetings begin
  update call_notes set state = 'waiting', result = null, failures = 0 where call_id in
    (select t.call_id from call_turns t join calls c on c.id = t.call_id where c.meeting_id = old.id and t.source is not null);
  delete from call_action_items where call_id in
    (select t.call_id from call_turns t join calls c on c.id = t.call_id where c.meeting_id = old.id and t.source is not null);
  delete from call_turns where source is not null and call_id in (select id from calls where meeting_id = old.id);
  delete from calls where meeting_id = old.id and channel_id = 'channel.transcript';
end;
