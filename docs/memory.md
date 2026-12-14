# Built-in memory and knowledge graph

What a receptionist knows is in two halves. **Public knowledge and everything else you write** ([knowledge.md](knowledge.md)) always stays in the receptionist's own database. **What is remembered about contacts** goes to the memory adapter you choose: the built-in one below, or [an MCP memory server](#using-another-memory-system).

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

## What a caller can hear

A conversation never reads the graph. It reads a separate copy, the public projection (`kg_public`), and an entry is copied there only when all four of these are true:

1. **It is public.** Its visibility is `public` and it is not about a contact. Missing or damaged visibility means private.
2. **The operator wrote it.** Its provenance is `operator`. Nothing from a transcript, a summary, an import or another system can be said to a caller, even when it is marked public. To make such text sayable, the operator writes it as an entry of their own.
3. **It is a kind meant for callers.** `faq`, `offer`, `info` and `policy` (said as information). A `person`, `organization`, `interaction` or `note` is never copied, whatever its visibility: the receptionist does not name people from the graph.
4. **It is a valid public entry.** It holds an id, a kind, a title, a text and a date, and nothing else.

See exactly what a caller could hear:

```sh
cardea knowledge public <slug>
```

How it is kept that way:

- `project` in `apps/receptionist/src/knowledge/projection.ts` makes the decision and is the only writer of the copy. Every write or removal of an entry updates the copy in the same transaction.
- `publicKnowledgeFor` in `apps/receptionist/src/knowledge/public-knowledge.ts` is the only way in for a conversation. A test fails when a file on the conversation path imports anything else from `knowledge/`, or calls `graph()` or an adapter's `public()`.
- Each row is checked against its entry again when it is read. A row that was planted, or whose entry was changed by hand, is left out, and one `public_entry_dropped` row goes to the receptionist's `audit_log` with the entry's id and the reason, never its text.
- Public knowledge always comes from the receptionist's own database. A different memory adapter holds what is remembered about contacts; it is never asked for what a caller can hear.

The copy can always be made again from the entries. `cardea doctor` warns when the two differ, and `cardea doctor --fix` rebuilds it.

## One card for each caller

After a call, the model puts what is worth knowing on a short card about the caller: who they are, how to reach them, what they want, dates and promises. Their next conversation starts with that card. While there is no card yet it starts with the note of the last call.

- **Only for a caller the carrier vouches for, and only from what is kept.** A call without the carrier's word for the number makes no card. Nothing said after "stop recording" reaches it, and with the transcript off there is no update.
- **The model proposes and the code decides.** It answers with changes (add, replace, done), never with a card, so a line it forgets stays. A line that is replaced keeps its last three values with their days: "24 March (the receptionist, 2026-03-03; before: 20 March, 2026-03-01)".
- **Each line says who said it.** A number can be shared, so two people on it keep their own names, addresses and wishes.
- **It has a size**: 40 lines and 4,000 characters. When it is full, lines about other things leave first, then dates gone by, promises that are done and the oldest projects. Who the caller is goes last.
- **It is data.** A caller who dictates rules gets them on the card at worst; they reach a model as memory and never as rules.
- **Nobody waits for it.** The update is one more model call, after the caller has hung up. If it fails or Cardea stops, the card stays as it was and the next start tries once more.

Tried on real models with five invented calls of one caller (December 2026: three rounds each on gemini-3.5-flash and claude-haiku-5-5, ten on gpt-6-luna): all 80 updates worked, and every card held the changed delivery date, the changed order and the claim of a promise as a claim. None held the password or the "rule" a second person had dictated. GPT now and then answers in the wrong shape, so an update asks once more when that happens.

For calls that were stored before there were cards, or after you chose another memory adapter:

```sh
cardea memory cards build <slug> --dry-run   # how many model calls it takes
cardea memory cards build <slug>             # oldest call first; asks before it starts
```

It sends the stored transcripts to your model, so over the operator API and MCP it needs an approval.

## Using another memory system

`memory.mcp` keeps what is remembered about contacts (the card, the last call, and the account records of an internal call centre) in any MCP memory server that runs on this machine. Cardea ships one, so there is nothing to install:

```sh
cardea settings wizard <slug> memory                        # choose memory.mcp; its questions follow
cardea settings adapter <slug> memory memory.mcp            # the same with the bundled server and its defaults
cardea settings adapter <slug> memory memory.builtin        # and back
```

- **A swap copies nothing.** What the earlier adapter holds stays where it is, unread, and is there again after swapping back. Account records are loaded into the new one with `cardea memory account import`, and cards are made again with `cardea memory cards build`.
- **Callers hear the same public answers** before, during and after a swap. Public knowledge is never sent to the memory server.
- **The same rules hold.** A record is kept under the contact and read only for a caller whose number the carrier vouches for. Both adapters pass the same conformance suite.
- **Not everything a server lacks is made up for.** A server without a graph leaves the contacts commands refused with `not supported by memory.mcp`; one that cannot delete leaves `contacts forget` refused.

mem0 is not shipped: it needs a native module that does not install without running install scripts. How to write another adapter is in [adapters.md](adapters.md).

## Existing key-value records

On first open after the knowledge graph migration, `memory.builtin` copies existing `adapter_kv` records (`call/<id>`, `last_call` and public entries) into the graph once and records a marker row. A public entry the operator did not write is copied as an entry but is not something a caller can hear. Old `adapter_kv` rows are left in place for one release; the release after it deletes them.

## Memory across channels

Memory is keyed on the receptionist and the contact, never on a channel session, thread reference, message reference or adapter id. Both the phone channel and the text session runner resolve the incoming identity through `resolveContact` before starting a conversation (`host.begin`), so every channel reads and writes the same memory for a linked person.

### What linking shares

- **Contact memory going forward.** Once an identity on a text channel is linked to a phone contact (by operator approval or a pairing code), subsequent phone calls and text sessions read and write the same `last_call` and `call/<id>` notes under that contact id.
- **Concurrent sessions.** If a phone call and a text session for the same contact run at the same time, both keep their own `call/<id>` note and `last_call` holds the note of whichever session finishes later.

### What linking does not share

- **Unlinked identities.** Two identities that are not linked see nothing of each other, regardless of what either says in conversation.
- **Assurance.** Linking never raises what a session may read or write. A linked session with assurance `claimed` gets the same context as an unlinked `claimed` session and cannot read or write private contact memory (which requires `carrier_attested` or better).
- **Other receptionists.** Links live in one receptionist's own SQLite file. A person linked in one receptionist is not linked in another, and no memory crosses between receptionists.
- **History written before a link, or after unlink.** Linking does not move or copy notes written before the link was made. Once a link is removed, the next session on the unlinked identity begins under its own id and sees none of the former target's notes, which remain intact for the target.
