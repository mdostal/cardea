-- What was heard from a person and what really left to them (s46-record, PANT-4338): one row for each message,
-- call and invitation, written at that moment, so a conversation cut off half way is on record too. A draft that
-- was held, edited or dropped is not in here. `contact_id` is the address itself and not the contact it is linked to,
-- so an unlink changes nothing. `words` is null when they were not kept: recording off, "stop recording", or the
-- period over; the day, the channel and the direction stay.
-- Forward-only: never edit this file after it ships; add the next number instead.
create table message_record (
  seq integer primary key autoincrement,
  contact_id text not null,
  channel_id text not null,
  -- A digest of the thread, and of the message heard: a platform's own ids can be a person's account.
  thread_id text not null default '',
  kind text not null check (kind in ('message', 'call', 'calendar')),
  direction text not null check (direction in ('heard', 'left')),
  -- A digest of the message heard; the send's own id for one that left.
  message_ref text not null,
  session_id text,
  -- What it left for (`reply`, `answer`, ...); null for one heard.
  purpose text,
  at text not null,
  words text,
  unique (channel_id, thread_id, direction, message_ref)
) strict;
create index message_record_contact on message_record (contact_id, at);
create index message_record_thread on message_record (channel_id, thread_id, at);

-- Two addresses that may be one person because they were given together: a mail address said on a call, say. Hashed
-- ids only. A tie can stop a message; it never shares memory and never shows words (bookings are read as they are).
create table address_ties (
  contact_id text not null,
  other_id text not null,
  at text not null,
  primary key (contact_id, other_id)
) strict;
create index address_ties_other on address_ties (other_id);

-- What was said last about recording in one conversation: asked below for every reply, and at every start.
create index audit_log_session on audit_log (session_id, kind, at) where session_id is not null;

-- What was on record before this version, without words where a transcript keeps them already. A text conversation
-- ends long after its last word, so it is dated at its start: too early asks the operator once more, too late never would.
-- What was sent while a conversation was off the record ("stop recording") comes without its words.
insert or ignore into message_record (contact_id, channel_id, thread_id, kind, direction, message_ref, session_id, purpose, at, words)
  select contact_id, channel_id, '', 'message', 'left', id, session_id, 'reply', coalesce(sent_at, updated_at),
         case when (select a.to_value from audit_log a
                     where a.kind = 'recording_state_changed' and a.session_id = held_replies.session_id
                       and a.at <= coalesce(held_replies.sent_at, held_replies.updated_at)
                     order by a.at desc, a.rowid desc limit 1) = 'stopped' then null else sent_text end
    from held_replies where state = 'sent';
insert or ignore into message_record (contact_id, channel_id, thread_id, kind, direction, message_ref, session_id, purpose, at, words)
  select c.contact_id, c.channel_id, '', case when c.runtime_id = 'text' then 'message' else 'call' end, 'heard',
         'call:' || c.id, c.id, null,
         case when c.runtime_id = 'text' then c.started_at else c.ended_at end, null
    from calls c join call_turns t on t.call_id = c.id and t.role = 'party'
   group by c.id;
-- A text conversation whose last word was ours; one with held replies has them above.
insert or ignore into message_record (contact_id, channel_id, thread_id, kind, direction, message_ref, session_id, purpose, at, words)
  select c.contact_id, c.channel_id, '', 'message', 'left', 'call:' || c.id, c.id, 'answer',
         c.started_at, null
    from calls c join call_turns t on t.call_id = c.id
   where c.runtime_id = 'text' and exists (select 1 from call_turns p where p.call_id = c.id and p.role = 'party')
     and not exists (select 1 from held_replies h where h.session_id = c.id)
   group by c.id
  having (select l.role from call_turns l where l.call_id = c.id order by l.idx desc limit 1) <> 'party';
