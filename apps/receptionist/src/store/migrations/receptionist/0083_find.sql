-- Finding what was said (PANT-4255, s42-find): every kept transcript line, and every line of the notes, folded to plain
-- lower-case words so that accents and capitals do not matter, with a full-text index over three-letter pieces so that
-- parts of words are found. Everything here is derived: the words that are shown are read from where they are stored.
--
-- `source` says where a line comes from: `turn` (idx is the turn), `note` (a line of the notes), `action` (idx is the
-- item) or `own` (ref is the id of the operator's own note). It has no fixed list, so a later kind needs no new table.
--
-- Words go in by a background job, from `find_queue`. They leave by triggers, in the transaction that deletes or
-- replaces what they were made of, whoever does it: forgetting a person, a passed period, a deleted conversation. The
-- pieces of a deleted line may stay in the index's own pages until it is merged; `find_state.dirty` asks for that.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table find_lines (
  id integer primary key,
  call_id text not null references calls (id) on delete cascade,
  source text not null,
  idx integer not null default 0,
  ref text not null default '',
  body text not null,
  unique (call_id, source, idx, ref)
) strict;
create index find_lines_own on find_lines (ref) where ref <> '';

create virtual table find_fts using fts5(
  body, content = 'find_lines', content_rowid = 'id', tokenize = 'trigram', detail = 'none'
);

-- Conversations with something that is not in the index yet.
create table find_queue (
  call_id text primary key references calls (id) on delete cascade
) strict;

create table find_state (
  singleton integer primary key check (singleton = 1),
  dirty integer not null default 0 check (dirty in (0, 1))
) strict;
insert into find_state (singleton) values (1);

create trigger find_line_added after insert on find_lines begin
  insert into find_fts (rowid, body) values (new.id, new.body);
end;
create trigger find_line_removed after delete on find_lines begin
  insert into find_fts (find_fts, rowid, body) values ('delete', old.id, old.body);
  update find_state set dirty = 1 where dirty = 0;
end;

create trigger find_turn_added after insert on call_turns begin
  insert into find_queue (call_id) values (new.call_id) on conflict do nothing;
end;
create trigger find_turn_changed after update of text on call_turns begin
  delete from find_lines where call_id = old.call_id and source = 'turn' and idx = old.idx;
  insert into find_queue (call_id) values (new.call_id) on conflict do nothing;
end;
create trigger find_turn_removed after delete on call_turns begin
  delete from find_lines where call_id = old.call_id and source = 'turn' and idx = old.idx;
end;

create trigger find_notes_changed after update of result on call_notes begin
  delete from find_lines where call_id = old.call_id and source = 'note';
  insert into find_queue (call_id) values (new.call_id) on conflict do nothing;
end;
create trigger find_notes_removed after delete on call_notes begin
  delete from find_lines where call_id = old.call_id and source = 'note';
end;

create trigger find_action_added after insert on call_action_items begin
  insert into find_queue (call_id) values (new.call_id) on conflict do nothing;
end;
create trigger find_action_changed after update of text on call_action_items begin
  delete from find_lines where call_id = old.call_id and source = 'action' and idx = old.idx;
  insert into find_queue (call_id) values (new.call_id) on conflict do nothing;
end;
create trigger find_action_removed after delete on call_action_items begin
  delete from find_lines where call_id = old.call_id and source = 'action' and idx = old.idx;
end;

create trigger find_own_added after insert on screen_notes begin
  insert into find_queue (call_id) select id from calls where meeting_id = new.meeting_id on conflict do nothing;
end;
create trigger find_own_changed after update of text on screen_notes begin
  delete from find_lines where source = 'own' and ref <> '' and ref = old.id;
  insert into find_queue (call_id) select id from calls where meeting_id = new.meeting_id on conflict do nothing;
end;
create trigger find_own_removed after delete on screen_notes begin
  delete from find_lines where source = 'own' and ref <> '' and ref = old.id;
end;

-- A meeting's call is linked to its meeting after it is written.
create trigger find_meeting_linked after update of meeting_id on calls when new.meeting_id is not null begin
  insert into find_queue (call_id) values (new.id) on conflict do nothing;
end;

-- What was stored before this: only its ids are put down here, so the start does not wait for the words.
insert into find_queue (call_id)
  select id from calls c where exists (select 1 from call_turns t where t.call_id = c.id)
    or exists (select 1 from call_notes n where n.call_id = c.id and n.state = 'written')
    or exists (select 1 from screen_notes s where s.meeting_id = c.meeting_id);
