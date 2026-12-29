-- Exact reads of migrated entries need the old slot, but no second copy of the text.
create table kg_lookup (
  slot text primary key,
  node_id text not null references kg_nodes(id) on delete cascade,
  source_id text,
  string_value integer not null
) strict;
create index kg_lookup_node on kg_lookup(node_id);
