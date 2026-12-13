-- Erasing a person and the retention sweep (m5-forget-export-retention) leave one audit row that holds
-- the time and how many rows of each kind were deleted: a JSON object of closed names and whole
-- numbers, checked by the audit writer. Never a name, a number, an address or an id of what was erased.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table audit_log add column counts_json text;
