-- Approvals wait a day, say when they ran out, and can be approved together (PANT-3542).
--   requester       who asked, as the surface knows them: `token:<id>` for an API token, `ui` for a signed-in
--                   browser, `mcp:<token or client>` for MCP, `cli` at the terminal. Requests from one requester
--                   may be approved together. Never a secret, never a person's name.
--   target_json     what the thing to be changed held when the request was made, as {"name","value"}, for the
--                   operations that can say (settings). Shown next to today's value before approval.
--   ran_out_until   set when a request expires: until then it is listed under "Ran out" with its change kept,
--                   so a person can ask again. After it the change and summary are wiped like a decided one.
--   asked_again_as  the id of the new request a person made from this expired one. It is never applied itself.
-- Forward-only: never edit this file after it ships; add the next number instead.

alter table approvals add column requester text;
alter table approvals add column target_json text;
alter table approvals add column ran_out_until integer;
alter table approvals add column asked_again_as text;
