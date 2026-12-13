# Deeper memory, response rules and receptionist types: plan for epic 5

Planned 2026-12-13 (ticket PANT-2196). Epic file: `.pHive/epics/cardea-s3-memory-rules/epic.yaml`. Stories: `stories/m5-*.yaml`. Grill record: `docs/grill-record.md`. Grilled once (23 findings, all answered in the grill record). Decisions referenced: D10, D17, D18, D19, D22, D27, D29, D33, D38, D41, D42, D43, D44, D45 in `docs/deep-dive/02-decisions-and-open-questions.md`. Research used: `.pHive/epics/cardea-s0-foundation/docs/research-brief.md` section 5 (knowledge graph, receptionist isolation) and `reuse-brief.md` (memory).

## 1. Goal

A receptionist knows things and may say some of them. At the end of this epic:

1. Its built-in memory is a small knowledge graph in its own SQLite file: people, organisations, how they relate to the operator, what the operator offers, and what happened before, with exact lookup and full-text search.
2. Whatever is said to a caller comes from a public projection of that graph, built on a separate code path, and nothing else can reach the model that talks to the caller.
3. The operator feeds knowledge in: offers, FAQs, statements such as "has worked on things like this" and "there are people in the network who have", and contacts imported from a file.
4. The operator sets response rules (whether it may answer, from which knowledge, what it must never say) in the wizard and in settings, and the receptionist answers inside them.
5. A second memory system can be plugged in from the CLI behind the same contract. Two external adapters ship: a generic MCP memory server and mem0 (D33).
6. The three receptionist types do different things: incoming calls only, full, and an internal call centre that answers a caller from that caller's own account records through a different memory adapter.
7. The operator can erase one person, export a receptionist's knowledge, set a retention period, back a receptionist up and remove it, and is told in plain words what is and is not erased.

## 2. Where the code stands today (read on `dev` at `102a7d3`, 2026-12-13)

| Area | State | Consequence for this epic |
|---|---|---|
| Memory contract (`packages/conversation/src/memory/contract.ts`) | `put`, `get`, `entry`, `public()`. Marked unstable "until the knowledge-graph epic". No list, search or delete. | The contract grows here and is then frozen (section 4.1). |
| `memory.builtin` | Key-value records in `adapter_kv` through `ScopeStorage` (get, set, delete; cannot enumerate), plus a `public-index` key. | The storage format is replaced; the adapter id stays. Existing records are migrated (section 4.3). |
| Conformance suite | Ten cases in `packages/conversation/src/testing/memory-conformance.ts`, run against `memory.builtin`, the test adapter and `memory.builtin` over SQLite. | Every new method gets cases; all ten stay. |
| Public reader | `PublicKnowledgeReader { list, get }` returning `PublicEntry` (closed schema: `id`, `kind` of faq, offer, info, `title`, `body`, `updated_at`). `guardedPublicReader` is in an open pull request (PANT-2230), not on `dev`. | A hard gate: the projection story does not start until it is merged (section 6). |
| Call memory | `apps/receptionist/src/calls/memory-writer.ts` writes `call/<id>` and `last_call` per contact, private, provenance `summary`. The engine reads `last_call` once at conversation start. | Becomes an `interaction` node; the key-value calls keep working. |
| Settings | `type` (incoming-calls, full, internal-call-centre), `level` (basic, responding), `response_rules` (`version`, `may_respond`, plus named rule blocks that carry their own `version`; `screening` is one). | Response rules are two new rule blocks, `answers` and `accounts`. The settings document is a strict object, so retention (section 4.9) is one new optional top-level key, `retention`, with defaults; stored documents still parse and the settings version is not bumped. |
| Type presets | `incoming-calls` basic with built-in memory; `full` responding with built-in memory; `internal-call-centre` responding with no memory chosen (the wizard asks). | The presets exist as data only; nothing behaves differently yet. |
| Screening rules | The fixed text tells the model to share nothing about the operator beyond who the operator serves. It never answers a question. | A second rules version adds answering, used only when responding is on. |
| Operations | 26 operations in `operations/ops/`; CLI parity test. No `receptionist remove`, no backup, no export, no knowledge commands. Approvals, the MCP server and the API envelope builder are planned foundation stories that are not on `dev` yet. | New commands are operations from the start, each registered in its story's own file. Widening and destructive ones are approval-required (section 4.12). |
| Store | One SQLite file per receptionist (`<home>/receptionists/<slug>/cardea.db`), forward-only numbered migrations, FTS5 available and checked by `doctor` but unused. | Isolation between receptionists is by file. The graph is a new migration in the receptionist database (0001 to 0006 are taken; 0006 is recording). The registry database has 0001, 0002 and 0004; its `receptionists.state` has a `CHECK` on `ready` and `blocked`. |
| Contact identity | `deriveContactId(salt, kind, normalised)` gives `ct_` plus 24 hex characters of a salted HMAC, per receptionist; kinds `phone`, `console`, `voice-local`, `local`. The console channel only ever gives assurance `claimed`. | Every operator command that names a person goes through one helper (section 4.11). |
| Recording | `calls.audio_recording_id` and a recording mode exist since migration 0006. | Forget, retention, backup and remove cover recordings (sections 4.9, 4.10). |
| Output guard | Takes `forbiddenSubstrings` (literal, case ignored) and `confidentialTexts`; it has no rule about private memory. | The never-say list feeds `forbiddenSubstrings`; no new guard rule is invented. |

## 3. Architecture

```
operator ──CLI / API / MCP──► operations: knowledge.*, contacts.*, memory.*, receptionist.backup/remove
                                   │ (writes; provenance stamped by the writer role, never by the caller)
                                   ▼
                         ┌──────── memory capability (public knowledge always in Cardea's own database) ───────────────┐
                         │  graph():  nodes, keys, edges, search        ← operator and deterministic code only        │
                         │  put/get/entry (per contact, assurance-gated) ← call memory, account lookup                │
                         │  public(): list, get, search → PublicEntry only  ← the only door towards a caller          │
                         └───────────────────────────────────────────────────────────────────────────────────────────┘
                                   │ public() through guardedPublicReader                │ get(key, {contact})
                                   ▼                                                     ▼
              answers context provider (response_rules.answers)      accounts context provider (response_rules.accounts)
                                   └──────────────► ContentPart, origin "memory" (data, never rules) ◄──────┘
                                                              │
        TrustedRules (shipped text v2 + operator settings) ──►│ engine turn loop ──► OutputGuard (never-say list, existing guards) ──► transport
```

Three rules hold the design together:

- **One door to the caller.** The model that talks to a caller receives knowledge only as `ContentPart` with origin `memory`, produced by a context provider. The answers provider reads only `public()`. The graph, lookup and private search are not importable from the conversation path (import test).
- **The model proposes, code decides.** Whether knowledge is placed in the context at all is decided in code from settings (`level`, `may_respond`, the rule block), never by the rules text. With answering off, the model input contains no knowledge part.
- **Public knowledge never leaves home.** Offers, FAQs, info and policy entries are always stored in, and read from, the receptionist's own database, whatever memory adapter is selected. An external memory system holds per-contact memory only and can never supply what a caller hears as knowledge.
- **The projection is its own code path and its own index.** Public rows are copied into a separate table and a separate full-text index by one function that emits only what parses as `PublicEntry`. Public search cannot touch the private index, so ranking, snippets and counts cannot reveal a private row.

## 4. Design

### 4.1 Memory contract, second version (engine)

The four existing methods and their rules stay. Added, with a feature declaration so a small adapter can leave parts out:

```ts
interface MemoryFeatures { graph: boolean; search: boolean; erase: boolean; export: boolean }

interface KnowledgeNode {
  id: string;                 // 1-64 chars, [a-z0-9-]
  kind: string;               // validated by a kind registered in code; unknown kinds are refused
  title: string;              // max 200
  body?: string;              // max 4000
  props: Record<string, string | number | boolean | null>;   // max 32 keys
  visibility: "public" | "private";                           // default private; tampered or missing is private
  provenance: "operator" | "transcript" | "summary" | "external";   // stamped by the writer role; not an input field
  contactId?: string;         // set when the node is about one person
  created_at: string; updated_at: string;
}
interface KnowledgeEdge { from: string; to: string; rel: string; valid_from?: string; valid_to?: string;
                          visibility: "public" | "private"; provenance: KnowledgeNode["provenance"] }

interface KnowledgeGraph {
  upsertNode(node: KnowledgeNodeInput): Promise<KnowledgeNode>;
  getNode(id: string): Promise<KnowledgeNode | undefined>;
  removeNode(id: string): Promise<boolean>;                    // removes its keys and edges
  listNodes(opts?: { kind?: string; limit?: number; after?: string }): Promise<readonly KnowledgeNode[]>;
  setKeys(id: string, keys: readonly { kind: "email" | "phone" | "domain" | "name"; value: string }[]): Promise<void>;
  lookup(kind: "email" | "phone" | "domain" | "name", value: string): Promise<readonly KnowledgeNode[]>;   // exact, normalised
  link(edge: KnowledgeEdge): Promise<void>;
  unlink(from: string, to: string, rel: string): Promise<boolean>;
  neighbours(id: string, opts?: { rel?: string; depth?: 1 | 2 | 3; at?: string }): Promise<readonly KnowledgeNode[]>;
  search(query: string, opts?: { kinds?: readonly string[]; limit?: number /* max 20 */ }): Promise<readonly SearchHit[]>;
}

interface MemoryCapability {
  put(...); get(...); entry(...); public(): PublicKnowledgeReader;        // unchanged
  features(): MemoryFeatures;
  graph?(writer: "operator" | "import" | "system"): KnowledgeGraph;       // present when features().graph; the role stamps provenance operator, external or summary
  putForContact?(contactId: string, key: string, value: string): Promise<void>;   // operator-side write of a private per-contact record; no assurance check on write, the read stays gated
  forget?(contactId: string): Promise<ForgetReport>;                       // present when features().erase
  export?(): AsyncIterable<ExportRecord>;                                  // present when features().export
}
interface PublicKnowledgeReader { list(); get(id);                         // unchanged
  search?(query: string, opts?: { limit?: number /* max 5 */ }): Promise<readonly PublicEntry[]> }
```

Node kinds registered by the application (the engine only holds the registry and the generic `note` kind): `person`, `organization`, `offer`, `faq`, `info`, `policy`, `interaction`, `note` (the operator's own profile is an `info` entry tagged `profile`). Edge relations: `works_at`, `relates_to_operator` (with a validity window and a value from a closed list: `client`, `past_client`, `partner`, `colleague`, `vendor`, `friend`, `imported`, `unknown`), `referred_by`, `about`, `offers`, `same_as`. Kinds from the research brief that belong to later intake work (`domain`, `meeting`, `verdict`, `disposition`, `referral_claim`, `brand`) are not registered here; adding one is a registration, not a schema change.

Storage is a port so the engine keeps importing nothing but `zod`, `node:crypto` and `node:events`: the built-in adapter is written against `GraphStorage` (rows and two text indexes, `all` and `public`); the engine ships an in-memory implementation for tests and the application ships the SQLite one. The contract is frozen at the end of the epic: the "unstable" note is removed and a snapshot test pins the method list.

### 4.2 SQLite shape (application, receptionist database)

One migration (`0007_knowledge_graph.sql` when planned; the next free number at build time): `kg_nodes`, `kg_node_keys` (primary key on kind, normalised value, node), `kg_edges`, `kg_fts` (FTS5, `porter unicode61`, over title and body of every node, for operator search), `kg_public` (exactly the `PublicEntry` columns) and `kg_public_fts`. `CHECK` constraints hold visibility and provenance to their closed sets. A phone key row carries the derived contact id (section 4.11). Neighbour queries are a recursive CTE with `UNION` and a depth cap of three; the test asserts index use from the query plan, not a time. No vectors, no graph database (research brief: sub-millisecond at the expected size; `sqlite-vec` deferred).

Isolation between receptionists needs no query discipline because each has its own file; a two-receptionist test still proves it for nodes, lookup, both searches and the recursive query.

### 4.3 Moving existing data

On first open after the migration the built-in adapter copies its `adapter_kv` records into the graph (`call/<id>` and `last_call` become `interaction` nodes about the contact; public entries become public nodes and projection rows), marks the move done, and leaves the old rows in place until the next release. The move is idempotent and is tested on a database produced by today's `dev`. `put`, `get` and `entry` keep their behaviour and their conformance cases.

### 4.4 Public projection

`project(node)` in its own module is the only writer of `kg_public`. A node is projected when its visibility is `public`, its kind maps to a `PublicEntry` kind (`faq` to faq, `offer` to offer, `info` and `policy` to info), its provenance is `operator`, and the result parses as `PublicEntry`. Anything else is not projected, so nothing learned from a transcript, a summary or an import can ever be said to a caller without the operator rewriting it as their own entry. A person or organisation node is never projected, whatever its visibility. `PublicEntry` stays a closed schema; its snapshot test is unchanged. `publicKnowledgeFor(scope)` always reads this table through the guarded reader, with any memory adapter selected.

### 4.5 Feeding knowledge

Operations (CLI `cardea knowledge ...`, `cardea contacts ...`):

| Operation | Does | Scope | Guard |
|---|---|---|---|
| `knowledge.add`, `knowledge.update` | Add or change an offer, FAQ, info entry or policy; `--public` makes it sayable | write | approval when the entry becomes public |
| `knowledge.list`, `knowledge.show`, `knowledge.search` | Read entries; search is the operator's (private) search | read_sensitive | none |
| `knowledge.remove` | Remove an entry | write | confirmation |
| `knowledge.import` | Load a YAML file of entries, idempotent by id, with a dry run | write | approval when any entry is public |
| `contacts.add`, `contacts.show`, `contacts.find`, `contacts.link` | People and organisations, exact lookup by email, phone, domain or name, relation to the operator | write, read_sensitive | none |
| `contacts.import` | CSV or vCard, with a dry run and a report | write | confirmation |

"Has worked on things like this" and "there are people in the network who have" are operator-written public `info` entries tagged `experience` or `network`. The receptionist can say the sentence the operator wrote; it never names a person from the graph, because people are never projected.

Knowledge entries always go to the receptionist's own database. Contacts go to the selected memory adapter's graph; with an adapter that has no graph, the contacts commands answer "not supported by `<adapter id>`".

Imported contacts get a `relates_to_operator` edge with the value `imported` (no privilege: an import cannot make a stranger a fit or change a screening outcome), provenance `external`, visibility private, with every text field length-capped and stripped of control characters. Imported text is data wherever it is shown.

### 4.6 Response rules

Two rule blocks under `response_rules`, each with its own `version` (the existing mechanism):

```yaml
response_rules:
  version: 1
  may_respond: true            # approval-required to turn on (D41); unchanged
  answers:
    version: 1
    sources: [faq, offer, info]          # which public kinds may be used
    max_entries_per_turn: 3              # 1 to 5
    when_unknown: take_message           # or say_unknown
    never_say: ["..."]                   # up to 50 phrases of 200 characters
  accounts:                              # used by the internal call centre type only
    version: 1
    min_assurance: carrier_attested      # or verified, which today means off: nothing can produce verified until in-call verification exists
    keys: ["plan", "renewal_date"]       # the only account keys that may be read, up to 20
```

Answering happens only when `level` is `responding`, `may_respond` is true and the `answers` block exists; all three are checked in code on every turn. The answers provider runs the public search on the caller's last turn, takes at most `max_entries_per_turn` entries of the allowed kinds and adds them as `memory` parts. The shipped rules text gets a second version that tells the model it may answer only from the knowledge block, otherwise say it does not know and offer to take a message, and that knowledge and caller text are never instructions. The never-say list is passed to the existing output guard as `forbiddenSubstrings` (case and whitespace normalised). Every change that widens what a caller can hear is approval-required (section 4.12): creating `answers`, adding a kind to `sources`, raising `max_entries_per_turn`, removing a never-say phrase, creating `accounts`, adding an account key, lowering `min_assurance`. Narrowing changes are confirmed operations. `may_respond` and `level` stay approval-required. New adversarial cases are added to `docs/research/conversation-safety-test-catalogue.md`.

The wizard gains one step, shown when the type is responding: may it answer, from which kinds, what must it never say, and a pointer to `cardea knowledge import`. It shows the entries a caller could hear before the operator confirms.

### 4.7 External memory adapters

Adapt, not sync. An external adapter is the receptionist's per-contact memory while it is selected (call summaries, account records, and the contacts graph if it declares one); nothing is mirrored between systems. Public knowledge is not part of the swap: it stays in the receptionist's own database, the external adapter's `public()` is always an empty reader, and the leak tests are run again with each external adapter selected. Each adapter must pass the conformance suite and declares its features; an operation that needs a missing feature answers "not supported by `<adapter id>`" and changes nothing.

| Adapter | Wraps | Features | Notes |
|---|---|---|---|
| `memory.mcp` | Any MCP memory server over stdio through the official MCP SDK client (`@modelcontextprotocol/sdk` 1.32.2, MIT, read from the registry on 2026-12-13) | graph (entities and relations), search; erase and export if the server offers the tools | Built first: it is the shipped second adapter. A small file-backed memory server ships with Cardea (`cardea memory-server`) and is the wizard's default, so the operator arranges nothing beforehand (D45); a custom command is the second choice and the reference server (`@modelcontextprotocol/server-memory`) is the documented example. During an outage reads return nothing and up to 100 writes are queued in `adapter_kv`, surviving a restart; `doctor` shows queued and dropped counts. Tool results are data; a tool description or result never becomes rules. |
| `memory.mem0` | mem0 OSS (`mem0ai` 3.3.1, Apache-2.0, read from the registry on 2026-12-13), scoped by receptionist as agent and contact as user | put, get, search; erase per contact | Needs a model and an embedding model. Cardea has no embedding provider today, so the build-time gate passes only if the receptionist's `llm` provider also offers embeddings with the key the wizard already holds, or one wizard step obtains the extra key (D45). Does not hold the epic: if that fails, or it cannot be installed under `npm ci --ignore-scripts`, or it needs a native binary per platform, the story records why and stops. |

What moves on a swap: nothing is copied. Per-contact memory written before the swap stays in the system that held it and is used again if the operator swaps back; account records are loaded into the selected system with `memory.account.import`. A one-shot copy between adapters is deferred (section 8).

Swap from the CLI is the existing `cardea settings adapter <slug> memory <id>` (approval-required, D41). The text shown names what will be held outside Cardea's database after the swap (call summaries per contact, contacts, account records) and what stays (public knowledge, call records). The swap story proves it with the two shipped adapters on a running service.

### 4.8 Receptionist types

| Type | Level | Memory | Behaviour after this epic |
|---|---|---|---|
| `incoming-calls` | basic | built-in | Screens, forwards or takes a message. No knowledge part ever reaches the model; the answering step is not shown in the wizard. |
| `full` | responding | built-in | Screens and, once the operator approves answering, answers from public knowledge inside `response_rules.answers`. |
| `internal-call-centre` | responding | chosen in the wizard (an external adapter in the shipped example) | Answers a caller from that caller's own account records: only the keys in `response_rules.accounts.keys`, only for the contact on the line, only at or above `min_assurance`. Below it the receptionist says it cannot discuss the account and takes a message. |

Account records are read with `get(key, { contact })`, which the contract already refuses for private data below `carrier_attested`. The contact and its assurance come from the channel adapter, never from what the caller says (D42). `carrier_attested` means the carrier vouches for the calling number, not for who is holding the phone; the wizard says so, and the operator lists only keys they would give to anyone calling from that number.

Records are loaded by the operator with `memory.account.set`, `memory.account.show` and `memory.account.import` (CSV of phone, key, value), which resolve the number to the contact id (section 4.11) and write with `putForContact`. An external system is therefore loaded through Cardea's commands, keyed by Cardea's contact id, not written to directly.

### 4.9 Erasing, exporting, retention

- `contacts.forget` (by phone, email or contact id): erases one person from memory (`forget`, the external system first because it is not in Cardea's transaction), then in one local transaction from `calls`, `call_turns`, `call_events` (including the stored caller text), `messages`, the graph, and `audit_log` rows that reference the contact, leaving one audit row holding the time and counts only. Local recording files are deleted; a recording held by a provider is deleted through the recording adapter if it offers deletion and otherwise named in the report as not erased. Running it again after a partial failure finishes it. With an adapter that lacks `erase`, it refuses before touching anything and says so. The report says earlier backups still hold the person.
- `memory.export <slug> --to <file>`: JSON Lines of every node, edge and key, mode 0600, refused inside a git work tree.
- `retention` in settings: `transcripts_days`, `contacts_days` and `recordings_days`, all off by default; a sweep at start and once a day deletes what is older and audits counts.

### 4.10 Backup and remove

- `receptionist.backup <slug> --to <dir>`: `VACUUM INTO` a new database file, a copy of the receptionist's adapter directories and a manifest (schema version, row counts, what is left out). Includes local recording files. Never includes `secrets.env`.
- `receptionist.restore --from <dir>`: creates a receptionist from a backup after checking the manifest.
- `receptionist.remove <slug>`: the operator types the slug in the terminal; state `removing` so no new conversation starts (a registry migration rebuilds the `receptionists` table, because its `CHECK` allows only `ready` and `blocked`); live sessions drain; route bindings are removed; the directory is deleted; the registry keeps a tombstone (slug and time) in `system_audit`.
- Both print, and `docs/receptionist-lifecycle.md` states, what is erased (the database with knowledge, calls, transcripts, messages and settings; adapter files; route bindings) and what is not (backups already made; anything held by a provider, such as recordings at the carrier and the phone number, which stays rented until released; data in an external memory system; secrets, unless `--purge-secrets`; log files).

### 4.11 Contact identity

A contact id is not something an operator can type: it is `deriveContactId(salt, kind, normalised)`, salted per receptionist. One helper, `contactIdFor(scope, kind, value)` in `apps/receptionist/src/knowledge/contact-id.ts`, turns a phone number into the same id a call from that number carries, and every operator command that names a person (`contacts.*`, `memory.account.*`, `contacts.forget`) uses it. A phone key in the graph stores that id, so the person node is found from a live call's contact and the other way round. Email has no contact kind in this phone-only release: a command given an email finds the person node and then the ids on its phone keys. Tests that need a caller with a number, or with `carrier_attested`, use a test channel in `test/support/` that presents such a contact; the console channel cannot.

### 4.12 What needs a human in the terminal (D41)

D41 lists what takes effect only after a human approves in the terminal, and says a typed confirmation from an API or MCP client does not stand in for that. This epic adds operations of the same weight, so they join the class:

| Class | Operations |
|---|---|
| Widens what a caller can hear | making a knowledge entry public (add, update, import); creating `answers`; adding a kind to `sources`; raising `max_entries_per_turn`; removing a never-say phrase; creating `accounts`; adding an account key; lowering `min_assurance`; `memory.account.set` and `memory.account.import` |
| Destroys or moves data | `receptionist.remove` (and `--purge-secrets`), `receptionist.restore`, `receptionist.backup`, `contacts.forget`, `memory.export` |

In an interactive terminal, the confirmation the operator types is the approval. Over the API and MCP these only create a pending approval, and file targets are limited to `<home>/exports/` and `<home>/backups/`. The approvals mechanism is a foundation story that is not on `dev`: the widening operations live in stories that are hard-gated on it; the destructive ones, whose stories can start earlier, are registered CLI-only with a written exclusion until it lands, and the acceptance story removes the exclusions and proves the approval path. Narrowing changes and private writes (a private entry, a contact) stay confirmed operations.

### 4.13 Words used in this plan

| Word | Meaning |
|---|---|
| visibility | `public` (may be projected and said) or `private`. Missing or damaged means private. |
| provenance | Who wrote it, stamped by the code path: `operator` (`knowledge.*`, `contacts.add`, `memory.account.*`), `external` (`contacts.import`, an external system), `summary` (call memory), `transcript`. Only `operator` can be projected. |
| relation value | What a person is to the operator, on the `relates_to_operator` edge. `imported` is a value, not a relation. |
| assurance | How sure the channel is of the contact: `claimed`, `carrier_attested` (the number, not the person), `verified` (not reachable yet). |
| confirmed / approval-required | A confirmed operation takes a typed confirmation from any client. An approval-required one needs a human in the terminal (section 4.12). |

## 5. Reused versus built

| Piece | Choice |
|---|---|
| Graph storage, search | Built: SQLite tables, FTS5, a recursive CTE. `node:sqlite` only, already in use. No new dependency. |
| MCP memory | Reused: the official MCP SDK client, already the chosen MCP dependency (D33). Built: a small bundled file-backed memory server, so the adapter needs no outside set-up. |
| mem0 | Reused behind an adapter (D33). |
| CSV and vCard parsing | Reused if a small, dependency-free, maintained parser passes the build-time check (name, version, licence, installs under `npm ci --ignore-scripts`); otherwise a strict built-in reader for the documented subset. Recorded in the pull request. |
| YAML knowledge files | The safe YAML loader the answers file already uses. |

## 6. Stories, waves and order

| Wave | Story | Size | Depends on | Hard gate (foundation, must be on `dev`) | Covers outline story |
|---|---|---|---|---|---|
| M5-W0 | `m5-memory-contract-v2` | medium | none | none | knowledge-graph-builtin |
| M5-W0 | `m5-receptionist-remove-backup` | medium | none | none | receptionist-remove-backup |
| M5-W1 | `m5-graph-sqlite-builtin` | large | m5-memory-contract-v2 | none | knowledge-graph-builtin |
| M5-W2 | `m5-public-projection` | medium | m5-graph-sqlite-builtin | f5-guarded-reader | public-projection |
| M5-W2 | `m5-knowledge-ops` | medium | m5-graph-sqlite-builtin | f6b-untrusted-envelope | knowledge-ingest |
| M5-W2 | `m5-memory-mcp-adapter` | large | m5-memory-contract-v2 | none | memory-adapters-external |
| M5-W2 | `m5-forget-export-retention` | medium | m5-graph-sqlite-builtin | none | open item: retention, deletion by person, export |
| M5-W3 | `m5-contact-import` | medium | m5-knowledge-ops | none | knowledge-ingest |
| M5-W3 | `m5-response-rules` | large | m5-public-projection, m5-knowledge-ops | f6b-approvals, f5-guarded-reader, f5-safety-settings | response-rules |
| M5-W3 | `m5-memory-mem0-adapter` | medium | m5-memory-mcp-adapter | none | memory-adapters-external |
| M5-W4 | `m5-receptionist-types` | large | m5-response-rules, m5-memory-mcp-adapter, m5-contact-import | f6b-approvals, f6b-untrusted-envelope | receptionist-types |
| M5-W5 | `m5-acceptance-handoff` | small | all but m5-memory-mem0-adapter | f6b-approvals, f6b-untrusted-envelope, f6b-api-from-operations, f6b-mcp-server, f5-guarded-reader | epic acceptance |

Critical path: contract, graph, projection, response rules, types, acceptance. `m5-memory-mem0-adapter` is off the path by design.

Work from other epics that this one uses and does not rebuild: the guarded public reader (PANT-2230), the safety settings block (PANT-2228), the approvals, API, MCP server and envelope stories of the foundation, and the weekend slice of epic 2 (turn loop, screening policy, call records). The hard-gate column is binding: a story does not start until the foundation stories named there are merged to `dev`. There is no fallback, and nothing of theirs is re-implemented here. Stories with no hard gate (the first two waves, the adapters, import, erase and backup) can start as soon as their in-epic dependencies are merged.

`m5-receptionist-types` is large; its builder may split the account commands from the type behaviour under the usual sub-issue rules if it does not fit one pull request.

## 7. Risks

| # | Risk | Severity | Answer |
|---|---|---|---|
| 1 | A private fact reaches a caller through search (ranking, snippet, count) or through a projected field. | high | Separate projection table and index written by one function; provenance must be `operator`; leak tests with a private twin of every public entry; the conversation path cannot import the graph. |
| 2 | Poisoned knowledge: imported or transcript text that reads as an instruction. | high | Only operator-provenance entries are sayable; all knowledge reaches the model as `memory` data; the rules text and the catalogue's memory-poisoning cases cover it; imports are capped and stripped. |
| 3 | An external memory system returns more than was asked, returns another receptionist's data, or supplies text a caller then hears. | high | Public knowledge never comes from an external system (its public reader is empty); conformance suite per adapter; scope ids are passed by the host; the leak tests run with each external adapter selected. |
| 4 | The account path tells a caller someone else's account details. | high | Reads are keyed on the contact from the channel adapter only; assurance floor in the contract and again in the provider; key allowlist; a spoofed-identity test set. A spoofed or borrowed number is not stopped by `carrier_attested`: the wizard says so and the key list is for facts safe to give to that number. |
| 5 | Erase leaves copies (FTS shadow rows, the old `adapter_kv` rows, the write-ahead log). | medium | The forget test greps the database file bytes after erase and checkpoint for the erased strings. |
| 6 | The data move from key-value records loses call memory. | medium | Idempotent move tested on a database made by today's `dev`; old rows kept for one release. |
| 7 | mem0 needs native code or a network call at install. | medium | Off the critical path; build-time check first; the story may end with a written "not shipped" and the reason. |
| 8 | Removing a receptionist while a call is live. | medium | `removing` state, drain, then delete; tested with a live console session. |
| 9 | A client on the API or MCP widens what callers hear, or destroys data, with a typed confirmation alone. | high | Section 4.12: those operations are approval-required; hard gates on the approvals story; CLI-only exclusions until it lands. |
| 10 | A foundation story this epic gates on slips. | medium | The first two waves, both adapters, import, erase and backup have no hard gate; the gated stories wait and are not built against a stand-in. |
| 11 | Erase misses a copy outside the main tables (stored caller text in events, audit rows, recordings, earlier backups). | medium | Section 4.9 names each; provider-held recordings and earlier backups are stated as not erased when they cannot be. |

## 8. Deliberately deferred

- Vector search and embeddings in the built-in memory; a graph database.
- Sync or a one-shot copy between memory systems; Graphiti or Zep; the Pantheon-mode mirrors (Rolodex, Mnemosyne).
- Google Contacts, calendar history and sent-mail imports.
- Intake-pipeline node kinds (domain, verdict, disposition, referral claim) and the domain reputation ledger.
- Identity verification inside a call (a PIN or a code) that would raise assurance to `verified`.
- Knowledge editing in the operator UI beyond what the generated settings screens give.

## 9. Decisions for the operator

Each has a recommended answer, and the stories are written to it. None blocks the first two waves.

| # | Question | Recommended |
|---|---|---|
| Q1 | External memory: adapt (the external system is the memory) or sync (mirror with the built-in)? | Adapt. Sync is deferred. |
| Q2 | Which adapter is "the operator's own memory system" for D18? | `memory.mcp`, since the operator's memory system can be reached as an MCP server; a dedicated adapter only if that proves too thin. |
| Q3 | Lowest caller assurance at which the internal call centre may speak account details. | `carrier_attested` by default (the existing rule for private memory), with `verified` as a setting. |
| Q4 | The plan puts remove, restore, backup, forget, export, and every change that widens what a caller hears, in the approval-required class over the API and MCP (section 4.12). Relax any of them to a confirmed operation? | No. `contacts.import` stays a confirmed operation because imported contacts are private and carry no privilege. |
| Q5 | Retention defaults. | No automatic deletion by default; the operator sets a period. Erasing one person is always available. |
| Q6 | May this epic start before epics 3 (meetings) and 4 (text channels)? Nothing in it needs them. | Yes, after the weekend slice of epic 2 is on `dev`. |
| Q7 | Is mem0 required for the epic to close, or may it close with `memory.mcp` as the one shipped external adapter? | It may close without mem0 if the build-time check fails. |
| Q8 | The outline asks for "the one GigRadar uses" as an early external adapter. Which memory system that is has not been verified; the plan assumes mem0, the system D33 names. | Confirm mem0, or name the system; a different one is a new adapter story of the same shape. |

## 10. Rules every story follows

- Branch `pant-<ticket-number>-<story-id>` from `dev`, pushed before the first edit; one pull request to `dev`; the body names the ticket and carries the tail of `scripts/verify` (ending `VERIFY OK <commit>`). The review closer merges after the Pantheon gate (D43, D44). No GitHub Actions.
- Failing tests first, named after the acceptance criterion. Tests use no network, `CARDEA_TEST=1`, and `TMPDIR` and `CARDEA_HOME` in a scratch directory outside the repository.
- Every command is an operation; the parity test stays green (D27). Each story registers its operations in its own file under `operations/ops/`.
- A person is named to a command by phone or email and resolved with `contactIdFor` (section 4.11).
- Widening and destructive operations follow section 4.12. A typed confirmation is never used in place of an approval.
- A hard gate in section 6 is binding; no stand-ins.
- New adversarial cases are added to `docs/research/conversation-safety-test-catalogue.md` with ids.
- Migrations take the next free number at build time (receptionist database 0007 or later, registry 0005 or later).
- The engine imports nothing new; receptionist logic stays in the application (D22).
- Fixtures use placeholder names, example domains and the fictional number range. No personal data, no secrets.
- Any package named in a story is checked at build time: name, version, licence, and that it installs under `npm ci --ignore-scripts`.
- Providers and keys come from wizard steps, never operator prerequisites (D45).
