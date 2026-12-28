-- Control-surface audit columns (F6b, B6b.10, B6b.28): which surface a call came through,
-- the MCP client name (capped at 64 chars) and the token id.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table audit_log add column via text not null default 'cli' check (via in ('cli', 'api', 'mcp'));
alter table audit_log add column client text;
alter table audit_log add column token_id text;
