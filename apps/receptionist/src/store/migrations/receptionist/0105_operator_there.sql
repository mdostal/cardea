-- PANT-4525: whether the operator is in a meeting themselves, by signs only. `operator_sign` is what the invitation
-- says of any address of theirs (0012's `operator_attends` knows only `meetings.operator_address`, and stays for what
-- reads it); no address is kept. `operator_answer` is their answer to "Will you be there yourself?".
-- `operator_seen_at` is when they pressed "I am here", or their name first stood on one tile.
-- Forward-only: never edit this file after it ships; add the next number instead.
alter table meetings add column operator_sign text check (operator_sign in ('expected', 'declined'));
alter table meetings add column operator_answer text check (operator_answer in ('yes', 'no'));
alter table meetings add column operator_seen_at text;
