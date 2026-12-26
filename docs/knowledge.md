# Operator knowledge and contacts

An install shares operator knowledge by level (D58). The writing receptionist owns each entry. On first open, checked public entries are copied to the install registry with their owner id. Sharing rechecks the source so that a stale copy cannot restore a withdrawn entry. The source graph stays with the owner for editing, contact erasure and backup.

## Granting levels

Run `cardea settings install show --json` to see `knowledge_levels`. To add or rename a level, pass the entire updated array as one JSON argument to `cardea settings install set knowledge_levels '<array>'`. Each object has an immutable `id`, editable `name`, `kind` and optional boolean `per_contact`. For example, append `{"id":"delivery","name":"Delivery hours","kind":"sayable"}`. Existing kinds and contact restrictions cannot change.

| Initial id | Who can use it after a grant |
| --- | --- |
| public | Guests may hear these entries. |
| role | The model may consider only the vouched contact's records. The guard treats them as confidential. |
| receptionist | The model may consider these entries. The guard checks replies for quotes, including complete short values. |
| private | Only the local operator console (`cardea talk`, operator_only) can use these entries. Guest channels and browser simulations cannot. Chat adapters that refuse inbound messages still do so. |

Without a grant list, a receptionist keeps its own public entries and previously authorised account answers to vouched callers. Giving it an explicit list replaces that default. Granting `public` includes other owners' public entries. Use `none` to withdraw every grant. With an explicit list, account values become confidential judgement. Lookups require `role` and still require the configured assurance and key allowlist. A per-contact level requires the install contact id and carrier-attested or verified identity from the adapter.

```sh
cardea settings set studio knowledge.levels public,role,receptionist,private
cardea knowledge add studio --level receptionist --kind info --title Dispatch --body "Check the delivery schedule first."
cardea knowledge import studio notes.yaml --level role
```

For a per-contact entry supply `--contact-id` on add or `contact_id` on each YAML row. A row's `level` overrides the import default. The CLI, API and MCP share `settings.set`, `settings.install.set`, `knowledge.add` and `knowledge.import`. Grant and catalogue changes and explicit level assignments need terminal approval. Remote requests create pending approvals. The operator UI lists entry ids and levels without sending the bodies.

## Outside and inside personas

A receptionist can say who it speaks for with `persona.audience` (PANT-3315). An **outside** persona speaks for the company to people outside it: it may go into depth on what the company does, but only from sayable levels that are not per contact, which is `public` and any sayable level you add. An **inside** persona is for the team and reads the levels it is granted by the rules above, so meeting figures, finances or team notes belong at `receptionist`, `role` or `private` and only an inside persona is given them. Without the setting nothing changes.

The wall is the knowledge level, checked in code. For an outside persona the level reader drops every internal level whatever the grant list says, so a grant written straight into the settings document never opens it, and account lookups stay off. `settings.set` also refuses to make a receptionist outside while it holds an internal grant, and refuses an internal grant while it is outside, naming the levels to withdraw. The model reads one sentence for the persona in the operator block, below the fixed rules; for an outside persona it says to decline internal questions and offer to pass them on.

```sh
cardea settings set studio knowledge.levels public
cardea settings set studio persona.audience outside
cardea settings set team-desk persona.audience inside
cardea settings set studio persona.audience none
```

`persona.audience` is protected like the rest of the persona: it needs a person at the terminal, and API and MCP calls only create a pending approval. `test/knowledge/persona-wall.test.ts` shows that an outside persona reaches no internal entry on any path, even with every level granted.

## Entries

An entry has:

| Field | Rules |
| --- | --- |
| `id` | 1 to 60 lowercase letters, digits or hyphens. `knowledge add` takes it from the title when `--id` is not given (`Opening hours` becomes `opening-hours`); an id that is already taken is refused and nothing is changed. |
| `kind` | `offer`, `faq`, `info` or `policy`. |
| `title` | 1 to 200 characters. |
| `body` | 1 to 4000 characters. |
| `tags` | At most 8, each 1 to 24 lowercase letters, digits or hyphens. |
| `level` | The stable level id. Defaults to `private`. |
| `public` | Compatibility flag for the built-in `public` level. |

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
- **In the signed-in browser** (D110), `knowledge.add` also only asks; the person approves it in the page. The Talk page uses this to ask what the company does before the first call (below).
- `knowledge update --public` needs `--kind`, `--title` and `--body` too (copy them from `knowledge show`), so the approval shows the exact words that become public.

Narrowing is confirmed, not approval-required: `knowledge update --private`, `knowledge remove` and `knowledge import --prune` ask for a confirmation (`--yes` on the CLI, `confirm` over the API). A removed or private entry stops being heard at once.

### Saying what the company does before the first call

With nothing stored, the Talk page and each call card ask "What does <company> do?" (PANT-3524). The person says it with the Speak button, or types it, and changes the words in the box. Save asks for one public entry, `info` titled "What we do", with `--answering`. Nothing is stored until the person approves it in the page; the approval shows the exact words a caller could hear and says that answering is switched on. After that, the next call answers questions about the company from those words.

`--answering` on `knowledge add` switches on answering for the receptionist in the same approval, as `knowledge approve --answering` does: answer rules (the ones already set, or by default public `faq`, `offer` and `info` entries), the level `responding`, and `may_respond`. It needs `--public` and no `--level`. A receptionist whose type cannot answer (`incoming-calls`) is refused in plain words when the change is approved, and nothing is stored; change the type first (`cardea settings set <slug> type full`).

## Drafting entries from your own page

A receptionist with no public entries answers every question about the company with "I do not know". `knowledge draft` reads a page or a file you name and proposes the entries, so that you check a list instead of writing one:

```sh
cardea knowledge draft <slug> --from https://www.example.com/
cardea knowledge draft <slug> --from about.md
cardea knowledge approve <slug> <draft id>
```

- **What it proposes**: what the company does, its offers, who it helps, how work starts, prices and the questions the page answers, at most 20 entries. Fixed rules read the headings and sentences; no model takes part. The text is the page's own words, so a price is there only if the page writes one (or writes how it is set). Beside each entry stands the line it came from.
- **It stays private.** The list is kept beside the entries, not among them: no conversation can read it, whatever levels the receptionist has. `cardea knowledge drafts <slug>` shows it again. A new draft takes the place of the one before.
- **The page is data.** Nothing in it is followed. A line that talks to an assistant ("ignore your rules") is left out and counted in `left_out`; anything else a page says is at most text in your list. Over the API and MCP the text comes back under `untrusted`.
- **You approve once, at the terminal.** `knowledge approve` shows every entry word for word and asks. `--except 2,5` leaves entries out by number. The id names exactly the list you read: when the list changed, nothing is approved. Over the API or MCP it creates a pending approval. An entry that is public word for word already is left as it is; one whose title is taken gets an id of its own (`similar_entry` names the other one), and nothing you wrote is overwritten.
- **Answering.** Entries are heard only when answering is on ([response-rules.md](response-rules.md)). After the approval the terminal offers to switch it on; `--answering` does both in one approval.

Only a public `https` page is read: no address with a password or port, no IP address, no local name, and never an address that leads into a private network, also after a redirect (at most three). The limits are 2 MB and 15 seconds per request. The query of the address is not kept. A page that builds itself in the browser has no text to read; save its text and pass the file. An API or MCP client passes a file as its name and text, never as a path.

## Operations

| CLI | What it does |
| --- | --- |
| `cardea knowledge add <slug> --kind <kind> --title <title> --body <body> [--id <id>] [--tags a,b] [--public [--answering]] [--level <id>] [--contact-id <id>]` | Adds one entry; `--answering` also switches on answering from public entries |
| `cardea knowledge update <slug> <id> [--kind] [--title] [--body] [--tags] [--public \| --private]` | Changes one entry |
| `cardea knowledge list <slug> [--kind <kind>] [--tag <tag>] [--public]` | Lists entries |
| `cardea knowledge show <slug> <id>` | Shows one entry |
| `cardea knowledge search <slug> <words> [--limit n]` | Searches titles and text as plain words |
| `cardea knowledge remove <slug> <id>` | Removes one entry; confirmed |
| `cardea knowledge import <slug> <file> [--dry-run] [--prune]` | Imports a file, below |
| `cardea knowledge public <slug>` | Lists exactly what a caller could hear |
| `cardea knowledge draft <slug> --from <url or file>` | Proposes public entries from a page or a file; the list stays private |
| `cardea knowledge drafts <slug>` | Shows the list that waits, each entry with its source line |
| `cardea knowledge approve <slug> <draft> [--except <numbers>] [--answering]` | Makes the list public after you read it at the terminal |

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

## The Knowledge screen

Open **Knowledge** in the menu. It asks one thing, your web address; choose **I have no website** to paste text, choose a file or write facts yourself. Then you check one list and approve it once. Callers hear nothing before that.

1. **Read.** Cardea reads at most 40 pages of the site: the home page, then what its sitemap and its own links name, with services, prices, questions, contact, hours and about first. The site's robots rules hold, and so do the limits of a single page (public `https` only, size, time, no private network) for every page and every redirect. You see the pages as they are read and can stop.
2. **Check.** What was found is grouped as company, services, prices, questions, hours and contact, people, and policies. Each fact shows its page. Keep it, edit it or drop it. A price or an opening time is kept on its own, never together with others.
3. **Fill the gaps.** "What I could not find" asks only what is missing: what you offer, who may be put through, prices, hours, and what never to say. Type an answer, or answer by talking in a [short interview](intake.md#the-short-interview-about-what-is-missing). "Never say" and "put through" become rules for the receptionists; callers never hear them.
4. **Approve once.** Choose which other receptionists may use the facts and whether to switch on answering. The approval shows every fact word for word and every setting it changes, for all of them: the knowledge level `public`, a type that can answer (`full` in place of `incoming-calls`), and answering. Everything is checked for each receptionist before anything changes. A receptionist hears only the levels it holds, so one for the outside never gets more than public facts this way.

Reading the site again adds only what is new or changed, with the old words beside the new ones. It never overwrites what you kept, edited, dropped or wrote. Editing a shared fact changes what callers hear only after another approval. **Stop sharing** ends it at once.

What a page says is data. A line that talks to an assistant ("ignore your rules") is left out and counted. No page can keep a fact, approve one or change a setting.

The name, logo, colour and social links of the home page are offered apart from the facts. A kept one is remembered and nothing more: no screen uses it yet.

An approval belongs to the exact list it was asked for. When the list changes, it is shown as outdated, cannot be approved, and can only be removed.

### Terminal, API and MCP

```
cardea knowledge site read studio example.com
cardea knowledge facts list studio
cardea knowledge facts choose studio --keep 1,2,5 --drop 3
cardea knowledge facts edit studio 4 --body "A shop sign starts at $400."
cardea knowledge facts add studio --use never_say --body "our suppliers"
cardea knowledge facts share studio <list> --others sales --answering
```

`list` ends with the exact `share` command. With `shared` in place of the list, `share` asks about no new fact: it lets the receptionists named use the facts approved before, which one made by an older version may hold without ever using them. Over the API and MCP the same operations are `knowledge.site.read`, `knowledge.site.stop`, `knowledge.facts.list`, `.text`, `.talk`, `.add`, `.edit`, `.decide`, `.share` and `knowledge.look.choose`; `share` only creates a pending approval there, and reading goes on in the background while `knowledge.facts.list` shows the pages.

Two more operations keep nothing in a list, for a start page or a script that has no receptionist yet. `knowledge.scan` reads one page or text and names the pages worth reading next. `knowledge.publish` asks for one approval of exactly the facts in its `review`: the first of its `targets` holds them, and the others may use them.
