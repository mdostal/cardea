# Operator knowledge and contacts

What a receptionist knows about the operator's business is written by the operator: offers, FAQs, information, policies, and two kinds of statement about the operator's experience and network. It is data in the receptionist's own memory store (see [memory.md](memory.md)), not settings. Every entry is managed through operations (`cardea knowledge …`, the operator API and MCP), and each receptionist has its own entries and never reads another's (D10).

## Entries

An entry has:

| Field | Rules |
| --- | --- |
| `id` | 1 to 60 lowercase letters, digits or hyphens. `knowledge add` takes it from the title when `--id` is not given (`Opening hours` becomes `opening-hours`); an id that is already taken is refused and nothing is changed. |
| `kind` | `offer`, `faq`, `info` or `policy`. |
| `title` | 1 to 200 characters. |
| `body` | 1 to 4000 characters. |
| `tags` | At most 8, each 1 to 24 lowercase letters, digits or hyphens. |
| `public` | Whether a caller may hear it. Private by default. |

Every entry is stamped with provenance `operator`: the operator wrote it. Entries always live in the receptionist's own built-in store, whichever memory adapter it uses for contacts.

A `policy` steers the receptionist and is never read out, so a policy can never be public. Offers, FAQs and info can. Whether a receptionist answers callers from its public entries, and from which kinds, is set in its answer rules: [response-rules.md](response-rules.md).

## Experience and network statements

Callers often ask "have you done this before?" or "do you know someone who…?". The receptionist answers only from statements the operator wrote, never from the people in the graph. There are two statement types, each a public `info` entry with a tag:

- **`experience`**: what the operator has done, in their own words ("Has worked on things like this.").
- **`network`**: who the operator can reach, in general terms ("Knows people in this field and can make an introduction.").

Write them without names. The receptionist never names a person or a client from the graph, whatever an entry or a caller says. A statement is the operator's own text, so it can only say what the operator chose to say.

```sh
cardea knowledge add <slug> --kind info --title "Similar work" \
  --body "Has worked on things like this." --tags experience --public
```

## What public means

A public entry is text a caller can hear. Exactly this text, and nothing else from the entry:

```
[kind] title
body
```

A caller never hears a private entry, a tag, an id, a contact or anything from a call. Only an entry the operator wrote can be public; see [memory.md](memory.md#what-a-caller-can-hear) for how the public copy is kept. To see everything a caller could hear right now:

```sh
cardea knowledge public <slug>
```

### Making an entry public needs a person at the terminal

Making an entry public widens what callers hear, so it is approval-required (D41):

- **In a terminal**, `knowledge add --public`, `knowledge update --public` and `knowledge import` (when the file holds a public entry) show the exact text a caller could hear and ask. Typing the confirmation is the approval. `--yes` does not approve it, and a terminal that is not interactive writes nothing and shows the text that awaits approval.
- **Over the API or MCP**, the same request writes nothing and answers with a pending approval whose summary is that exact text. `cardea approve <id>` at a terminal applies it. `confirmed: true` does not approve it.
- `knowledge update --public` needs `--kind`, `--title` and `--body` too (copy them from `knowledge show`), so the approval shows the exact words that become public.

Narrowing is confirmed, not approval-required: `knowledge update --private`, `knowledge remove` and `knowledge import --prune` ask for a confirmation (`--yes` on the CLI, `confirm` over the API). A removed or private entry stops being heard at once.

## Operations

| CLI | What it does |
| --- | --- |
| `cardea knowledge add <slug> --kind <kind> --title <title> --body <body> [--id <id>] [--tags a,b] [--public]` | Adds one entry |
| `cardea knowledge update <slug> <id> [--kind] [--title] [--body] [--tags] [--public \| --private]` | Changes one entry |
| `cardea knowledge list <slug> [--kind <kind>] [--tag <tag>] [--public]` | Lists entries |
| `cardea knowledge show <slug> <id>` | Shows one entry |
| `cardea knowledge search <slug> <words> [--limit n]` | Searches titles and text as plain words |
| `cardea knowledge remove <slug> <id>` | Removes one entry; confirmed |
| `cardea knowledge import <slug> <file> [--dry-run] [--prune]` | Imports a file, below |
| `cardea knowledge public <slug>` | Lists exactly what a caller could hear |

Scopes and returns for the API and MCP are in [control-surfaces.md](control-surfaces.md#knowledge-and-contacts).

## The import file

An import file is YAML with `version: 1` and a list of entries. This is a full example; the names and addresses are placeholders:

```yaml
version: 1
entries:
  - id: design-review
    kind: offer
    title: Design review
    body: A two-hour review of an existing product design, with written notes.
    tags: [design]
  - id: opening-hours
    kind: faq
    title: Opening hours
    body: Weekdays, nine to five. Messages left outside those hours are answered the next working day.
    public: true
  - id: how-to-book
    kind: faq
    title: How to book
    body: Leave your name and what you need; Example Studio replies by email from hello@example.com.
    public: true
  - id: similar-work
    kind: info
    title: Similar work
    body: Has worked on product launches for small teams.
    tags: [experience]
    public: true
  - id: introductions
    kind: info
    title: Introductions
    body: Knows people in design and engineering and can make an introduction after a first call.
    tags: [network]
    public: true
  - id: no-prices-by-phone
    kind: policy
    title: No prices by phone
    body: Never quote a price; offer to take a message instead.
```

A file like this, the settings that let callers hear it and the first test conversation are one walkthrough in the [README](../README.md#give-your-receptionist-knowledge).

How an import works:

- **The whole file is checked before anything is written.** An unknown field, a wrong type, a body over 4000 characters, a bad tag, a duplicated id, a public `policy`, more than 500 entries, YAML anchors or aliases, or a file over 2,000,000 characters refuses the whole file. The error names the file, the entry by number and id, and the field, for example `knowledge.yaml: entry 4 ("faq-4"): audience: is not a known field. Nothing was imported.`
- **It is idempotent by id.** A new id is added, a changed entry is updated, and an entry that is the same is left alone. Running the same file twice changes nothing the second time. Nothing has to be imported again after a memory adapter swap: entries stay in the receptionist's own database whatever adapter is chosen.
- **`--dry-run`** reports what would be added, updated, left alone, removed and made public, and writes nothing. It needs no approval.
- **`--prune`** removes the entries an earlier import of a file with the same name held that this file no longer has. Entries added by hand or by another file are never pruned. Pruning is confirmed.
- **A file that holds a public entry** is approval-required as a whole, as above; the approval shows the text of each public entry.

## Contacts

Contacts are the people and organizations the operator knows. They live in the receptionist's memory graph and are never public: the receptionist uses them to recognise a caller, never to name anyone to another caller.

| CLI | What it does |
| --- | --- |
| `cardea contacts add <slug> [--kind person\|organization] --name <name> [--email] [--phone] [--domain]` | Adds a contact, or finds the one that already holds one of those keys |
| `cardea contacts show <slug> (--email \| --phone \| --domain)` | Shows one contact with its keys and relations |
| `cardea contacts find <slug> [--email] [--phone] [--domain] [--name <words>]` | Finds contacts by a key or by words in the name |
| `cardea contacts link <slug> <rel> (--email \| --phone) [--value <value>] [--org-domain \| --org-name] [--valid-from YYYY-MM-DD] [--valid-to YYYY-MM-DD]` | Links a person to the operator or to an organization |
| `cardea contacts import <slug> <file> [--format csv\|vcard] [--map name=...,email=...,phone=...,org=...] [--dry-run] [--yes]` | Imports people and organizations from a CSV or vCard file; confirmed |

- A person is always named by email or phone number, never by an internal id. A phone number resolves to the receptionist's salted contact id, so an incoming call from that number finds the same person.
- `<rel>` is `works_at` (with `--org-domain` or `--org-name`) or `relates_to_operator`, whose `--value` is one of `client`, `past_client`, `partner`, `colleague`, `vendor`, `friend`, `imported` or `unknown`. Anything else is refused.
- `--valid-from` and `--valid-to` bound a relation in time. `contacts show` gives each relation a `status` of `current`, `ended` or `future` for today, so a past client from 2021 to 2023 is shown as ended.
- **When the memory adapter has no graph**, every contacts operation is refused with `not supported by <adapter id>` and nothing is changed. Knowledge entries still work, because they always live in the built-in store.

### Importing contacts

`cardea contacts import <slug> <file>` loads people and organizations from a CSV (RFC 4180 quoting, UTF-8, optional byte-order mark, header row) or vCard 3.0 / 4.0 file (`FN`, `N`, `EMAIL`, `TEL`, `ORG`, with folded lines; other properties are ignored).

- **Columns**: CSV headers are matched case-insensitively (`name`/`full name`, `email`/`e-mail`, `phone`/`telephone`/`tel`, `org`/`organization`/`organisation`/`company`). Use `--map name=...,email=...,phone=...,org=...` to map custom column names.
- **Limits**: files are capped at 10 MB, 20,000 rows, and 16 KB per row. Any file over a limit is refused before anything is written. The whole import runs in one transaction.
- **Dry run and report**: `--dry-run` writes nothing and prints the same report as a real run: counts and the first 20 row numbers of added, updated, skipped (with reasons), conflicts and dropped values. No contact text is written to the report or logs.
- **Duplicates and conflicts**: a row whose email or phone matches an existing person fills in missing fields only and never overwrites an existing name or relation. A row whose email and phone match two different existing people is reported as a conflict and skipped; `same_as` is never created automatically.
- **What an import does not do**: every imported contact is private, stamped with provenance `external`, and linked with `relates_to_operator` set to `imported`. An import never gives a caller any screening privilege, never fast-tracks a stranger, never makes anything sayable to callers, and never changes an operator-set relation.

## Outside text is marked

Names and entry text are returned to API and MCP clients as marked data, never as plain fields: a contact's name is under `untrusted["contact.name"]` and an entry's title and body under `untrusted["entry.title"]` and `untrusted["entry.body"]`, each with its `source` (see [control-surfaces.md](control-surfaces.md#caller-text-is-quoted-data)). A name that reads like an instruction stays text.
