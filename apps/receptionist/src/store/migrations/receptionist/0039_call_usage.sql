-- Usage facts per finished call or meeting (PANT-2889, D8): amounts only, under the adapter that did
-- the work. No price, rate or plan is ever kept here; a wrapper product prices them from usage.list.
create table call_usage (
  call_id text not null references calls(id) on delete cascade,
  capability text not null check (capability in ('carrier','stt','tts','model')),
  adapter_id text not null,
  unit text not null check (unit in ('ms','chars','input_tokens','output_tokens')),
  amount integer not null check (amount >= 0),
  primary key (call_id, capability, adapter_id, unit)
) strict;
