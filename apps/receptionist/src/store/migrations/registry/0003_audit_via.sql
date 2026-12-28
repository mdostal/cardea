-- Control-surface audit columns (F6b, B6b.10, B6b.28): which surface a call came through,
-- the MCP client name (capped at 64 chars), the token id, and denied-call audit fields.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table system_audit add column via text not null default 'cli' check (via in ('cli', 'api', 'mcp'));
alter table system_audit add column client text;
alter table system_audit add column token_id text;
alter table system_audit add column denied_code text;
alter table system_audit add column dropped_count integer;
