# Cardea, the pre-booking receptionist god

In Pantheon, **Cardea** is the front desk that takes the first call 100% of the time. She conducts the initial conversation with inbound visitors, vets who they are and what they actually want, files pure networking/partner/vendor contacts cleanly into **Rolodex** with zero calendar time burned, and only graduates verified VIPs, active pipeline contacts, or genuinely qualified buyers onto your calendar — complete with instant **Call Openers**, a **1-screen Cheatsheet**, and an internal-only **Pre-Call Dossier** copied straight into your linked calendar description or inbox.

## Why Cardea (Mythology & History)

In Ovid's *Fasti* (Book VI, lines 101–130), **Cardea** is the Roman goddess of the **hinge and threshold** (*cardo*). **Janus**, god of doorways, entrusted her with sovereign power over the hinge — *"to open what is shut, and to shut what is open"* — specifically so she could stand guard at the threshold, admit welcome guests, and keep out night-vampires (*striges*) that drained the household while people were occupied.

That gives Pantheon an exact architectural triad:
- **Janus** (`:8726`) owns the **doors and portal** (the UI shell and navigation).
- **Portunus** (`:7802`) owns the **keys and vault** (secrets and credential brokering).
- **Cardea** (`:8752`, proposed) owns the **hinge and front desk** — taking first contact, deciding who crosses onto your calendar, filing casual contacts into Rolodex, and keeping time-vampires outside the door.

> **Name status:** Confirmed (`cardea`, 2026-12-07).

## The problem she solves

Public booking links (`cal.com/...`, Calendly, embedded site widgets) have an asymmetric cost problem:

1. **Zero-cost calendar hijacking.** Cold BDRs, ghostwriting agencies, and white-label partner recruiters grab 30-minute blocks with a 3-word note like `"Partnerships discovery call"` and zero prior relationship.
2. **Unnecessary "let's connect" calls.** Many legitimate networking contacts, agencies, and fractional peers really just want to be on your radar as a Rolodex connection — they do not need 30 minutes of live calendar time when an AI receptionist can capture their profile, capabilities, and referral fit cleanly in 2 minutes.
3. **Walking in blind.** Even legitimate meetings arrive on the calendar stripped of provenance, openers, and pre-work — forcing last-minute detective work across email, LinkedIn, CRM, and WHOIS.
4. **Inbox & identity leakage.** Public booking embeds often expose private organizer email addresses or bleed unvetted invites straight into protected client-only calendars.

## What Cardea does

1. **Takes the first call 100% (chat-first front desk; voice via Echo later).** Public visitors talk to Cardea instead of seeing an ungated calendar picker. She greets them warmly, clarifies what they need, and gathers concrete scope, company context, and referral provenance.
2. **Resolves provenance & trust in seconds.** Cross-checks **Rolodex** (contacts/clients/VIPs), **Suada** (sales/lead pipeline), **GigRadar** (job/recruiter pipeline), **Mnemosyne** (prior memory), and allow/blocklists. Known clients, warm referrals, and active pipeline contacts fast-track immediately.
3. **Runs automated OSINT & fit vetting on strangers.** Inspects domain registration age (RDAP), DNS/MX alignment, live company site footprint, claimed vs. actual business model, and cold-pitch / reseller / mismatch red flags.
4. **Enforces a 5-way routing policy.**
   - **`FAST_TRACK` / `APPROVE`**: verified VIP, active pipeline match, or high-signal qualified buyer with concrete scope → mints a single-use, expiring, pre-filled booking link in the right tier (`intro`, `client`, `vip`).
   - **`ROLODEX_ONLY`** *(first-class outcome)*: networking intro, potential future partner, agency peer, or "let's stay in touch" contact with no live project → Cardea completes the first call herself, logs their vetted profile + referral fit straight into **Rolodex** + **Mnemosyne**, and wraps up warmly with **zero calendar time spent**.
   - **`CLARIFY`**: plausible but underspecified ask (e.g. `"Partnerships"` with no details) → Cardea asks 1–2 concise clarifying questions in chat before deciding between `ROLODEX_ONLY`, `HOLD_FOR_REVIEW`, or `APPROVE`.
   - **`HOLD_FOR_REVIEW`**: gray-area or notable-but-unverified requester → parks booking and sends a 30-second dossier card to **Consus** / **Janus** with 1-click `Approve 15m/30m`, `File to Rolodex Only`, `Ask Async`, `Decline`, or `Block Domain`.
   - **`DECLINE_OR_REDIRECT`**: cold vendor pitch, reseller spam, or contradictory shell domain → polite async dropbox redirect; never touches the calendar.
5. **Delivers Call Openers, Cheatsheet & Pre-Call Dossier straight into your calendar or inbox.** For every meeting that earns a calendar slot (plus any external booking caught via Retrofit Shield), Cardea generates:
   - **Call Openers** (tailored opening line, 30-second bridge, and 5-minute polite exit script)
   - **1-Screen Cheatsheet** (provenance, company reality check, red flags, 3 sharp questions)
   - **Direct link to full notes & pre-work**
   - Automatically copies that compact block + notes link into your **linked private/companion calendar event description** (never guest-visible) and/or **emails it to your linked inbox** before the call.
6. **Feeds outcomes back into Pantheon.** One-click post-call dispositions update Rolodex, Mnemosyne, Suada/GigRadar, and Cardea's domain reputation ledger.

## Where she sits in Pantheon

| Sibling god | Relationship |
|---|---|
| **Janus** (`:8726`) | Operator UI portal — renders Cardea's pending-request queue, vetted calendar dossiers/cheatsheets, and policy/blocklist controls. |
| **Portunus** (`:7802`) | Secrets & credential vault — holds Cal.com API keys, Google Calendar/Gmail OAuth tokens, and enrichment keys; never exposed to LLM context. |
| **Heimdall** (`:4870`) | Health-aware LLM lane router — routes first-call chat, OSINT synthesis, and classification across available model lanes. |
| **Rolodex** | Contacts & relationship SSOT — lookup for VIP/client/referrer fast-tracking and primary destination for `ROLODEX_ONLY` contacts and post-call touchpoints. |
| **Mnemosyne** (`:8477`) | Long-term memory — recall prior interactions/notes on a person or company; remember approved dossiers, Rolodex intakes, and debriefs. |
| **Consus** (`:8722`) / **Votum** | Human sign-off & approval quorum — surfaces gray-area booking decisions for 1-click operator approval. |
| **Echo** (`:8750`) | Voice god — future voice transport so Cardea can take first calls by voice as well as text chat. |
| **Suada** | Outbound/inbound lead funnel — identifies whether an inbound visitor matches an active prospect, referral partner, or offer campaign. |
| **GigRadar** (`:3015`) | Job & gig pipeline — identifies recruiters, hiring managers, and companies tied to active applications, and shares the Call Openers + Cheatsheet + Calendar/Email delivery format. |
| **Argus** (`:4327/4328`) | Observability — OTEL traces for intake latency, vetting accuracy, Rolodex conversions, and calendar hours saved. |
| **Vesta** / **Vulcan** | Config registry & repo/service provisioning when Cardea is tacked into `pantheon-v2`. |

## L2 Service Contract (proposed)

- **Service ID**: `cardea` (`type: "service"`, `transport: "http"`, `api_version: "v1"`)
- **Proposed port**: `CARDEA_PORT` (default `8752`, loopback/internal compose network; public intake routes exposed exclusively through `pantheon-v2` edge allowlist or marketing-site server proxy)
- **Health endpoint**: `GET /health` → `{"status":"ok","service":"cardea","version":"..."}`
- **Multi-brand native**: every intake surface, policy set, calendar connection, and sender identity is scoped by `brand_id`.

## State

**Preface & deep-dive complete (pre-code).** Queued to tack into `pantheon-v2` and enter Minerva / `plugin-hive` planning as soon as Ariadne finishes.

- [`KICKOFF.md`](KICKOFF.md) — scope, vertical slices (S0–S6), hard lines, and Pantheon tack-on checklist
- [`docs/deep-dive/00-preface.md`](docs/deep-dive/00-preface.md) — problem anatomy, first-call chat + Rolodex-only model, 6-stage pipeline, openers/cheatsheet/dossier contract
- [`docs/deep-dive/01-architecture-and-contracts.md`](docs/deep-dive/01-architecture-and-contracts.md) — system boundaries, threat model, API/MCP/webhook contracts, Cal.com/Google Calendar/Email adapters, data schema, and Pantheon manifest
- [`docs/deep-dive/02-decisions-and-open-questions.md`](docs/deep-dive/02-decisions-and-open-questions.md) — locked founder decisions D1–D8
- [`docs/deep-dive/03-oss-voice-telephony-and-cost-model.md`](docs/deep-dive/03-oss-voice-telephony-and-cost-model.md) — OSS true voice AI receptionist, phone number provisioning, unit cost model, no-show circle-back, and standalone vs. Pantheon mode

## Quickstart

Requires Node 24.15 or later (`.npmrc` sets `engine-strict=true`, so `npm ci` fails at once on an older Node). From a clean clone, with `node_modules/.bin` on your `PATH` (`export PATH="$PWD/node_modules/.bin:$PATH"`; `npm ci` links the `cardea` CLI there):

```sh
npm ci && npm run build
cardea version                                   # 0.1.0-dev.0
cardea start &                                   # 127.0.0.1:8752
curl -s http://127.0.0.1:8752/health             # {"status":"ok","service":"cardea","version":"0.1.0-dev.0"}
npm test -w @cardea/conversation -- boundary     # passes
npm test -- no-workflows gate-summary            # passes
npm run verify          # VERIFY OK <commit>
scripts/gate-summary
```

Without the `PATH` change, `npm run -s cardea -- <command>` runs the same CLI.

`CARDEA_HOST` (default `127.0.0.1`, loopback only) and `CARDEA_PORT` (default `8752`) set where the operator service listens. On a Node older than 24.15 the `cardea` command stops at once with "Cardea needs Node 24.15 or newer; found …". In this slice `start` uses no instance home; that arrives in F3a.

## First run

`cardea init` is the setup wizard: it creates the instance home, the registry, the operator token and the first receptionist. Three answers set it up (the slug, the brand callers hear and a one-line blurb); press Enter through the rest. `cardea receptionist add <slug>` runs the same wizard for another receptionist and `cardea receptionist list` lists them. Run them after the Quickstart build, with the instance home outside any git repository:

```sh
export CARDEA_HOME="$(mktemp -d)"
cardea init                                      # asks: slug, brand, blurb, then Enter through the rest
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." --record-audio
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." --record-audio   # exists, changes nothing
cardea receptionist add personal --yes --brand "Example Studio" --blurb "Personal calendar." --no-record-audio
cardea receptionist list                         # studio, personal: slug, brand, state
cardea settings show studio                      # type, level, recording choice, the adapter of each capability
ls -l "$CARDEA_HOME" "$CARDEA_HOME/receptionists/studio"    # 0700 dirs, 0600 files
CARDEA_HOME=./inside-checkout cardea init --yes --receptionist x --brand B --blurb b --record-audio   # refused
```

The wizard asks, in order: the identity, the type of receptionist, one adapter for each capability the type uses that has an adapter in this version (Enter means none, or the built-in one where there is one), whatever the chosen adapters need, and whether to record call audio. It then shows a review and creates nothing before you confirm. A capability with no adapter yet is listed as "not available in this version" and skipped. Setup never turns responding on: a new receptionist does not answer on its own until you turn that on yourself afterwards.

Two ways to run it without typing at a terminal:

- `--yes` asks nothing. The flags are the answers (`--receptionist` or the `<slug>` argument, `--brand`, `--blurb`, `--type`, and `--record-audio` or `--no-record-audio`); every other question takes its default. The recording question has no default, so a script must pass one of the two flags; without it the run stops, names the field and creates nothing.
- Answers piped in, one per line, are read as if typed, and an empty line is Enter: `{ printf 'studio\nExample Studio\nDesign consulting.\n'; yes ''; } | cardea init`. If the input ends before the last question, setup is cancelled and nothing is created.

A protected value (a provider key, for example) is typed at the wizard's masked prompt in a terminal and stored only in `secrets.env` in the home (mode 0600): never in settings, the audit, a log or any output. No flag takes one, an answer may not hold one, and one is never read from piped input. If anything fails while a receptionist is being created, nothing of that run remains: the receptionist is removed and so are the protected values that run stored, while values that were there before are left as they were; the message names the step that failed. If the process is killed after the receptionist is registered but before its last protected value is stored, the half-made receptionist shows as `blocked` (`setup_incomplete`), never `ready`; the next `cardea init`, or `cardea receptionist add` with the same slug, removes it before creating anything. A receptionist whose adapter requires a protected value that is missing is reported by the adapter check as a failure ("required secret missing") with the fix.

`init` prints the resolved home, what it created, what already existed, the capabilities that have no adapter yet, anything the check after setup found wrong, and one next command; it never prints the operator token. Without `CARDEA_HOME` or `--home` the home is `cardea` under the XDG data directory. A second `init` leaves everything as it is and says what exists. Each receptionist gets its own directory `receptionists/<slug>/` with its own `cardea.db`, `secrets.env` and `adapters/`; two receptionists may share a brand and stay separate. A home inside a git work tree is refused, and every error names the fix.

If `init` or `receptionist add` is interrupted, run the same command again; that is the recovery path. A half-built work directory (`receptionists/.tmp-<slug>-<random>`) left by the interrupted run is removed, and the removal is recorded in the install audit. If the run got as far as the receptionist's own directory but not its registry entry, the next run of that slug adopts the directory instead of building a new one and says so: `recovered: receptionist` from `init`, `recovered: true` from `receptionist add`. "Recovered" means the receptionist keeps the id, brand and blurb it was built with; nothing is created twice and the answers of the second run are not applied. One kind of directory is never adopted: one left by a run that still had protected values to store. It holds a `setup.pending` file and none of its values was stored, so the next run removes it, records the removal in the install audit and builds the receptionist again from its own answers. A directory is adopted, or removed in that way, only when it provably belongs to this instance: its database carries this instance's id and a receptionist id no other receptionist uses, everything in it is owned by the current user, directories are `0700` and files `0600`, and it holds no symlink. Any other directory in the way, including a receptionist directory copied from another instance, is refused with its path and the reason, and is never deleted or changed: move it aside or choose another slug.

## Talk to a receptionist (`cardea talk`)

`cardea talk <slug>` holds one text conversation with a receptionist in the terminal: you type as the caller, the receptionist answers, and the conversation goes through the same host, engine, forwarding gate, output guard and monitor as a phone call. It never dials: a forward ends as `would forward to <label>`. Ctrl-D or Ctrl-C hangs up. When the conversation ends it prints one outcome line (`message taken (no fit)`, `would forward to Studio desk`, `ended (caller hung up)`) and, for a taken message, the stored fields. A reply that would read out the fixed rules, the operator's segments and fit criteria, a target's number or the model key is replaced by a fixed refusal line, and a stored field that holds any of them prints as `(withheld)`. A caller who repeats themselves, or gets the same reply three times, is handed off to a message.

```sh
cardea talk studio --config ./screening.json                       # type as the caller
cardea talk studio --config ./screening.json --caller "Riley"       # memory follows the caller label
cardea talk studio --config ./screening.json \
  --script apps/receptionist/test/fixtures/conversations/fit-forward.convo.yaml   # replay a fixture, no model
```

- `--config <file>`: the screening settings as JSON, with the fields in `docs/screening.md` ("What the operator sets"). Required until the setup wizard stores them per receptionist.
- `--caller <label>`: who you are playing (default `console`). The contact is a claim, so it is never remembered.
- `--script <file>`: replays a conversation fixture (format in `docs/screening.md`) instead of reading the terminal, and needs no model.

No flag takes a secret. Until the setup wizard sets up the model, a typed session reads it from the environment, for this check only: `CARDEA_TALK_PROVIDER` (`openai`, `anthropic`, `google` or `openai-compatible`), `CARDEA_TALK_MODEL`, `CARDEA_TALK_API_KEY` and, for `openai-compatible`, `CARDEA_TALK_BASE_URL`. A session runs under the engine's limits for a first live number (5 minutes, 30 turns, replies of at most 320 characters; see `packages/conversation/README.md`, "Safety checks in this version"), except that a terminal session allows 60 seconds of silence before the silence limit takes a message. `talk` is an interactive session, not an operation, so it is listed in `src/operations/exclusions.ts` and has no API or MCP form.

## Operator UI

The operator UI (`apps/operator-ui`, details in `docs/operator-ui.md`) is a static app meant to be served by the operator listener under `/ui/`; the listener does not serve it yet (planned in the operator UI plan).

**Install it.** The UI installs as an app: on a computer, open it at the loopback address (`http://127.0.0.1:8752/ui/` once the listener serves it) in Chrome or Edge and use the install icon in the address bar, or the "Install" link in the top bar; on Android use the browser menu, "Install app"; on an iPhone or iPad use Safari's Share button, "Add to Home Screen". Browsers install apps and show notifications only on a secure address. Loopback counts; a phone reaching your computer over the network does not, so a phone needs an https address of your own in front of the operator listener. Over plain http the UI still works as a page.

**Call alerts.** When a call starts on the selected receptionist, a banner shows above every screen and the tab title changes; this needs no permission and works everywhere. If you turn on call notifications (the button on the "Install" page; the browser asks only then, never on load), a notification "Cardea: a call has started" names the receptionist and never the caller; clicking it opens the live panel. An optional short tone can be turned on on the same page. Alerts work while the UI is open or in the background, not when it is closed.

## Development

The code lives in two npm workspaces: the engine `packages/conversation` (`@cardea/conversation`) and the application `apps/receptionist` (`@cardea/receptionist`).

`npm run verify` runs `scripts/verify`, every local check in order, and stops at the first failure: `npm ci --ignore-scripts`, lint (Biome), typecheck, build, then the tests of all workspaces, then `npm run scan`. On success its last line is `VERIFY OK <commit>`.

`scripts/gate-summary` merges `origin/dev` into the current branch (it stops on a conflict), runs `scripts/verify` and prints the Pantheon gate block with the full `origin/dev` and `HEAD` shas. It needs a clean working tree; push the merged `HEAD` afterwards so the PR head matches the block. Cardea runs no GitHub Actions (D44): `test/repo/no-workflows.test.ts` fails if a `.github/workflows` directory or any YAML file with a top-level `on:` key appears.

`npm run scan` (`node scripts/scan.mjs`) is the personal-data scan. It reads every tracked file (`git ls-files`), prints `path:line rule` for each personal address, private URL host, calendar URL, credential prefix, host path or absolute path, and exits 1 on any hit. There is no allowlist; only the placeholders `example.com`, `example.org` and `.test` hosts (and the other reserved names such as `.invalid`) pass. `--staged` scans the staged content instead. Private names you never want committed go in a denylist file, one per line, named by `CARDEA_SCAN_DENYLIST` or `--denylist <file>`. The file must live outside the repository (the scan refuses one inside the work tree) and its entries are never printed: a hit shows only `path:line denylist`. The rules are in `scripts/scan-rules.mjs`.

`npm run scrub:host-paths` (`node scripts/scrub-host-paths.mjs`) rewrites known host roots to placeholders in every tracked file, the same way every time; a second run changes nothing. The prefix table at the top of the script is the one source: the scan's `host-path` rule reads it too. `npm run scrub:host-paths -- --check` rewrites nothing, lists the offending files one per line and exits 1 when there are any; file arguments limit either mode to those files. The scrub never writes outside the repository and skips symlinks.

`npm run hooks:install` sets `core.hooksPath` to `scripts/hooks`. Its pre-commit hook runs `scan --staged` and the scrub `--check` on the staged files and refuses the commit when either fails. The hook is a convenience, not a control: `git commit --no-verify` skips it, and a clone without `hooks:install` never runs it. The scan in `scripts/verify` is the check that counts.

Single steps: `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`.

Cardea is MIT-licensed (`LICENSE`). Pull requests follow `.github/pull_request_template.md`: the ticket, the tail of `npm run verify`, the gate summary and the demonstration output; `.env.example` lists the settings by name only.

Set `TMPDIR` to a scratch directory outside the repository before running the tests (`export TMPDIR=/path/to/scratch`): they copy the engine source, the repository and the scripts into temp directories to prove the checks fail on planted violations.

Slugs become paths only through `apps/receptionist/src/store/slug.ts`: call `parseSlug`, then `containedReceptionistDir` (which refuses symlinks and anything that resolves outside `<home>/receptionists/`), and create a directory with `makeReceptionistDirExclusive`. `test/store/slug.test.ts` fails if any other module joins the `receptionists` directory name with a variable.

### Instance home

The instance home is resolved in this order: the `--home` flag, `CARDEA_HOME`, then `cardea` under the XDG data directory (`$XDG_DATA_HOME`, else `$HOME/.local/share`). A home whose real path (symlinks followed) is inside this checkout or any git work tree is refused, so receptionist files and secrets cannot be committed by accident. Under `CARDEA_TEST=1` the XDG default is refused too; the vitest setup gives every test a fresh `CARDEA_HOME` under a scratch `TMPDIR` and removes it afterwards.

Private-mode rule: Cardea sets `umask 077` before it creates any file, creates directories with mode 0700 and files with mode 0600 at open (`mkdirPrivate` and `openPrivate` in `apps/receptionist/src/home/guards.ts`), and never fixes a mode afterwards with a chmod. The operator token is 32 bytes from `crypto.randomBytes`, written with `O_EXCL` to a temp file in the home and renamed to `CARDEA_OPERATOR_TOKEN` in `<home>/secrets.env`; it is never printed or logged.

Secret values: a secret is any single line, so a provider key with `=`, `/` or `+` is stored as it is typed; only a line break or a NUL is refused. `secrets.env` holds one `NAME=value` line per secret, where the value is everything after the first `=`. When that form would change the value (a space or tab at either end, a control character), Cardea writes `NAME=="..."` instead: a second `=` and the value as a JSON string. Files written by earlier versions read as before.

### Store and migrations

The store layout: `<home>/instance.db` is the registry (receptionists, their `ready` or `blocked` state, the instance id, `system_audit`), and each receptionist has its own `<home>/receptionists/<slug>/cardea.db` (`profile`, `audit_log`, `meta`, `settings`, `adapter_kv`). Only `apps/receptionist/src/store/sqlite.ts` imports `node:sqlite`; everything else uses its Promise-returning `Store`, which refuses `ATTACH`, so a receptionist's handle reaches only its own file. A receptionist file opens only if its `application_id`, receptionist id and instance id match. Migrations are forward-only: `src/store/migrations/{registry,receptionist}/NNNN_name.sql`, applied in order, each in a transaction, recorded in `schema_migrations`. Never edit a shipped migration; add the next number. A receptionist whose migration fails is set to `blocked` and the others still open. `npm run build` copies the `.sql` files into `dist/` (`scripts/copy-assets.mjs`).

### Operations

Every operator action is one operation in the registry `apps/receptionist/src/operations/index.ts` (D27). An operation (`src/operations/types.ts`) has a dotted unique name, a static description written as a string literal, Zod input and output schemas, a non-empty scope list (`read`; `read_sensitive` for caller text such as messages and transcripts; `write` or `admin` for anything that changes state), an optional confirmation and a handler. Handlers reach core code only through `ctx.services`. The output schema never has a field that can carry a secret; `registry.invoke` parses the input and the output, so a handler cannot return anything undeclared. An optional `next` field in the output is printed as the `Next:` line.

To add an operation: define it under `src/operations/ops/`, list it in `ALL_OPERATIONS` in `src/operations/index.ts`, then expose it on the CLI from a command module in `src/cli/commands/` that exports `registerCommands(program)` and calls `registerOperationCommand(parent, operation, { name, arguments, options })` (`src/operations/commander.ts`). The helper maps arguments and flags to the input, adds `--home`, `--json` and `--yes`, asks for confirmation where the operation needs it (`--yes` only satisfies a confirmation marked `scriptable`), calls the handler through the registry and prints the result with `src/cli/output.ts`.

Never put logic in a command. A command module may import only `commander`, `src/operations/`, `src/cli/output` and `src/cli/prompt`. `test/operations/thin-wrappers.test.ts` fails on any other import, and on any command that wraps no registered operation unless it is listed with a reason in `src/operations/exclusions.ts`.

### Settings

Each receptionist has one settings document, stored in its own file: a type, a level (`basic` or `responding`), `response_rules` (with `may_respond`), the reserved `recording` and `safety` blocks, and the adapter of each capability. A new receptionist gets the settings of its type (`incoming-calls`, `full` or `internal-call-centre`; `apps/receptionist/src/settings/presets.ts`). Whatever the type, `may_respond` starts as `false`: a person turns responding on. Memory starts as `memory.builtin` and every other capability has no adapter, except that `internal-call-centre` starts without a memory adapter because its setup asks which one to use.

```sh
cardea settings show studio                                   # every setting and the adapter of every capability
cardea settings set studio level responding --yes             # raising the level needs a confirmation
cardea settings set studio response_rules.may_respond true --yes
cardea settings set studio recording.audio_default false      # true, false or unset
cardea settings adapter studio memory none --yes              # <slug> <capability> <adapter-id|none>
cardea settings install show
cardea settings install set public_base_url https://cardea.example.com
```

- `settings set` takes `type`, `level`, `response_rules.may_respond`, `recording.audio_default`, `recording.per_call_override` and `recording.announce`. Any other key, a value the key does not allow, or a document the schema rejects fails naming the problem, and nothing changes. Setting `type` changes the label only; it does not apply the type's other values again.
- Raising `level` to `responding` and setting `may_respond` to `true` need a confirmation: a person at the prompt, or `--yes`. Lowering either needs none.
- `settings adapter` always asks for a confirmation, because it states what a change of adapter means: the data of the adapter in use until now stays at rest where it is and is not read, and the new adapter receives all writes from now on. The adapter must be registered for that capability and its own settings schema must accept its settings; an adapter with required settings is set up by the setup wizard. `secrets` is always `secrets.local`.
- The `recording` block is reserved and has no effect yet. `audio_default` is "not chosen" until someone chooses; there is no silent default for audio. `announce` cannot be `false` while `audio_default` is `true`. The `safety` block is shown and cannot be set here.
- `settings show` prints no secret. A rule block inside `response_rules` that belongs to another feature is shown by name and version only, and an adapter settings field whose name says it holds a credential is shown as `[redacted]`.
- Every change writes one row to the receptionist's `audit_log`: the key, the surface (`cli`) and the OS user, how the confirmation was given (`prompt` or `yes-flag`), and the value before and after only for `type`, `level`, `may_respond`, the recording flags and adapter ids. No other setting value and no secret is written. The values seeded at creation are audited too, marked `seeded`.
- Every change bumps `meta.settings_revision` in the receptionist's file. A running service reads the settings and the revision on each request, so it sees a change made by the CLI on the next one.
- The install-level setting `public_base_url` is stored in the registry file. It must be an `https` URL with no credentials, query or fragment. When the public listener is on, `doctor` checks the stored value; the environment variable `CARDEA_PUBLIC_BASE_URL` is used only while none is stored.

The migrations behind this are `src/store/migrations/receptionist/0003_settings.sql` and `src/store/migrations/registry/0002_install_settings.sql`. A home made by an earlier version is upgraded in place the next time it is opened, and a receptionist that predates settings reads as the default type until its first change stores them. The settings operations are `settings.show`, `settings.set`, `settings.adapter`, `settings.install.show` and `settings.install.set`. Not wired yet: the resolver still uses this version's fixed adapter choice, the start check that blocks a receptionist whose stored settings name an unknown adapter is a function (`checkStoredSettings`), and the `doctor` finding for `public_base_url` is a function (`installDoctorFindings`) until the `doctor` command exists.

### Adapters

Every outside capability sits behind an adapter. There are ten capability ids: the engine declares `secrets`, `memory`, `llm`, `stt` and `tts`, and the application reserves `channel`, `numbers`, `voice_runtime`, `calendar` and `email` (`apps/receptionist/src/capabilities.ts`). The adapters of a build are one static list, `ADAPTERS` in `apps/receptionist/src/adapters/index.ts`; `apps/receptionist/src/core/main.ts` builds the registry and the resolver from it and is the only module that does.

[`docs/adapters.md`](docs/adapters.md) is the contract for adapter authors: the capabilities, the descriptor, the scope and its secrets, the key grammar, the lifetime rule, the conformance harness and the limits. Adapters are trusted in-process code, and there are no adapters outside this repository.

Three limits an operator must know about adapter secrets (`secrets.local`):

- Mode 0600 on `secrets.env` and on a `_FILE` file protects against other local users only, not against root or anything that runs as the same user.
- Nothing is encrypted at rest. Deleting a secret is not secure erase.
- A secret passed as an environment variable shows in `/proc/<pid>/environ` and in `docker inspect`.

```sh
cardea adapters list                   # the ten capabilities, each with its adapters
cardea adapters show secrets.local     # settings fields, declared names, wizard steps, doctor
cardea adapters check studio secrets   # <slug> <capability>: the doctor findings and a probe round trip
cardea doctor                          # includes the adapter findings and each install-default use
```

- `adapters list` prints one row per adapter under its capability. `active` is the adapter in use, `alternative` is one registered beside it, and "not available in this version" means no receptionist can use that capability yet: either the build has no adapter for it, or its adapters are registered but cannot be chosen until receptionist settings exist. In this version only `secrets` is available, and it is always `secrets.local`; no command or setting changes that.
- `adapters show <adapter>` prints what the adapter declares: its settings fields, the names and purposes of the secrets it uses, its wizard steps and its doctor check. It never prints a value.
- `adapters check <slug> <capability>` resolves the adapter that receptionist uses, runs its doctor and, when the adapter declares the name `PROBE`, sets it, reads it back and deletes it again. It writes nothing else; a `PROBE` value the receptionist already had in `secrets.env` is put back and an install default is left alone. A capability with no adapter is reported as "not available in this version" and is not an error; a failing finding exits non-zero and names the fix.
- Adapter checks use no network. A doctor check that throws becomes a warning naming the adapter, and the others still run. Every finding is redacted before it is shown. A secret that a receptionist reads from the install default (the `_install` scope) because it has no value of its own is listed as a note, per adapter and name.

The adapter part of `doctor` is `createAdapterMechanism().doctor(home)` in `apps/receptionist/src/core/main.ts`; the `doctor` command and the loading of command modules by the `cardea` binary arrive with the first-run and service commands, so until then the adapter commands run through `registerCommands` in `apps/receptionist/src/cli/commands/adapters.ts`, as the tests do.

Each time the resolver selects an adapter for a session it writes an `adapter_selected` row to that receptionist's `audit_log`, with the session id and the adapter id.

Two tests keep the mechanism static and isolated (`apps/receptionist/test/boundary/`): no file under `src/adapters/` imports from `core/`, `http/`, `cli/`, `home/` or `store/` or names the registry or the resolver (the one written exception is `secrets.local`, which opens its file with the private mode from `home/guards`), no module but `core/main.ts` calls `createRegistry` or `createResolver`, and nothing under `src/` loads a module with `import(` or `require(`, finds adapters by listing a directory or reads an adapter path from the environment. The CLI entry's own `import(` calls, which wait for the Node version check, are the one exception: literal paths, none of them an adapter. To add an adapter, import its descriptor in `src/adapters/index.ts` and name it in `ADAPTERS`.

### Messages and call records

Each receptionist keeps its calls, their turns and the messages taken in its own `cardea.db` (migration `0004_calls_messages.sql`); nothing reads across receptionists. A call is written once, in one transaction at call end, by `recordCall` in `apps/receptionist/src/calls/sqlite-store.ts` (the outcome sink of the call host): the call row, its turns (none when recording was off, only those before the stop when it was stopped), the message and a `call_recorded` audit row holding ids, the outcome kind and the runtime and model ids, never text. Nothing is written during the call.

```sh
cardea messages list <slug> [--unread]   # newest first, with ids
cardea messages show <slug> <id>
cardea messages read <slug> <id>   # marks it read; audited as message_read
cardea calls list <slug>
cardea calls show <slug> <id>   # summary and transcript need read_sensitive
```

Every command takes `--home` and `--json`. What a caller said (caller name, callback number, reason, note, summary, transcript text) is untrusted data: the operations mark those fields, plain-text output prints them quoted and escaped under a `Quoted caller text:` header after the other fields, and the API and MCP return them in a separate `untrusted` field (see `docs/control-surfaces.md`). Retention and deletion of these records come in E5; until then they are kept.

Before opening a PR:

1. Run `scripts/verify` (or `scripts/gate-summary`, which also merges `origin/dev`) and push.
2. Open the PR against `dev` and name the ticket in its body (`Resolves PANT-1234`).
3. Paste the gate block from `scripts/gate-summary` into the PR body.
