-- Public route bindings (s1-public-endpoint-binding): one opaque route id per receptionist and
-- adapter. The route id is the only thing in a public path that selects a receptionist.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table route_bindings (
  route_id text primary key,
  receptionist_id text not null references receptionists (id),
  adapter_id text not null,
  created_at text not null,
  unique (receptionist_id, adapter_id)
) strict;
