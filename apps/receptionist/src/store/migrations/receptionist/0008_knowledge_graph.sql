-- Built-in memory knowledge graph and public projection tables (M5-G, D10, D18, D29).
-- FTS5 indexes are code-maintained (no triggers) so projection and secure deletion stay in one place.
-- Forward-only: never edit this file after it ships; add the next number instead.

create table kg_nodes (
  id text primary key,
  kind text not null,
  title text not null,
  body text,
  props_json text not null default '{}',
  visibility text not null default 'private' check (visibility in ('public', 'private')),
  provenance text not null default 'external' check (provenance in ('operator', 'transcript', 'summary', 'external')),
  contact_id text,
  created_at text not null,
  updated_at text not null
);

create index kg_nodes_kind_updated_idx on kg_nodes (kind, updated_at);
create index kg_nodes_contact_id_idx on kg_nodes (contact_id);

create table kg_node_keys (
  kind text not null check (kind in ('email', 'phone', 'domain', 'name')),
  normalised text not null,
  node_id text not null,
  value text not null,
  contact_id text,
  primary key (kind, normalised, node_id)
);

create index kg_node_keys_node_id_idx on kg_node_keys (node_id);
create index kg_node_keys_contact_id_idx on kg_node_keys (contact_id);

create table kg_edges (
  from_id text not null,
  to_id text not null,
  rel text not null,
  valid_from text,
  valid_to text,
  visibility text not null default 'private' check (visibility in ('public', 'private')),
  provenance text not null default 'external' check (provenance in ('operator', 'transcript', 'summary', 'external')),
  primary key (from_id, to_id, rel)
);

create index kg_edges_from_idx on kg_edges (from_id, rel);
create index kg_edges_to_idx on kg_edges (to_id, rel);

create virtual table kg_fts using fts5(
  node_id unindexed,
  title,
  body,
  tokenize = 'porter unicode61'
);

create table kg_public (
  id text primary key,
  kind text not null check (kind in ('faq', 'offer', 'info')),
  title text not null,
  body text not null,
  updated_at text not null
);

create virtual table kg_public_fts using fts5(
  node_id unindexed,
  title,
  body,
  tokenize = 'porter unicode61'
);
