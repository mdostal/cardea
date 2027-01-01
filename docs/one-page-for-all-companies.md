# One page for all your companies

Every company has a Cardea of its own: its own service, folder, databases and keys (D58). A small service beside them, called the door in the code and in this document, gives your devices one address and one sign-in for all of them. It passes calls on and holds nothing of a company. A Cardea that never joined it works as before.

## Setting it up (six commands for three companies)

On the computer your three companies already run on, at a terminal (replace the three folders with the folders your companies keep their data in):

```sh
cardea door add /path/to/company-one
cardea door add /path/to/company-two
cardea door add /path/to/company-three
cardea door address
cardea door start
cardea door code
```

Open the printed address on your phone or laptop, type the code, and all three companies are in the same window. Pressing the company's name switches between them without a new code. A company you add later appears on the devices that are signed in already; no new code is needed. Each company must run a version of Cardea that knows this page.

## Undoing it (one command)

```sh
cardea door stop --for-good
```

This stops and removes the `one-cardea.service` unit, ends every session the shared page opened in every joined company, clears the list of companies and devices, and gives the Tailscale Serve address back (leaving any other program's port alone). Each company's own service, data, direct browser sign-ins and own address continue working as before.

## Commands

| Command | What it does |
|---|---|
| `cardea door add <folder>` | Adds a company, by the folder it keeps its data in. |
| `cardea door remove <company>` | Takes one company off the page. The company and its own address stay as they are. |
| `cardea door list` | Shows the companies, whether each runs, and the shared address. |
| `cardea door address` | Shows the address, or chooses it once. `--port` names a port, `--yes` skips the question. |
| `cardea door start` | Installs, enables and starts `one-cardea.service` now and after every restart. |
| `cardea door stop` | Stops the service while keeping its address, companies and devices. |
| `cardea door stop --for-good` | Undoes everything: ends all door sessions, removes the service, clears companies/devices and gives back the address. |
| `cardea door code` | Prints a one-time code at a terminal only. It works once, within 30 minutes. |
| `cardea door devices` | Lists the devices that are signed in. |
| `cardea door devices remove <device>` | Signs one device out of every company at once, by its number or name. |

These commands act outside every company, so the operator API and MCP do not have them (D27, D255).

## Staying up, updates and doctor

**After a restart.** `cardea door start` installs and enables the systemd user unit `one-cardea.service` (`WantedBy=default.target`, `Restart=on-failure`, no secrets inside). Together with each company's own user unit, the door and the companies start again automatically when the computer restarts (enable user linger with `loginctl enable-linger <user>` if no session stays signed in). Its files live in `cardea/door/` inside the config folder of your account (`$XDG_CONFIG_HOME`, else `.config`), mode 0600.

**Updates and rollback.** When `cardea update apply` updates a program folder shared by companies and `one-cardea.service`, it stops `one-cardea.service` **first**, updates and migrates every company on that folder, and starts `one-cardea.service` **last** with the new page. If any company or the door fails its health check, the rollback puts the old code and databases back and restarts the companies first and the door last on the previous version. A door that was stopped before the update stays stopped.

**Doctor.** `cardea doctor` checks the shared page whenever it is set up on the account: it reports whether the door is running, on which address, and names any joined company it cannot reach. When the shared page is not set up, `cardea doctor` says nothing about it.

**The address.** Published with Tailscale Serve over HTTPS for devices in your own tailnet only. It takes port 443, or the next free one of 8443 to 8449, and tells you before taking it. The address then stays fixed so home-screen icons and sign-ins remain valid. Without a Tailscale address the page works on this computer only, at `http://127.0.0.1:8740/ui/` (or `CARDEA_DOOR_PORT`).

**Never on the internet.** With Tailscale Funnel on for that address, the shared page refuses to start, and any request arriving through Funnel is refused.

## How it works

Your device holds one token, for the shared page. For each company you open, the door holds a browser session of that company in memory only and swaps its token in place of yours. Your device never receives a company's token, and a company never sees yours.

**What passes.** An exact allowlist of routes (`apps/receptionist/src/door/routes.ts`): browser-allowed operations, approvals and settings of the page, live event and voice streams, recordings, character models, voice talk and dictation. Any route on no list is refused (enforced by tests). Unusual paths are refused; of URL escapes only `%3A` (used in conversation IDs) passes.

**What stays on the company's own page.** Google sign-in, the Google Meet side panel, adding a company, machine-level operations (`operator_address.set`, `where.move`, `where.service.install`, `update.apply`, including approving ones already waiting), and API/MCP clients stay on the company's own address. The page tells you where it applies.

**What is checked.** The `Host` header, origin on changes, and bearer token. Proxy headers from outside (`x-forwarded-for`, `via`, cookies, etc.) are stripped, and the door marks each forwarded call as coming through it.

**Devices.** A sign-in lasts 30 days from its last use (a year at most); without "remember", 12 hours. Removing a device cuts its streams and tokens at once (under a second). Any company that is down when a device is removed is told as soon as it returns, and the door refuses the removed device immediately meanwhile.

**Limits.** Five wrong codes lock sign-in for a minute. Each device may hold at most 32 open streams and sockets. A voice talk socket must authenticate within five seconds. Slow readers are back-pressured rather than buffered.

**A company that is away** answers `company_down`; the other companies stay usable, and it recovers automatically when it starts again.

**Measured footprint** (`node ../cardea-ops/scripts/measure-door.mjs`, stand-in model and voice servers on loopback):
- Added voice talk roundtrip delay through the door: under 1 ms median (budget: <= 20 ms).
- `cardea door serve` memory: ~47 MB private (`RssAnon`) / ~128 MB total `VmRSS` idle, and ~48 MB private / ~128 MB `VmRSS` with 3 open SSE streams and 1 active voice talk socket.

Note: automated tests, the real-browser loopback walk (`../cardea-ops/scripts/walk-one-page.mjs`), isolated systemd restart rehearsal and latency/memory measurements pass; a live check over a real Tailscale network from a real phone is still open (**not proven live**).

## What a company does for it

A company joins with a 32-byte random key and stores only its SHA-256 digest in `<home>/door-key.json` (mode 0600). With that key the door can call three routes and nothing else:

| Call | What it does |
|---|---|
| `POST /api/v1/door/session` | Opens or renews a browser session for one device. The session ID stays the same; the previous token stops. |
| `POST /api/v1/door/session/end` | Ends the session of one device. |
| `GET /api/v1/door/hello` | Returns the company's name and version. |

All three answer 404 in a company that never joined. Wrong keys have a separate rate limit.

Door sessions reach every receptionist of that company, are never administrators, and carry a `via: door` mark so they never count as the computer Cardea runs on. Removing a door session on a company's own Devices page keeps that device out of that company until it signs in anew. Every join, session open/end, removal and leave is written to the company's audit log with the device ID and label (never a key or token). When a company leaves (or `cardea door stop --for-good` runs), its key is removed and every door session ends at once.
