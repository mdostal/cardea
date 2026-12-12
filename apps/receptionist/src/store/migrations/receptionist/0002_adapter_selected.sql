-- Two typed columns for `adapter_selected` audit rows: the session the selection was made for and
-- the adapter that was selected. Both are ids checked by the audit writer; other rows leave them null.
-- Forward-only: never edit this file after it ships; add 0003_*.sql instead.

alter table audit_log add column session_id text;
alter table audit_log add column adapter_id text;
