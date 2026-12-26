-- What the operator calls each receptionist, and what it does (PANT-3519). operator_name is the operator's own
-- label for the app, the terminal and API clients; callers never hear it and no prompt reads it. Null: the usual
-- name, made from who answers and what it does. job is the role template setup made it with (assistants/model.ts);
-- null for one made before this, and then it is worked out when shown (assistants/names.ts).
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table receptionists add column operator_name text;
alter table receptionists add column job text;
