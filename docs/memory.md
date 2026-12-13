# Built-in memory and knowledge graph

Each receptionist has its own built-in memory (`memory.builtin`), stored in that receptionist's own SQLite database file.

## Where the file lives

Each receptionist keeps its data in:

```
<home>/receptionists/<slug>/cardea.db
```

Isolation between receptionists is by file: one receptionist's SQLite connection refuses `ATTACH` and never reads or writes another receptionist's database.

## What the graph holds

The built-in memory stores a per-receptionist knowledge graph in `kg_nodes`, `kg_node_keys` and `kg_edges`:

- **Node kinds**: `person`, `organization`, `offer`, `faq`, `info`, `policy`, `interaction`, and the engine's generic `note`.
- **Edge relations**: `works_at`, `relates_to_operator`, `referred_by`, `about`, `offers`, and `same_as`.
- **`relates_to_operator` values**: `client`, `past_client`, `partner`, `colleague`, `vendor`, `friend`, `imported`, and `unknown`. (`imported` is a value of `relates_to_operator`, never a relation name.)
- **Lookup keys**: `email`, `phone`, `domain`, and `name`, stored normalised in `kg_node_keys`. Phone keys also carry the receptionist-salted `contact_id` derived via `contactIdFor` so an incoming call from a number resolves to the same person node.
- **Visibility and provenance**: every node and edge is `private` by default; provenance (`operator`, `transcript`, `summary`, `external`) is stamped by the writer role, never by caller input.

## How search works

Full-text search uses SQLite FTS5 (`porter unicode61`) across two separate indexes:

- `kg_fts`: operator search over all nodes (`title` and `body`).
- `kg_public` and `kg_public_fts`: a separate public projection table and index so public search never touches private rows, snippets or rankings.

Search text is tokenised and quoted before it reaches FTS5, so caller or operator text is always matched as plain words and can never act as FTS5 syntax. If SQLite is built without FTS5, `memory.builtin`'s doctor check fails and the service refuses to start the receptionist rather than run without search.

## Existing key-value records

On first open after the knowledge graph migration, `memory.builtin` copies existing `adapter_kv` records (`call/<id>`, `last_call` and public entries) into the graph once and records a marker row. Old `adapter_kv` rows are left in place for one release.
