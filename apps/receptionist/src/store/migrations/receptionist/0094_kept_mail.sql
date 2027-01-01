-- PANT-4340: a mail draft that is stopped stays in Cardea, not in the mailbox, where it could be sent past the check.
-- `kept_mail` is what is needed to write or send it later (JSON: `to`, `subject`, `parent`, the message it answers, and
-- for a mail Cardea starts the counts of its thread); null for every reply that lies in a mailbox or needs none. It goes
-- once the reply is sent or dropped.
-- `yes_seen` is the mark a yes came with (`replies.approve`), or the one a request in Human Review was filed with: what
-- of ours was out when somebody was asked. Whatever left later stops the reply again.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table held_replies add column kept_mail text;
alter table held_replies add column yes_seen text;
