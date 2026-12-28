# Cardea, the pre-booking receptionist god

Cardea is an open-source AI receptionist that you pull down and run yourself. It joins phone calls and meetings, screens the other party in a back-and-forth conversation, then forwards the call, books a time or takes a message. It runs standalone, with no other services (D9): one install holds several receptionists, each with its own settings, secrets, memory and store (D10), and every outside capability (phone numbers, models, speech, memory, calendar) sits behind interchangeable adapters chosen in a setup wizard (D16, D17). There are no customer accounts, billing or metering here; hosting many customers is a separate wrapper product (D8). Pantheon, the operator's agent platform, is an optional later tie-in, not a requirement.

## What sets it apart

- **Remembers callers.** It knows who called before and what about, and that memory stays in your install.
- **Answers from what you checked.** It learns from a page or a file you give it (`cardea knowledge draft`), and you check the list before it uses any of it.
- **Sits in your meetings.** It joins the meetings it is invited to, with its own face and voice, and takes notes.
- **Follows your rules.** You decide who gets through, whether it books on its own or asks you first, and what sellers hear.
- **Run by you.** It runs on your own computer or server. Switching answering on, keys and other important changes wait for your yes.
- **Works with your AI.** Claude or another assistant can work with it over MCP (`cardea mcp`, read-only by default) or the operator API; an important change it asks for waits for a person. In the app: Settings, Works with your AI. Details in [`docs/control-surfaces.md`](docs/control-surfaces.md#mcp-server).

## Install in five minutes

**On a Mac, without Terminal:** download `Install-Cardea-<version>.zip` from the newest [release](https://github.com/mdostal/cardea/releases), double-click it, then open **Install Cardea** and press Install. It does the same as the line below and opens Cardea in your browser, signed in. [`docs/install-mac.md`](docs/install-mac.md) shows each click, including the one macOS asks for the first time.

You need a Mac or Linux computer and an internet connection. A tablet or phone is not enough to install it, but can use it afterwards. On Windows, first get **Ubuntu** from the Microsoft Store: it is free and lets Windows run Cardea. Open it once, then paste the line of step 1 into its window.

1. Open **Terminal** (on a Mac: Applications, Utilities, Terminal). Paste this line and press Enter. It is the only thing you type there:

```text
curl -fsSL https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install | bash
```

2. Wait a few minutes. It installs the newest Cardea release after checking its signature, brings everything Cardea needs, asks for no administrator password and buys nothing. If the release does not match its signature, nothing is installed. If no release is published yet, it says so and changes nothing.
3. Cardea opens in your browser, already signed in. Follow the steps to make your assistant. Cardea keeps running after you close the Terminal window. If no page opens, open the address the window shows.

You can finish setup and talk to your assistant without a phone number or a calendar, and connect them later under Settings. Home then takes you through the rest in this order: talk to it, make it yours (optional), teach it, connect your calendar, give it a number, switch it on. To update, paste the same line again: your assistants and keys are kept. More in [`docs/updates.md`](docs/updates.md#what-the-install-line-installs).

Want to see it first? Each release carries a video of the set-up, and [`docs/demo.md`](docs/demo.md) shows a demo with example data.

## Install from a clone

Prerequisites: **Node 24.15 or newer** and **git**.

Open a terminal in the folder you cloned Cardea into and run these lines. They build Cardea, set up an example receptionist from a ready-made answers file, check it, and hold one typed test conversation with it. Nothing is bought and no key is needed.

```sh
npm ci --ignore-scripts && npm run build
cardea() { npm run -s cardea -- "$@"; }
cardea --version
cardea setup --answers answers.example.yaml
cardea doctor
cardea talk example-studio --script apps/receptionist/test/fixtures/conversations/example-studio-forward.convo.yaml
```

To set up your own receptionist, run `cardea setup` (or `cardea init`) without `--answers`. It asks one question at a time and, where it needs a key or a phone number, says where to get it. [`docs/first-receptionist.md`](docs/first-receptionist.md) walks through it.

## The original vision

The rest of this introduction is the original product vision, written when Cardea was planned as a Pantheon service. Its goals still hold; where it names a Pantheon sibling (Rolodex, Mnemosyne, Consus, Janus, Portunus, Heimdall, Echo), read it as the Pantheon-mode connector for a capability that standalone Cardea provides itself.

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

1. **Takes the first call 100% (phone calls, meetings and text channels, D21 and D32).** Callers and visitors talk to Cardea instead of seeing an ungated calendar picker. She greets them warmly, clarifies what they need, and gathers concrete scope, company context, and referral provenance.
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
6. **Feeds outcomes back.** In Pantheon mode, one-click post-call dispositions update Rolodex, Mnemosyne, Suada/GigRadar, and Cardea's domain reputation ledger.

## Where she sits in Pantheon

Pantheon mode is an optional, later tie-in behind the same adapter interfaces (D9); standalone Cardea needs none of these services. The table is the planned mapping for that mode.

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

## Service contract

- **Service ID**: `cardea` (`type: "service"`, `transport: "http"`, `api_version: "v1"`); in Pantheon mode it registers as an L2 service under the same id.
- **Port**: `CARDEA_PORT` (default `8752`) on `CARDEA_HOST` (default `127.0.0.1`, loopback only). Public routes, when a later epic adds them, live on a separate public listener; the operator API and MCP never do.
- **Health endpoint**: `GET /health` → `{"status":"ok","service":"cardea","version":"..."}`
- **Several receptionists per install**: every record, setting, secret, adapter choice and memory entry is scoped by receptionist (`receptionists/<slug>/`). A brand is a label on a receptionist; two receptionists may share a brand and stay separate.

## State

**Preparing the first release (0.1.0).** [`CHANGELOG.md`](CHANGELOG.md) says what works, what has only been tested against stand-ins, and the known limits. `.pHive/epics/` holds the stories.

- [`KICKOFF.md`](KICKOFF.md) — scope, epic order, vertical slices (S0–S6), hard lines, and the deferred Pantheon tack-on checklist
- [`docs/deep-dive/00-preface.md`](docs/deep-dive/00-preface.md) — problem anatomy, first-call chat + Rolodex-only model, 6-stage pipeline, openers/cheatsheet/dossier contract
- [`docs/deep-dive/01-architecture-and-contracts.md`](docs/deep-dive/01-architecture-and-contracts.md) — system boundaries, threat model, API/MCP/webhook contracts, Cal.com/Google Calendar/Email adapters, data schema, and Pantheon manifest
- [`docs/deep-dive/02-decisions-and-open-questions.md`](docs/deep-dive/02-decisions-and-open-questions.md) — locked founder decisions
- [`docs/deep-dive/03-oss-voice-telephony-and-cost-model.md`](docs/deep-dive/03-oss-voice-telephony-and-cost-model.md) — OSS true voice AI receptionist, phone number provisioning, unit cost model, no-show circle-back, and standalone vs. Pantheon mode

## Quickstart

Requires Node 24.15 or later (`.npmrc` sets `engine-strict=true`, so `npm ci` fails at once on an older Node). From a clean clone, with a `cardea` shell function that runs the workspace CLI (`npm ci` does not link `cardea` into `node_modules/.bin`):

`.npmrc` also sets `onnxruntime-node-install=skip`: the voice activity detector runs on the CPU with the binaries that ship in the package, so the install does not download optional CUDA binaries. On a GPU machine, install with `ONNXRUNTIME_NODE_INSTALL=cuda12` set.

```sh
npm ci && npm run build
cardea() { npm run -s cardea -- "$@"; }
cardea version                                   # 0.1.0-dev.0
npm test -w @cardea/conversation -- boundary     # passes
npm test -- no-workflows gate-summary            # passes
npm run verify          # VERIFY OK <commit> <date>
scripts/gate-summary
```

`npm run -s cardea -- <command>` is the same CLI without the function. `scripts/smoke` runs the "First run" commands below this way from a fresh clone of `HEAD`, as a step of `scripts/verify`; it needs `TMPDIR` (or `CARDEA_SMOKE_SCRATCH`) pointing at a scratch directory outside the repository.

On a Node older than 24.15 the `cardea` command stops at once with "Cardea needs Node 24.15 or newer; found …". Create an instance (First run) before starting the service (Service).

## First run

[`docs/first-receptionist.md`](docs/first-receptionist.md) is the operator guide: one run of the wizard to a receptionist you can talk to by typing and call on a real phone number, what each path records, and the known limits. [`docs/first-meeting.md`](docs/first-meeting.md) goes on from there to the first meeting it joins from a calendar invitation. To let people write to it as well, connect a text channel with `cardea channels connect <slug> channel.telegram` (or `channel.slack`, `channel.discord`): [the short path](docs/first-receptionist.md#5-add-a-text-channel).

`cardea init` is the setup wizard: it creates the instance home, the registry, the operator token and the first receptionist. Three answers set it up (the name callers hear, a short name for commands that is filled in from that name, and a one-line blurb); press Enter through the rest. `cardea receptionist add` runs the same wizard for another receptionist, suggesting a short name no other receptionist uses, and `cardea receptionist list` lists them. Run them after the Quickstart build, with the instance home outside any git repository:

```sh
export CARDEA_HOME="$(mktemp -d)"
cardea init                                      # asks: slug, brand, blurb, then Enter through the rest
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." --record-audio
cardea init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." --record-audio   # exists, changes nothing
cardea receptionist add personal --yes --brand "Example Studio" --blurb "Personal calendar." --no-record-audio
cardea receptionist list                         # studio, personal: slug, brand, name, state
cardea settings show studio                      # type, level, recording choice, the adapter of each capability
cardea settings wizard studio memory             # reconfigure one capability through its adapter's wizard steps
cardea doctor                                    # offline check of the home, modes, ports and adapters
cardea start                                     # start the service (Ctrl-C to stop; see Service below)
ls -l "$CARDEA_HOME" "$CARDEA_HOME/receptionists/studio"    # 0700 dirs, 0600 files
CARDEA_HOME=./inside-checkout cardea init --yes --receptionist x --brand B --blurb b --record-audio   # refused
```

> **Shell history note:** Never pass a secret on a command line or pipe one into a command (such as `echo "$KEY" | cardea ...`), because your shell saves the command line in plain text history. Enter secrets at the wizard's masked prompt, or point `--answers <file>` at a `*_FILE` reference with mode `0600` (see [`docs/contributing.md`](docs/contributing.md#secrets-and-shell-history)).

The wizard asks, in order: the identity, the type of receptionist, the adapters that are not about reaching the receptionist (the memory, the model, translation) and whatever the chosen ones need, the screening rules (who is put through), the forward target (the number a fit caller is put through to), whether it may answer callers' questions from your public knowledge (only for a type that may respond, and off unless you turn it on), whether to record call audio, and how people reach it. Answering yes to a phone number adds the carrier account, the number and the public address; the phone channel, its numbers and the carrier's speech are then chosen for you. It then shows a review and creates nothing before you confirm. When a number is to be bought and none was named, the wizard lists the carrier's offers with the price the carrier reports and buys the one you pick only after you type it back. A capability with no adapter yet is listed as "not available in this version" and skipped. Setup never turns responding on: a new receptionist does not answer on its own until you turn that on yourself afterwards.

Two ways to run it without typing at a terminal:

- `--yes` asks nothing. The flags are the answers (`--receptionist` or the `<slug>` argument, `--brand`, `--blurb`, `--type`, and `--record-audio` or `--no-record-audio`); every other question takes its default. The recording question has no default, so a script must pass one of the two flags; without it the run stops, names the field and creates nothing.
- `--answers <file>` asks nothing and takes every answer from a file, one `key: value` per line ([`answers.example.yaml`](answers.example.yaml) lists the keys). A key or token is named by a `<field>_FILE` key that points at a file holding it; one written inline is refused. A flag given beside the file wins over it.
- Answers piped in, one per line, are read as if typed, and an empty line is Enter: `{ printf 'studio\nExample Studio\nDesign consulting.\n'; yes ''; } | cardea init`. If the input ends before the last question, setup is cancelled and nothing is created.

A protected value (a provider key, for example) is typed at the wizard's masked prompt in a terminal and stored only in `secrets.env` in the home (mode 0600): never in settings, the audit, a log or any output. No flag takes one, an answer may not hold one, and one is never read from piped input. If anything fails while a receptionist is being created, nothing of that run remains: the receptionist is removed and so are the protected values that run stored, while values that were there before are left as they were; the message names the step that failed. If the process is killed after the receptionist is registered but before its last protected value is stored, the half-made receptionist shows as `blocked` (`setup_incomplete`), never `ready`; the next `cardea init`, or `cardea receptionist add` with the same slug, removes it before creating anything. A receptionist whose adapter requires a protected value that is missing is reported by the adapter check as a failure ("required secret missing") with the fix.

`init` prints the resolved home, what it created, what already existed, the capabilities that have no adapter yet, anything the check after setup found wrong, and one next command; it never prints the operator token. Without `CARDEA_HOME` or `--home` the home is the one the installed user service runs on, else `cardea` under the XDG data directory. A second `init` leaves everything as it is and says what exists. Each receptionist gets its own directory `receptionists/<slug>/` with its own `cardea.db`, `secrets.env` and `adapters/`; two receptionists may share a brand and stay separate. A home inside a git work tree is refused, and every error names the fix.

**Setup wizard: terminal or browser.** The setup wizard walks one plan with two front ends: the terminal one (the interactive prompt, or `--answers <file>` for a scripted run) and the browser one in the operator UI, under Settings, "Add another receptionist" (`/ui/settings/setup`), or "Reconfigure" next to a capability. On a new install, `cardea setup browser` does the first setup in the browser: it prepares the home (registry and operator token, no receptionist), starts Cardea and prints the wizard address with a pairing code; the browser lands on the wizard until the first receptionist exists. Both read the same steps, fields and checks; `cardea wizard next --answers <file>` prints the next step for a set of answers, the call the browser makes. The model's key is given in the browser or at a terminal; for any other secret the browser shows the exact command and a tick once the value is set. An approval-required change made in the browser waits until the signed-in person approves it there, or at a terminal. Details in `docs/operator-ui.md`, "Setup wizard and settings".

If `init` or `receptionist add` is interrupted, run the same command again; that is the recovery path. A half-built work directory (`receptionists/.tmp-<slug>-<random>`) left by the interrupted run is removed, and the removal is recorded in the install audit. If the run got as far as the receptionist's own directory but not its registry entry, the next run of that slug adopts the directory instead of building a new one and says so: `recovered: receptionist` from `init`, `recovered: true` from `receptionist add`. "Recovered" means the receptionist keeps the id, brand and blurb it was built with; nothing is created twice and the answers of the second run are not applied. One kind of directory is never adopted: one left by a run that still had protected values to store. It holds a `setup.pending` file and none of its values was stored, so the next run removes it, records the removal in the install audit and builds the receptionist again from its own answers. A directory is adopted, or removed in that way, only when it provably belongs to this instance: its database carries this instance's id and a receptionist id no other receptionist uses, everything in it is owned by the current user, directories are `0700` and files `0600`, and it holds no symlink. Any other directory in the way, including a receptionist directory copied from another instance, is refused with its path and the reason, and is never deleted or changed: move it aside or choose another slug.

## Service

`cardea start` runs the service on an initialised home. It needs nothing else configured: every receptionist's model, channel, number and keys come from what the setup wizard stored. With no receptionist that answers a phone number it uses no network. Run it after First run:

```sh
cardea start &                                   # the URL and one line per receptionist
curl -s http://127.0.0.1:8752/health             # {"status":"ok","service":"cardea","version":"0.1.0-dev.0"}
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8752/api/v1/status       # 401
cardea status                                    # studio, personal: ready
cardea start                                     # refuses: port 8752 is already in use
CARDEA_PUBLIC_PORT=8752 cardea start             # refuses: one port for both listeners
kill %1                                          # stops the service
```

`start` prints the address of the operator listener, one line per receptionist (`slug`, brand, then `ready` or `blocked: <reason>`) and a last line: `Answering phone calls for: <slugs>` when receptionists have a phone number, or "Not connected to any channel yet: no receptionist answers a phone number" when none has. For a receptionist with a phone number, `start` also opens the public listener, starts the public address the wizard chose (a quick tunnel is downloaded once, checked against its pinned hash, and gets a new address on every start) and points the number's voice webhook at it; a number that cannot be bound is logged with the command that retries it and does not stop the service. On a home that was never initialised `start` refuses and names `cardea init`; when the port is taken it refuses with the bind error and names `CARDEA_PORT`. `SIGINT` (Ctrl-C) or `SIGTERM` stops it.

A receptionist that cannot open (a damaged or foreign database file, a failed migration) is reported as `blocked` with a short reason and never stops the service: the others start and stay `ready`.

The operator listener serves `/health`, `/api/v1/status`, `/api/v1/events/stream`, the operator UI under `/ui/` and its sign-in route (see "Operator UI" below). `/health` needs no token. `/api/v1/status` needs the operator token as `Authorization: Bearer <token>` and answers `{"receptionists":[{"slug","brand","state","reason"?}]}`, read from the registry on every request; without the token, or with a wrong one, it answers 401. `cardea status` (the `status.get` operation) prints the same answer without the service running. `/api/v1/events/stream` streams conversation events as Server-Sent Events: see [docs/control-surfaces.md](docs/control-surfaces.md#event-stream-server-sent-events). The token is `CARDEA_OPERATOR_TOKEN` in `<home>/secrets.env`; no command prints it unless asked as below.

### Operator token

```sh
header=<a new file outside any git repository>
cardea token show --header-file "$header"         # writes "Authorization: Bearer <token>", mode 0600
curl -s -H @"$header" http://127.0.0.1:8752/api/v1/status   # 200
cardea token rotate                                # asks you to type "rotate the operator token"
cardea token rotate --confirm "rotate the operator token"
```

`cardea token show --header-file <path>` writes the token as the single line `Authorization: Bearer <token>` to a new file with mode `0600`, for `curl -H @<path>`; the token never appears on the command line or in the shell history. It refuses a symlink, a path inside a git work tree, and a file that is already there unless it is a header file it wrote before. Without `--header-file`, `token show` prints the token only at a terminal and only after you type "show the operator token"; when standard output is a pipe or a file it refuses and names `--header-file`. `token show` is not an operation and has no API or MCP form.

`cardea token rotate` (the `token.rotate` operation, scope `admin`) replaces the token with 32 new random bytes: `<home>/secrets.env` is rewritten through a temp file in the same directory and a rename, mode `0600`, and the install audit records `token_rotated`. It prints an id of the new token (`sha256:` and 12 hex digits), never the token. A running service refuses the old token from its next request on, without a restart; write the header file again after a rotation.

Where the service listens:

| Variable | Default | Meaning |
| --- | --- | --- |
| `CARDEA_HOST` | `127.0.0.1` | Address of the operator listener. |
| `CARDEA_PORT` | `8752` | Port of the operator listener. |
| `CARDEA_PUBLIC_PORT` | unset | Port of the public listener. While it is unset the public listener is off. |
| `CARDEA_PUBLIC_DEFAULT_PORT` | `8753` | Port the public listener takes when a receptionist's settings turn it on and `CARDEA_PUBLIC_PORT` is unset. A second home's service file sets its own (see `docs/where-it-runs.md`). |
| `CARDEA_PUBLIC_HOST` | `127.0.0.1` | Address of the public listener. It never follows `CARDEA_HOST`. |
| `CARDEA_PUBLIC_BASE_URL` | unset | The public address callers and carriers reach Cardea at. Reserved for the providers; in this version only `cardea doctor` reads it. |
| `CARDEA_UI_HOSTS` | unset | Extra host names the operator UI may be reached by, comma-separated (an https name of your own in front of the operator listener). Loopback names and the listener's own address are always accepted. |
| `CARDEA_VOICE_PORT_BASE` | `7880` | First port of local voice's LiveKit server. Receptionist *i* (in start order, from 0) signals on base + 3 × *i* and carries media on the next two ports (TCP, then UDP). |
| `CARDEA_VOICE_LINK_PORT` | unset | First port for the rest of local voice. Receptionist *i* puts its worker link on link + 3 × *i*, its talk page on the next port and the worker's health server on the one after. While it is unset the system picks each of these ports. |

Loopback publishing rule: the operator listener is for the operator's own machine. Keep `CARDEA_HOST` on loopback. `CARDEA_HOST=0.0.0.0` is accepted for running inside a container, and there the port must be published to the host's loopback only (`127.0.0.1:8752:8752`), never to the internet. The operator API is never served on the public listener.

The public listener is a separate listener on its own port. It is off unless a ready receptionist's settings name an adapter with public routes (the phone channel, Slack with webhooks, other agents): then it starts by itself on `127.0.0.1:8753` (`CARDEA_PUBLIC_DEFAULT_PORT`), or where `CARDEA_PUBLIC_HOST` and `CARDEA_PUBLIC_PORT` say. It serves those routes under opaque route ids and answers every other path with the same 404 (see `docs/adapters.md`), and each start with it on writes a `public_listener_enabled` row to `system_audit` and a log line before any port opens. The two listeners never share a port: equal ports are refused at startup.

Several installs on one host: `cardea where service install` gives each home after the first its own service name and free ports by itself (see `docs/where-it-runs.md#two-homes-on-one-machine`). Started any other way, give each its own `CARDEA_PORT`, `CARDEA_PUBLIC_PORT`, `CARDEA_VOICE_PORT_BASE` and `CARDEA_VOICE_LINK_PORT`, and keep every voice block clear of the others (three ports per receptionist in each block). For example `CARDEA_VOICE_PORT_BASE=7880 CARDEA_VOICE_LINK_PORT=7900` for one install and `CARDEA_VOICE_PORT_BASE=7920 CARDEA_VOICE_LINK_PORT=7940` for the next. A SIP line's `sipPort` and RTP range are its own settings (see `docs/adapters.md`). A bad value, or two blocks that overlap, is refused at startup.

## Doctor

`cardea doctor` (the `doctor.run` operation) checks the instance and prints every finding with its level, what is wrong and the fix. It changes nothing and uses no network. With `--fix` it runs `doctor.fix` instead, which repairs what can be recomputed. `--json` prints the findings as a JSON array of `{level, message, fix?}`.

```sh
cardea doctor                                    # every check, ok or not
cardea doctor --fix                              # rebuild each receptionist's public knowledge from its entries
cardea doctor --json                             # the same as a JSON array; exit 1 when any is a fail
```

| Level | Meaning |
| --- | --- |
| `fail` | Something is broken or unsafe; fix it before you rely on Cardea. `doctor` exits non-zero when any finding is a `fail`. |
| `warn` | Cardea runs, but something needs your attention (for example SQLite without FTS5, or a receptionist directory with no registry entry). |
| `note` | Information, or an optional piece that is absent; nothing to fix. |
| `ok` | The check passed. |

What it checks: the Node version; that this Node's SQLite has FTS5 (a `warn` without it) and enforces foreign keys; that the home exists, is initialised, is writable and is outside any git work tree; the modes of every `.db`, `.db-wal`, `.db-shm` and `secrets.env` in the home and in each receptionist directory; that the operator port (and the public port, when the public listener is on) is free; that every registry entry has its directory and every receptionist directory has its registry entry; the listener settings; whether the repository hooks are installed when Cardea runs from a checkout; and each receptionist's adapter checks.

Loose modes block: a database, journal or `secrets.env` that group or other can read (anything other than `0600`) is a `fail`, never a `warn`, and the fix is the `chmod 600` command for that file. A port in use is a `fail` naming `CARDEA_PORT` or `CARDEA_PUBLIC_PORT`. A local voice port (from `CARDEA_VOICE_PORT_BASE` or `CARDEA_VOICE_LINK_PORT`, for every receptionist) that is also the operator port, the public port (`8753` while `CARDEA_PUBLIC_PORT` is unset) or another voice port is a `fail` naming the variable. `CARDEA_HOST=0.0.0.0` outside a container (without `CARDEA_IN_CONTAINER=1`) is a `warn`; any other non-loopback bind is a `note` that the port must never be published to the internet. When the public listener is on, `CARDEA_PUBLIC_BASE_URL` must be a plain `https` URL: unset is a `warn`, and a value that is not `https` or holds a user name, password, query or fragment is a `fail`. `doctor` never prints that value, a secret or the operator token. Each check runs on its own, so one failure never hides another; a check that cannot run is a `fail` naming it.

## Where it runs

Cardea runs on this machine by default. Setup can also install a user service so it starts at boot (systemd or Podman, no root), move a receptionist to a server of yours over SSH once you approve it at the terminal (settings cross, secrets never do), and point the model at a local OpenAI-compatible server with a check call that warns when it is too slow for calls. `cardea where show` prints the current state. See [docs/where-it-runs.md](docs/where-it-runs.md), and [docs/deploy.md](docs/deploy.md) for the step-by-step guide from this computer to a server.

`cardea update check` shows whether a newer release is out and `cardea update apply` installs it: only a signed release, built beside the running one, with the databases backed up and put back along with the code if a migration or the health check fails. `cardea update mode auto` (approved at the terminal) installs new releases by itself, never during a call or just before a meeting. See [docs/updates.md](docs/updates.md).

## Container

The same service runs from a container built from this repository (`Dockerfile`). The image runs `cardea` as its entry point with `start` as the default command, as the numeric user `10001`, with the instance home at `/data` (`CARDEA_HOME=/data`, a volume). Inside the container it listens on every address of the container's own network (`CARDEA_HOST=0.0.0.0`, `CARDEA_IN_CONTAINER=1`); the code default outside a container stays `127.0.0.1`. No port is published:

```sh
docker build -t cardea:dev .
docker volume create cardea-data
docker run --rm -v cardea-data:/data cardea:dev init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." --no-record-audio
docker run -d --name cardea --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -v cardea-data:/data cardea:dev
docker exec cardea cardea status                 # studio: ready
docker exec cardea cardea token show --header-file /tmp/auth.hdr   # writes "Authorization: Bearer <token>", mode 0600
docker stop cardea                               # SIGTERM stops the service
```

- `init` (and every other one-off command) runs as a separate `docker run --rm` against the same volume; `docker exec cardea cardea <command>` runs one in the running container.
- Run it with a read-only root, a tmpfs `/tmp`, all capabilities dropped and no privilege gain, as above. The image has no secret in any layer or build argument: the operator token and every key live in `secrets.env` on the volume.
- Use a named volume: the image creates `/data` owned by `10001`, and a named volume used for the first time takes that owner. A bind mount keeps the host directory's owner, so `chown 10001:10001` the directory first.
- One container per volume. The guard that refuses a second `cardea start` on a home works within one network namespace only; two containers on the same volume each have their own and both would start. That risk is accepted, so start one long-running container per volume.
- The health check runs the container's own `node` against `/health`; the image has no curl or wget.

If a port must be published, publish it only to the host's loopback, as `-p 127.0.0.1:8752:8752`, never to every address.

### Container check

`npm run container:check` (`scripts/container-check`) builds the image and runs it the way shown above, against a fresh named volume, then checks from inside the container: the health check command succeeds when run through `exec`, `/api/v1/status` answers 401 without the operator token and 200 with it, the service runs as uid `10001` with every capability dropped, no privilege gain, a read-only root and no published port, `/data` belongs to `10001` with `0700` directories and `0600` files, `.env*`, `.git` and `.pHive` are absent from the image, and the operator token created by `init` appears in no image layer, history entry or image config. It never prints the token. The container, the volume and the test image are removed afterwards, also when a check fails. The last line reports the build and run time in seconds.

`scripts/verify` runs it after the smoke steps. It uses `CARDEA_CONTAINER_ENGINE` when set, otherwise `docker`, otherwise `podman`. When no engine answers, verify and the gate summary report `container-check` as SKIP. The step is optional by default. Set `CARDEA_REQUIRE_CONTAINER=1` when container proof is required, in which case a skip prevents a gate pass. `CARDEA_CONTAINER_ENGINE=none` forces the skip.

## Security notes

Read these before you put real calls or secrets into Cardea.

- **File modes protect against other local users only.** The instance home is created with directories at mode 0700 and files at 0600. That keeps other accounts on the machine out; it does not protect against root or anything that runs as your own user.
- **Everything is unencrypted at rest.** The stores (`instance.db`, each `cardea.db`), `secrets.env` and the operator token are plain files. Nothing is encrypted at rest; use full-disk encryption if the machine needs it.
- **Deleting is not secure erase.** Removing a secret, a message, a call record or a receptionist deletes it through SQLite or the file system; the bytes may stay on disk and in backups. Deleted rows are overwritten in the database files, but not in file system snapshots or copies. See `docs/data-handling.md` for erasing one person.
- **Adapters are trusted in-process code.** An adapter runs in the Cardea process with its full rights; the boundary tests are a lint, not a sandbox. There is no dynamic loading: the adapters of a build are the static `ADAPTERS` list in `apps/receptionist/src/adapters/index.ts`, nothing is loaded from a path, a directory listing or the environment, and a new adapter means a code change that goes through review.
- **Secrets in environment variables are visible.** A secret passed as an environment variable shows in `/proc/<pid>/environ` and in `docker inspect`; prefer the interactive prompt or a `_FILE` file.

## Talk to a receptionist (`cardea talk`)

`cardea talk <slug>` holds one text conversation with a receptionist in the terminal: you type as the caller, the receptionist answers, and the conversation goes through the same host, engine, forwarding gate, output guard and monitor as a phone call. It never dials: a forward ends as `would forward to <label>`. Ctrl-D or Ctrl-C hangs up. When the conversation ends it prints one outcome line (`message taken (no fit)`, `would forward to Studio desk`, `ended (caller hung up)`) and, for a taken message, the stored fields. A reply that would read out the fixed rules, the operator's segments and fit criteria, a target's number or the model key is replaced by a fixed refusal line, and a stored field that holds any of them prints as `(withheld)`. A caller who repeats themselves, or gets the same reply three times, is handed off to a message.

```sh
cardea talk studio                                                  # type as the caller
cardea talk studio --caller "Riley"                                 # claimed callers are not remembered
cardea talk studio --caller "Riley" --vouched                       # you vouch for Riley: their memory card is used
cardea talk studio --script ./my-call.convo.yaml                    # replay a conversation in place of the model
cardea talk studio --config ./screening.json \
  --script apps/receptionist/test/fixtures/conversations/fit-forward.convo.yaml   # development: no instance home
```

`cardea talk <slug>` talks to the receptionist as the setup wizard stored it: its model and key, its screening rules and forward target, its memory and its recording choice. The finished conversation is stored like a call (`cardea calls list <slug>`, `cardea messages list <slug>`).

- `--config <file>`: a development form that needs no instance home. The screening settings come from the JSON file (fields in `docs/screening.md`, "What the operator sets"), the model from the environment variables below, and nothing is stored.
- `--caller <label>`: who you are playing (default `console`). The contact is a claim, so it is never remembered.
- `--vouched`: you vouch for `--caller` yourself, so you can try returning-caller memory by typing. It prints `Treating <label> as vouched: this session reads and writes that caller's memory card.`, and the session then reads and writes that label's card as a carrier-vouched call does: a second vouched session with the same label is greeted as returning, and the name and company on its card count as answered. Before it exits, `cardea talk` waits for the card update to finish, so the next session reads it. The call is stored with `vouched_by: terminal` (`cardea calls list`), and the live view marks such a session "Vouched at the terminal". It needs a terminal, an explicit `--caller` and the stored receptionist (not `--config`), and it never reaches a phone caller's card: the label is keyed as a terminal caller. It is a terminal flag only: no API or MCP operation takes it (`talk --vouched` in `src/control/exclusions.ts`), and nothing typed in the session changes it. Without it nothing changes.
- `--script <file>`: replays a conversation fixture (format in `docs/screening.md`) instead of reading the terminal, and needs no model.

No flag takes a secret. With `--config`, a typed session reads the model from the environment: `CARDEA_TALK_PROVIDER` (`openai`, `anthropic`, `google` or `openai-compatible`), `CARDEA_TALK_MODEL`, `CARDEA_TALK_API_KEY` and, for `openai-compatible`, `CARDEA_TALK_BASE_URL`. A session runs under the engine's limits for a first live number (5 minutes, 30 turns, replies of at most 320 characters; see `packages/conversation/README.md`, "Safety checks in this version"), except that a terminal session allows 60 seconds of silence before the silence limit takes a message. `talk` is an interactive session, not an operation, so it is listed in `src/operations/exclusions.ts` and has no API or MCP form.

### Talk to it in the browser

The operator UI's Talk page (`/talk`) holds the same kind of typed test conversation from the browser: you are the caller, "Start" opens a conversation with the selected receptionist, each line you type is one caller turn, and "End" hangs up. It runs on the local channel (`channel.local`) of the operator service, on the same host as every other channel, so the engine, forwarding gate, output guard and monitor are the ones a call gets. A forward is simulated and shows as `would forward to <label> (simulated)`; a taken message shows as `message taken`. The transcript is drawn from the event stream. What you type is caller text with no extra trust, and the replies come back only as marked untrusted data. A receptionist holds at most two of these conversations at once, and one left idle for 5 minutes ends through the silence limit (a message is taken).

The page calls four operations, also on the CLI as `cardea talk-session start <slug> [--caller <label>]`, `say <session> <text>`, `end <session>` and `voice <slug>`: `talk.start`, `talk.say` and `talk.end` need `write`, and `talk.voice` (`read`) says only whether local voice is set up, never a link or token. The sessions live in the running operator service, so a one-shot `cardea talk-session start` with no service running fails and says to run `cardea start`. When local voice is set up, the page says that the voice page is opened from the link `cardea start` prints on this computer. A typed `cardea talk` session is unchanged.

### Try how it sounds

`cardea try <slug>` is a typed try with no memory (PANT-3007): the stored rules, model, offers and knowledge, no caller's memory read or written, and nothing recorded or stored. A line such as "fewer fillers" or "shorter answers" changes the try, and at the end you choose whether to keep it in the settings. `--voice` speaks it in the browser. The setup wizard offers it right after review. It is also three operations, `try.start`, `try.say` and `try.end` (`write`), on the CLI as `cardea try-session start <slug>`, `say <session> <text>` and `end <session>`. Their sessions live in the running operator service, and the replies come back only as marked untrusted data. See [docs/first-receptionist.md](docs/first-receptionist.md#try-it-now).

### Talk to it by voice

Choose browser voice in `cardea setup`. Run `cardea start` and open the one-time link it prints for your receptionist on this machine. The operator live view shows the session, caller turns and replies. Keep the link private. With the service stopped, `cardea talk <slug> --voice` starts a standalone session using the same stored receptionist. Ctrl-C stops the page and its LiveKit server and worker.

- **Local access.** The page and LiveKit listen on loopback. The first server uses ports 7880–7882 for signalling and media. Each additional server uses the next three ports. `CARDEA_VOICE_PORT_BASE` moves them (see the service section).
- **Speech and privacy.** The wizard stores the speech key and voice for each receptionist. OpenAI transcribes your speech and speaks replies. Cardea keeps the transcript and outcome without recording audio. A forward is simulated and dials no one.
- **Server installation.** On Linux the first launch can download the pinned server and verify its SHA-256. To use an installed server, give the wizard its absolute path. This is required on macOS.

For development, `cardea talk <slug> --voice --config ./screening.json` uses the screening file, `CARDEA_TALK_*` model variables, `OPENAI_API_KEY` for speech and an optional `CARDEA_LIVEKIT_SERVER` path.

## Give your receptionist knowledge

A new receptionist knows only its brand and whom to put through. These steps let it answer "when are you open?" from words you wrote, for a receptionist of type `full` or `internal-call-centre` (`incoming-calls` never answers questions: [`docs/receptionist-types.md`](docs/receptionist-types.md)).

1. Write what it may know in a file. An entry without `public: true` is for you alone.

   ```yaml
   version: 1
   entries:
     - id: opening-hours
       kind: faq
       title: Opening hours
       body: Weekdays, nine to five.
       public: true
     - id: similar-work
       kind: info
       title: Similar work
       body: Has worked on product launches for small teams.
       tags: [experience]
       public: true
     - id: alarm
       kind: info
       title: Alarm
       body: The alarm is set at six.
   ```

2. Import it and read what a caller could hear. The import shows the text of every public entry and asks you, at the terminal; `--yes` does not stand in for you.

   ```sh
   cardea knowledge import studio knowledge.yaml --dry-run
   cardea knowledge import studio knowledge.yaml
   cardea knowledge public studio
   ```

3. Let it answer. Each is asked again, because each lets callers hear more.

   ```sh
   cardea settings set studio level responding
   cardea settings rules set studio answers --sources faq,offer,info --never-say "home address"
   cardea settings set studio response_rules.may_respond true
   cardea settings rules show studio          # says whether it is answering, and what is still off
   ```

4. Ask it, before a caller does: `cardea talk studio`, then "What are your opening hours?" and "When is the alarm set?". The first is answered; for the second it says it does not know.

Then, when you need them: the people you know, from a CSV or vCard file (`cardea contacts import studio contacts.csv --dry-run`), which never makes anyone sayable to a caller; and taking a person out again (`cardea contacts forget studio --phone <number>`).

[`docs/knowledge.md`](docs/knowledge.md) has the file format and every command, [`docs/memory.md`](docs/memory.md) what is kept where and how to use another memory system, [`docs/response-rules.md`](docs/response-rules.md) the answer rules, [`docs/data-handling.md`](docs/data-handling.md) erasing, exporting and retention, and [`docs/receptionist-lifecycle.md`](docs/receptionist-lifecycle.md) backup, restore and removal. [`docs/restore-drill.md`](docs/restore-drill.md) sends encrypted nightly backups off this machine with restic and shows the restore drill.

## Phone calls

[`docs/phone.md`](docs/phone.md) describes how a receptionist takes a phone call: the signed carrier webhook, the conversation, the forward with a whisper the operator accepts by pressing 1, the message taken when the operator is not reached, and the busy line. The setup wizard sets it up (the carrier account, the number, the public address) and `cardea start` serves it; [`docs/first-receptionist.md`](docs/first-receptionist.md) walks through it. The phone path is tested end to end against a fake carrier; a call against a real carrier is the acceptance run on that page, which has not been done yet. The hidden development command `cardea dev-phone` (same page) still serves the channel from a config file with no instance home.

## Control surfaces

Every operator action is registered once in `apps/receptionist/src/operations/index.ts` and exposed through three thin surfaces: the `cardea` CLI, the operator HTTP API under `/api/v1/` (`POST /api/v1/operations/<name>`, `GET /api/v1/status`, `GET /api/v1/openapi.json`, `GET /api/v1/events/stream`) and the MCP server (`cardea mcp` over stdio, or `/mcp` when `CARDEA_MCP_HTTP=1`). All control surfaces live on the operator listener or stdio only, never on the public listener, and a parity test keeps them in step. See [`docs/control-surfaces.md`](docs/control-surfaces.md) for curl examples, scopes, the untrusted-data envelope, approval-required operations (`cardea approve`), the exclusion list and environment variables.

[`docs/channels.md`](docs/channels.md) covers text channels on a receptionist: connecting one (approved and given its secrets at the terminal), who it answers (`operator_only` or `guests`), disconnecting it, the notices it sends the operator, its limits and what leaves the machine. [`docs/a2a.md`](docs/a2a.md) covers other agents.

[`docs/response-rules.md`](docs/response-rules.md) covers answering callers' questions from your public knowledge: the switches, the never-say list, who may change them and the known limits.

[`docs/booking.md`](docs/booking.md) covers offering free times on a call and booking one, at once or after your approval.

[`docs/meetings.md`](docs/meetings.md) lists the meeting settings of a receptionist: what each one does, its default and limits, and which ones only a person at the terminal may change. It also describes how an invitation is read, how an invitation on the calendar becomes a join with nobody at the terminal, and how a receptionist with a phone number dials into a meeting. Joining by link is not built yet.

The operator can steer a live phone call through the operator API: say a line, take the conversation and give it back, put the call through to a configured target, or end it. See [`docs/takeover.md`](docs/takeover.md).

### Set it up with an AI agent

Claude Code, Codex or any other MCP client can set Cardea up and run it, from an empty install on: connect it to `cardea mcp --scope write` and ask for the next step of the setup. You approve what matters and type keys yourself, at the terminal. [`AGENTS.md`](AGENTS.md) is where an agent starts, [`skills/cardea-setup/connect.md`](skills/cardea-setup/connect.md) has the configuration to copy.

## Operator UI

The operator UI (`apps/operator-ui`, details in `docs/operator-ui.md`) is a static app served by the operator listener under `/ui/` (`http://127.0.0.1:8752/ui/` by default), never on the public listener. Build it first with `npm run build --workspace @cardea/operator-ui`; until then `/ui/` shows a plain page naming that command.

**Open it.** On the computer that runs Cardea, open `http://127.0.0.1:8752/ui/`: it opens signed in, with no code. That holds for a browser on the same computer and account, reached without a proxy. Set `CARDEA_UI_SIGN_IN=code` to ask for a code there too, for example on a computer several people share.

**Another device.** A browser anywhere else signs in with a one-time code. In the browser on the computer that runs Cardea, open **Devices** and press **Add a device**: it shows the address to open, its QR code and the code. Or at a terminal there:

```sh
cardea ui pair                                     # every receptionist
cardea ui pair --receptionist studio --name Phone  # one receptionist, a device label
```

`ui pair` prints the UI address and an eight-character code such as `ABCD-EFGH`, once. Type it on the sign-in screen. The code works once, for thirty minutes; a new `ui pair` replaces an unused one; five wrong codes in a minute lock pairing for that minute and leave a `ui_pairing_locked` row in `system_audit`. Only a hash of the code is stored. `ui pair` runs at a terminal only and has no API or MCP form. The browser gets its own token with the scopes `read`, `read_sensitive` and `write` (never `admin`) for the receptionists named at pairing; it is kept in the tab's `sessionStorage` and lasts 12 hours.

**Stay signed in.** Tick "stay signed in on this device" on the sign-in screen and the token is kept in `localStorage` and lasts 30 days. Leave it off on a shared device.

**Revoke a device.** "Sign out" in the top bar revokes this browser's token. The "Devices" page lists every signed-in browser and signs any of them out; at the terminal, `cardea ui sessions list` and `cardea ui sessions revoke <id>` do the same (the `ui.sessions.list` and `ui.sessions.revoke` operations). A revoked token is refused on its next request, without a restart. `cardea token rotate` does not sign browsers out; revoke them here.

**A phone on the network.** The operator listener is loopback by default, so a phone cannot reach it. To use the UI from a phone, put an https address of your own (a private tunnel or a reverse proxy on your network) in front of the operator listener and list its host name in `CARDEA_UI_HOSTS`; never publish the operator listener to the internet. With `CARDEA_HOST=0.0.0.0` the listener also accepts its own network address, but that is plain http: the browser then neither installs the app nor shows notifications, and the token crosses the network unencrypted. Requests from any other origin, or with a Host header the listener does not answer to, are refused.

**Install it.** The UI installs as an app: on a computer, open it at the loopback address (`http://127.0.0.1:8752/ui/`) in Chrome or Edge and use the install icon in the address bar, or the "Install" link in the top bar; on Android use the browser menu, "Install app"; on an iPhone or iPad use Safari's Share button, "Add to Home Screen". Browsers install apps and show notifications only on a secure address. Loopback counts; a phone reaching your computer over the network does not, so a phone needs an https address of your own in front of the operator listener. Over plain http the UI still works as a page.

**Call alerts.** When a call starts on the selected receptionist, a banner shows above every screen and the tab title changes; this needs no permission and works everywhere. If you turn on call notifications (the button on the "Install" page; the browser asks only then, never on load), a notification "Cardea: a call has started" names the receptionist and never the caller; clicking it opens the live panel. An optional short tone can be turned on on the same page. Alerts work while the UI is open or in the background, not when it is closed.

## Development

The code lives in three npm workspaces: the engine `packages/conversation` (`@cardea/conversation`), the application `apps/receptionist` (`@cardea/receptionist`), and the operator UI `apps/operator-ui` (`@cardea/operator-ui`).

The [operator browser checks](docs/browser-gate.md) require Chromium. After installing dependencies, run `npx playwright-core install chromium-headless-shell` or set `CARDEA_UI_E2E_CHROMIUM` to the executable. A missing browser marks both UI steps SKIP and prevents VERIFY OK and GATE-PASS.

`npm run verify` runs `scripts/verify`, every local check in order, and stops at the first failure: `npm ci --ignore-scripts`, lint (Biome), typecheck, build, then the tests of all workspaces (`npm run test:verify`, see below), then the [call latency budgets](docs/call-latency.md) alone with one worker (`npm run test:latency`), then the real-Chrome Meet test on Cardea's hidden display (`npm run test:hidden-chrome`, `scripts/test-hidden-chrome.mjs`: the desktop boundary test first, then that test with one worker; skipped with the reason where there is no browser or no gamescope or Xvfb), then `npm run scan`, `npm run docs-check`, `npm run smoke` (`scripts/smoke`, the clean-clone first-run check), `npm run smoke:service` (`scripts/smoke.mjs`: the built `cardea` binary on a fresh home below `TMPDIR` and a free loopback port runs `init`, `start`, gets 401 from `/api/v1/status` without the token and 200 with it, is refused a second `start`, then stops the service) and `npm run acceptance:memory` (`scripts/acceptance-memory.mjs`: knowledge, answering, the three types, a memory swap, erasing, backup and removal on a fresh home with a fake model and no network, one PASS or FAIL line for each). Then `npm run acceptance:callers` checks repeat calls, sharing, attestation and install isolation through the [test provider pack](docs/testing/test-pack.md). `npm run acceptance:agent` has a scripted MCP client take an empty home to a finished test talk, with a person simulated at a real terminal for the approval and the key. `npm run acceptance:inbound` runs the five inbound mail fixtures (a quarantined impersonation, a role bait-and-switch, a founder in another time zone, a verified client booking and a dispatch follow-up) on fakes, once with a pipeline and once with none and no Rolodex. `npm run acceptance:live` runs the [scripted acceptance run](docs/testing/live-acceptance.md) against fakes. It finishes with the browser smoke and real-service checks, container check, audit and release dry run. On success its last line is `VERIFY OK <commit> <date>`.

The test step (`npm run test:verify`, `scripts/test-rerun-crashed.mjs`) runs `vitest run` once with a small reporter, `scripts/vitest-run-report.mjs`, that writes the state of every test file and the run's errors to a JSON report. When a test worker crashes (it exits on SIGSEGV, SIGBUS, SIGABRT, SIGILL, SIGFPE, SIGTRAP or SIGKILL, and vitest reports "Worker exited unexpectedly with signal ..."), the step reruns, once, only the test files whose worker crashed. A file that failed a test or an assertion is never rerun, and nothing is rerun when any other file failed or the run had any other error. Each line it adds starts with `verify test:` and names the files rerun and why. The step passes when the rerun passes; a rerun that crashes again or fails fails the step, with the first run's output kept above. `npm test` is plain `vitest run` and never reruns anything.

`scripts/gate-summary` merges `origin/dev` into the current branch (it stops on a conflict), runs `scripts/verify` and prints the Pantheon gate block with the full `origin/dev` and `HEAD` shas. It needs a clean working tree; push the merged `HEAD` afterwards so the PR head matches the block. Cardea runs no GitHub Actions (D44): `test/repo/no-workflows.test.ts` fails if a `.github/workflows` directory or any YAML file with a top-level `on:` key appears.

`npm run scan` (`node scripts/scan.mjs`) is the personal-data scan. It reads every tracked file (`git ls-files`), prints `path:line rule` for each personal address, private URL host, calendar URL, credential prefix, host path or absolute path, and exits 1 on any hit. There is no allowlist; only the placeholders `example.com`, `example.org` and `.test` hosts (and the other reserved names such as `.invalid`) pass. `--staged` scans the staged content instead. Private names you never want committed go in a denylist file, one per line, named by `CARDEA_SCAN_DENYLIST` or `--denylist <file>`. The file must live outside the repository (the scan refuses one inside the work tree) and its entries are never printed: a hit shows only `path:line denylist`. The rules are in `scripts/scan-rules.mjs`. It also fails a `CARDEA_OPERATOR_TOKEN` line whose value is not an obvious placeholder (`operator-token`), and judges each tracked path on its own: a `secrets.env` (`secrets-file`), a database file such as `instance.db` (`db-file`) or any file under a Cardea home layout, `instance/` or `receptionists/<slug>/` (`instance-home`), fails as `path:0 rule` whatever it holds. The only exemption from these file rules is a test fixture whose exact path is listed in `scripts/scan-fixtures.txt`; every entry must sit under `test/fixtures/`, and the line rules still apply to it. `.gitignore` ignores `secrets.env` and instance homes created inside the checkout.

`npm run scrub:host-paths` (`node scripts/scrub-host-paths.mjs`) rewrites known host roots to placeholders in every tracked file, the same way every time; a second run changes nothing. The prefix table at the top of the script is the one source: the scan's `host-path` rule reads it too. `npm run scrub:host-paths -- --check` rewrites nothing, lists the offending files one per line and exits 1 when there are any; file arguments limit either mode to those files. The scrub never writes outside the repository and skips symlinks.

`npm run hooks:install` sets `core.hooksPath` to `scripts/hooks`. Its pre-commit hook runs `scan --staged` and the scrub `--check` on the staged files and refuses the commit when either fails. The hook is a convenience, not a control: `git commit --no-verify` skips it, and a clone without `hooks:install` never runs it. The scan in `scripts/verify` is the check that counts.

`npm run docs-check` (`node scripts/docs-check.mjs`) keeps the docs honest: it fails, naming the file and the phrase, when a required statement is missing (the four security statements under "Security notes" above, "lint, not a sandbox" in `packages/conversation/README.md`, "bypassable" in `docs/contributing.md`, the `docs/adapters.md` cases, and the required section headings in `docs/handoff-epic-2.md`), when a command written as code in the README or in `docs/` is not a command of the built program (skipped with a notice before `npm run build`), or when a stale string from an earlier plan is back in the docs a newcomer reads. The lists are at the top of the script.

Single steps: `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`.

Cardea is MIT-licensed (`LICENSE`). Pull requests follow `.github/pull_request_template.md`: the ticket, the tail of `npm run verify`, the gate summary and the demonstration output; `.env.example` lists the settings by name only.

Set `TMPDIR` to a scratch directory outside the repository before running the tests (`export TMPDIR=/path/to/scratch`): they copy the engine source, the repository and the scripts into temp directories to prove the checks fail on planted violations.

Slugs become paths only through `apps/receptionist/src/store/slug.ts`: call `parseSlug`, then `containedReceptionistDir` (which refuses symlinks and anything that resolves outside `<home>/receptionists/`), and create a directory with `makeReceptionistDirExclusive`. `test/store/slug.test.ts` fails if any other module joins the `receptionists` directory name with a variable.

### Instance home

The instance home is resolved in this order: the `--home` flag, `CARDEA_HOME`, the home of the user service `cardea where service install` wrote, then `cardea` under the XDG data directory (`$XDG_DATA_HOME`, else `$HOME/.local/share`). A home whose real path (symlinks followed) is inside this checkout or any git work tree is refused, so receptionist files and secrets cannot be committed by accident. Under `CARDEA_TEST=1` the last two are refused; the vitest setup gives every test a fresh `CARDEA_HOME` under a scratch `TMPDIR` and removes it afterwards.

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
cardea settings set studio response_rules.may_respond true    # a person confirms it at the terminal
cardea settings rules set studio answers --sources faq,offer  # answer callers' questions from public entries
cardea settings rules show studio                             # the answer rules, and whether it is answering
cardea settings set studio recording.audio_default false      # true, false or unset
cardea settings adapter studio memory none --yes              # <slug> <capability> <adapter-id|none>
cardea settings wizard studio memory                          # the setup wizard's steps for one capability
cardea settings wizard studio calendar                        # a calendar to find meeting invitations in (docs/calendar.md)
cardea settings wizard studio memory --adapter memory.builtin --yes
cardea settings install show
cardea settings install set public_base_url https://cardea.example.com
```

- `settings set` takes `type`, `level`, `response_rules.may_respond`, `recording.audio_default`, `recording.per_call_override` and `recording.announce`. Any other key, a value the key does not allow, or a document the schema rejects fails naming the problem, and nothing changes. Setting `type` changes the label only; it does not apply the type's other values again.
- Raising `level` to `responding` needs a confirmation: a person at the prompt, or `--yes`. Setting `may_respond` to `true` needs a person at the prompt. Lowering either needs none.
- `settings rules set <slug> answers` sets what it may answer callers and what it must never say. A change that lets callers hear more needs a person at the prompt; any other needs a confirmation. [`docs/response-rules.md`](docs/response-rules.md) explains the rules and the switches.
- `settings adapter` always asks for a confirmation, because it states what a change of adapter means: the data of the adapter in use until now stays at rest where it is and is not read, and the new adapter receives all writes from now on. The adapter must be registered for that capability and its own settings schema must accept its settings; an adapter with required settings is set up by the setup wizard. `secrets` is always `secrets.local`.
- `settings wizard <slug> [capability]` runs the setup wizard's steps for one capability of an existing receptionist: the adapter choice (Enter keeps the one in use), then the chosen adapter's own questions and protected values, then a review. Without `[capability]` it asks which one; only the capabilities the receptionist's type asks about during setup can be chosen, never `secrets`, and `answers` (what it answers callers) at level `responding`. Nothing outside that capability is asked or changed: an answer for another capability is refused by name. Confirming at the review counts as the confirmation `settings adapter` needs; with `--yes` nothing is asked, `--adapter <id|none>` gives the choice, and an adapter question with a declared default takes it. A protected value is typed at the masked prompt only and goes to `secrets.env`; if the change is refused or fails, the protected values this run wrote are put back as they were. When the stored choice changes (the adapter or its settings) it writes one `adapter_changed` audit row, as `settings adapter` does; a run that only replaces a protected value writes none.
- The `recording` block decides what is recorded ([`docs/recording.md`](docs/recording.md)). `audio_default` is "not chosen" until someone chooses, and a receptionist whose choice is not made takes no call; there is no silent default for audio. `announce` cannot be `false` while `audio_default` is `true`. On one live call the operator can stop the recording and start it, after the announcement; a caller can stop it for good and never start it. The `safety` block is shown and cannot be set here.
- `settings show` prints no secret. A rule block inside `response_rules` that belongs to another feature is shown by name and version only, and an adapter settings field whose name says it holds a credential is shown as `[redacted]`.
- Every change writes one row to the receptionist's `audit_log`: the key, the surface (`cli`) and the OS user, how the confirmation was given (`prompt` or `yes-flag`), and the value before and after only for `type`, `level`, `may_respond`, the recording flags and adapter ids. No other setting value and no secret is written. The values seeded at creation are audited too, marked `seeded`.
- Every change bumps `meta.settings_revision` in the receptionist's file. A running service reads the settings and the revision on each request, so it sees a change made by the CLI on the next one.
- The install-level setting `public_base_url` is stored in the registry file. It must be an `https` URL with no credentials, query or fragment. When the public listener is on, `doctor` checks the stored value; the environment variable `CARDEA_PUBLIC_BASE_URL` is used only while none is stored.

The migrations behind this are `src/store/migrations/receptionist/0003_settings.sql` and `src/store/migrations/registry/0002_install_settings.sql`. A home made by an earlier version is upgraded in place the next time it is opened, and a receptionist that predates settings reads as the default type until its first change stores them. The settings operations are `settings.show`, `settings.set`, `settings.adapter`, `settings.wizard`, `settings.install.show` and `settings.install.set`. The resolver reads the stored adapter choice for every new conversation. Not wired yet: the start check that blocks a receptionist whose stored settings name an unknown adapter is a function (`checkStoredSettings`), and the `doctor` finding for the stored `public_base_url` is a function (`installDoctorFindings`) that `cardea doctor` does not call yet: `cardea doctor` checks the environment variable only.

### Adapters

Every outside capability sits behind an adapter. The engine declares `secrets`, `memory`, `llm`, `stt` and `tts`. The application declares the remaining capabilities in `apps/receptionist/src/capabilities.ts`, including [contacts_sink](docs/adapters.md#contacts-sink-contacts_sink). Skip Contact book in the wizard to keep contacts in Cardea only. The adapters of a build are one static list, `ADAPTERS` in `apps/receptionist/src/adapters/index.ts`; `apps/receptionist/src/core/main.ts` builds the registry and the resolver from it and is the only module that does.

[`docs/adapters.md`](docs/adapters.md) is the contract for adapter authors: the capabilities, the descriptor, the scope and its secrets, the key grammar, the lifetime rule, the conformance harness and the limits. Adapters are trusted in-process code, and there are no adapters outside this repository.

Three limits an operator must know about adapter secrets (`secrets.local`):

- Mode 0600 on `secrets.env` and on a `_FILE` file protects against other local users only, not against root or anything that runs as the same user.
- Nothing is encrypted at rest. Deleting a secret is not secure erase.
- A secret passed as an environment variable shows in `/proc/<pid>/environ` and in `docker inspect`.

```sh
cardea adapters list                   # the eleven capabilities, each with its adapters
cardea adapters show secrets.local     # settings fields, declared names, wizard steps, doctor
cardea adapters check studio secrets   # <slug> <capability>: the doctor findings and a probe round trip
cardea doctor                          # includes the adapter findings and each install-default use
```

- `adapters list` prints one row per adapter under its capability, with a state and the command that chooses it. `active` is what a new install uses (`secrets.local` and `memory.builtin`), `alternative` is one registered beside it, `can be chosen` is one that no receptionist uses until you choose it, and "not available in this version" means this build has no adapter for that capability (`stt` and `email`). `planned` is an adapter that is not built yet (the studied phone carriers and the servers to rent): it is listed after the built ones with its ticket, shown greyed in setup and the operator UI, and refused if an answers file or `settings adapter` names it (docs/adapters.md, "Planned adapters"). What one receptionist uses is in `settings show`. `secrets` is always `secrets.local`; no command or setting changes that.
- `adapters show <adapter>` prints what the adapter declares: its settings fields, the names and purposes of the secrets it uses, its wizard steps and its doctor check. It never prints a value.
- `adapters check <slug> <capability>` resolves the adapter that receptionist uses, runs its doctor and, when the adapter declares the name `PROBE`, sets it, reads it back and deletes it again. It writes nothing else; a `PROBE` value the receptionist already had in `secrets.env` is put back and an install default is left alone. A capability that receptionist has no adapter for is reported as "not set for this receptionist" with the command that sets it, and one this build has no adapter for as "not available in this version"; neither is an error. A failing finding exits non-zero and names the fix.
- Adapter checks use no network. A doctor check that throws becomes a warning naming the adapter, and the others still run. Every finding is redacted before it is shown. A secret that a receptionist reads from the install default (the `_install` scope) because it has no value of its own is listed as a note, per adapter and name.

The adapter part of `doctor` is `createAdapterMechanism().doctor(home)` in `apps/receptionist/src/core/main.ts`; `cardea doctor` prints its findings after the instance checks of `runDoctor` (`apps/receptionist/src/core/doctor.ts`), each prefixed with the receptionist's slug.

Each time the resolver selects an adapter for a session it writes an `adapter_selected` row to that receptionist's `audit_log`, with the session id and the adapter id.

Two tests keep the mechanism static and isolated (`apps/receptionist/test/boundary/`): no file under `src/adapters/` imports from `core/`, `http/`, `cli/`, `home/` or `store/` or names the registry or the resolver (the one written exception is `secrets.local`, which opens its file with the private mode from `home/guards`), no module but `core/main.ts` calls `createRegistry` or `createResolver`, and nothing under `src/` loads a module with `import(` or `require(`, finds adapters by listing a directory or reads an adapter path from the environment. The CLI entry's own `import(` calls, which wait for the Node version check, are the one exception: literal paths, none of them an adapter. To add an adapter, import its descriptor in `src/adapters/index.ts` and name it in `ADAPTERS`.

### Messages and call records

Each receptionist keeps its calls, their turns and the messages taken in its own `cardea.db` (migration `0004_calls_messages.sql`); nothing reads across receptionists. A call is written once, in one transaction at call end, by `recordCall` in `apps/receptionist/src/calls/sqlite-store.ts` (the outcome sink of the call host): the call row, its turns (none when recording was off, only those before the stop when it was stopped, plus those after the operator started it again), the message and a `call_recorded` audit row holding ids, the outcome kind and the runtime and model ids, never text. Nothing is written during the call.

```sh
cardea messages list <slug> [--unread]   # newest first, with ids
cardea messages show <slug> <id>
cardea messages read <slug> <id>   # marks it read; audited as message_read
cardea calls list <slug>
cardea calls show <slug> <id>   # summary and transcript need read_sensitive
cardea knowledge public <slug>   # exactly what a caller could hear (docs/memory.md)
cardea contacts forget <slug> --phone <number>   # erases one person (docs/data-handling.md)
cardea memory export <slug> --to <file>
cardea retention run <slug> --dry-run
```

Every command takes `--home` and `--json`. What a caller said (caller name, callback number, reason, note, summary, transcript text) is untrusted data: the operations mark those fields, plain-text output prints them quoted and escaped under a `Quoted caller text:` header after the other fields, and the API and MCP return them in a separate `untrusted` field (see `docs/control-surfaces.md`). They are kept until you erase a person or set a retention period (see `docs/data-handling.md`).

Before opening a PR:

1. Run `scripts/verify` (or `scripts/gate-summary`, which also merges `origin/dev`) and push.
2. Open the PR against `dev` and name the ticket in its body (`Resolves PANT-1234`).
3. Paste the gate block from `scripts/gate-summary` into the PR body.
