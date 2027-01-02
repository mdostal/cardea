# What Cardea changes on a machine

Cardea is a program that answers a phone line, so it does things a desktop tool does not: it keeps running, it can start again after a restart, it downloads a few helper programs, and it can set itself up on a server you rent. This page lists all of it in one place: what is written, what is run, what is downloaded, what leaves the machine, and how to undo each part.

It is written for two readers: an operator who wants to know what they are installing, and a security reviewer or scanner that found one of these behaviours in the source and wants to know whether it is meant. Every row names the file that does it, so the claim can be checked against the code.

Nothing on this page happens in secret, and nothing is sent to the makers of Cardea: there is no telemetry and no account with us.

## What the installer writes

The installer is the file `install` of each [release](https://github.com/mdostal/cardea/releases); it is not in this repository or its download. It runs as you, never as root, and refuses to run with `sudo`. Its first lines list the same things.

| What | Where | How to undo |
| --- | --- | --- |
| The program, and a Node 24 if the machine has none | `$HOME/.local/share/cardea-app` | Delete the folder |
| The `cardea` command, a three-line launcher | `$HOME/.local/bin/cardea` | Delete the file |
| On macOS: a start-at-login entry for your own account, named `local.cardea`, and its log | The entry is one file in your account's folder for start-at-login entries. This page no longer spells its path, because the installer that writes it is no longer part of this source: the installer's first lines name the file, and on a Mac `cardea where show` prints its full path (`login_entry.file`) and whether it is there. The log is in `$HOME/Library/Logs/Cardea` | `launchctl bootout gui/$(id -u)/local.cardea` (`cardea where show` prints the command for your Mac), then delete the file it names. `--no-service` never writes it |
| Only with `--add-to-path`: one line ending in `# cardea` | Your shell's startup file | Delete the line. Without the option the installer edits none of your files and prints the line instead |

Your receptionists, callers, recordings and keys are in the instance home, `$HOME/.local/share/cardea` unless `CARDEA_HOME` says otherwise. The installer never writes there; setup does. Deleting that folder deletes them.

## What keeps it running

These are written only when you ask, by the command in the last column, and each is a file of your own user. None needs root and none holds a key or a token: a unit file carries paths and listener settings only. The one module that writes them is `apps/receptionist/src/service-manager/`; its first file says the same as this table.

| What | File, below `$HOME/.config` | Written by | Removed by |
| --- | --- | --- | --- |
| Cardea as a service of your user (Linux) | `systemd/user/cardea.service` | `cardea where service install` | `cardea where service remove` |
| The same in a Podman container | `containers/systemd/cardea.container` | `cardea where service install --kind podman` | `cardea where service remove` |
| The update check and its hourly timer | `systemd/user/cardea-update.service`, `cardea-update.timer` | `cardea update mode notify` or `auto` | `cardea update mode off` |
| One page for several companies | `systemd/user/one-cardea.service` | `cardea door start` | `cardea door stop --for-good` |

For a service of your user to start before you log in, Linux needs one setting that only you can switch on (`loginctl enable-linger`). Cardea reads whether it is on and tells you the command; it never runs it.

## Updates

Off by default. `cardea update mode notify` only checks and tells you. `auto`, which installs a new release by itself once no call is live, is one of the changes that wait for a person's approval. A release is installed only when its Ed25519 signature matches a public key in `release-keys/` (`apps/receptionist/src/update/verify.ts`); the same check is in both installers. A release that does not match is never unpacked.

## What it downloads and runs

Each of these is one pinned version. The download is checked against a SHA-256 written in the source before anything is unpacked or run, and a mismatch installs nothing.

| What | When | Pinned in | Kept in |
| --- | --- | --- | --- |
| Node | By the installers, when the machine has no Node 24.15 or newer | The release files `install` and `install-server` | The program folder |
| Tailscale's command-line client (Linux) | When you choose Tailscale for a private or fixed address and none is installed | `apps/receptionist/src/operator-address/pins.ts` | `tools/` in the instance home |
| livekit-server | `cardea talk --voice` with the local voice runtime, first use | `apps/receptionist/src/adapters/voice-runtime/livekit/pins.ts` | `tools/` in the instance home |
| Google Chrome Stable (Linux) | `cardea setup chrome`, for the meeting browser | `apps/receptionist/src/adapters/channel/meet-browser/pins.ts` | The instance home; unpacked, not installed system-wide |
| Caddy | By the server installer | The release file `install-server` | `/usr/local/lib/cardea-server` |

`npm ci` in every documented install passes `--ignore-scripts`, and `.npmrc` sets it for a plain `npm install`, so no dependency runs code at install time.

## What listens, and what leaves the machine

- **The operator listener** (the page, the API and MCP) is on the loopback address unless you give it another one, such as a private Tailscale address. It is never on the public listener. In the container image it listens on every address inside the container, and the image publishes no port.
- **The public listener** serves the phone company's routes and nothing else. The free fixed address through Tailscale Funnel (`apps/receptionist/src/tunnel/`) or your own address publishes that listener only.
- **Calls out** go to the providers you set up: the phone company, the model and voice services, your calendar, and the meeting service. Each is an adapter you chose in setup; none is contacted before you choose it.
- **One name lookup** goes to a public resolver: when you use the fixed free address, Cardea asks whether its `ts.net` name is known on the internet yet, because Tailscale on the machine answers its own names itself. It asks `dns.google`, and `cloudflare-dns.com` when the first does not answer, over https by name (`apps/receptionist/src/public-address/service.ts`). The question holds that one name and nothing else.
- **One look at the releases page** happens before Cardea orders a server for you (`cardea host rent`, OVH US): it asks `github.com` which release is the newest and whether its signed archive is there, because that is the one the new server downloads (`apps/receptionist/src/where/release-files.ts`). The request holds nothing about you or your install, and it is not made when you hand over an archive.
- **Keys** you enter are kept in one file in the instance home that only your user can read (mode 0600). Cardea refuses to read it when the mode is looser (`apps/receptionist/src/adapters/secrets-local.ts`), `cardea doctor` reports it, and backup, storage copy and a move to another machine never copy it.

## Your own server

These happen only when you ask Cardea to move to a server, and they use your own SSH set-up: your keys, your agent and your `ssh` program. Cardea never reads or copies a private key.

| What | Where in the source | Control |
| --- | --- | --- |
| Runs commands on your server over SSH, and the installer there | `apps/receptionist/src/where/host.ts`, `install-on-server.ts`, `move.ts` | Batch mode, so nothing is typed into a prompt; the host name is checked against a fixed pattern and passed as an argument, never as shell text. No key or token is copied: the packed install leaves the secrets file out and the server makes its own token |
| Puts your SSH public key on a server you rent | `apps/receptionist/src/where/operator-key.ts`, used by `adapters/host/*.ts` | You give it: the public key line, or the file that holds it. Cardea looks for no key itself. The text must be one Ed25519 public key line or nothing is sent. For a server you already have, `ssh-copy-id` installs a key and chooses it as OpenSSH does (`where/bootstrap.ts`) |
| The server installer | The release file `install-server`; when Cardea installs a server it has just rented (`cardea host rent`, OVH US) it fetches this file and checks its SHA-256 against `release-files.sha256` before the server is ordered or touched | Run by you, as root, on your own server. Its first lines list the users, files, services and the firewall table it adds. `sudo cardea-server uninstall` removes them and keeps your data; `--delete-data` removes that too |

## The meeting browser

To join a Google Meet, Cardea starts an ordinary Google Chrome on a profile that belongs to the receptionist and steers it through Chrome's remote-debugging connection (`apps/receptionist/src/adapters/channel/meet-browser/`).

- On Linux it draws on a separate virtual display, so your own desktop, speakers and notifications are left alone.
- The connection is local to the machine and closes with the meeting. Chrome's environment is built from an allow list.
- **You sign the profile in yourself, once.** Cardea stores and types no Google password, and passes no switch that hides from a site that Chrome is being steered.
- The profile folder holds the session of that Google account. Backup and a move leave it out.

## Other programs Cardea starts

Cardea starts another program from the nineteen files below and from no other. `npm run lint` refuses the import that starts a program in any other file of the product (`biome.json`), and a test keeps that list and this table the same. Each program is started with a list of arguments. Where a short shell program is needed, its text is fixed and values are passed to it as arguments, never pasted into it; those places are listed under `shell-string` in `scripts/security-allow.json`.

Paths are below `apps/receptionist/src/`.

| File | What it starts | When |
| --- | --- | --- |
| `adapters/channel/meet-browser/attach.ts` | Google Chrome, on the receptionist's own profile | Joining a meeting |
| `adapters/channel/meet-browser/display.ts` | `gamescope` or `Xvfb`: the separate display that Chrome draws on | Joining a meeting on Linux |
| `adapters/channel/meet-browser/install.ts` | `dpkg-deb --extract`, to unpack the checked Chrome package into the instance home | `cardea setup chrome` |
| `adapters/channel/phone-sip/bridge.ts` | `livekit-sip`, with its settings in its environment, so no key is on a command line | A SIP trunk line on the local voice runtime |
| `adapters/memory/mcp/client.ts` | The memory server you named in settings, with no shell and an environment built from those settings only | Memory kept in an MCP server |
| `adapters/secrets-portunus.ts` | The Portunus command named in `secrets-portunus.json` (`portunus` unless you set another), with no shell, the value only on its standard input and the install's own vault as its home | Reading or saving adapter keys, only when that file is in the home |
| `adapters/storage/restic.ts` | `restic`, with its password and bucket keys in its environment, never in its arguments | Backups to storage you chose |
| `adapters/voice-runtime/livekit/supervisor.ts` | `livekit-server` and Cardea's own voice worker, on the same Node | The local voice runtime |
| `approval-channel/portunus-verifier.ts` | The approval program you named (`portunus proof` unless you set another) | When approvals are carried over a channel |
| `cli/restart.ts` | Cardea itself again, with the same command | After an update, when no service manager restarts it |
| `core/doctor.ts` | `git config --get core.hooksPath` | `cardea doctor` in a source checkout |
| `home/access.ts` | On Windows: `whoami`, `icacls` and PowerShell, each from the system folder and never looked up on `PATH` | Making the instance home private on Windows |
| `meetings/capture/sources.ts` | `pw-record` or `parec` | Recording a meeting you start on this machine |
| `operations/interactive/flayr-link.ts` | Your default browser (`open`, `xdg-open` or `explorer`), on one address | Linking a character account |
| `operations/interactive/live-meeting.ts` | The live meeting check script of a source checkout, on the same Node | `cardea check live meeting`, in a source checkout |
| `operator-address/tailscale.ts` | The `tailscale` client | A Tailscale address |
| `process/tree.ts` | On Windows: `taskkill`, to stop a program above together with what it started | Stopping any of these |
| `where/bootstrap.ts` | `ssh-copy-id` at your terminal, so its prompts are yours | First login to a server you rented |
| `where/host.ts` | `ssh` in batch mode, and programs on this machine by argument list; the service manager's commands go through it | A move to a server, an update, the service commands |

## What Cardea does not do

- On your own computer it does not run as root and asks for no administrator password. Root is used only on a server you set up: by the server installer you run there, and by the commands it installs.
- It does not edit your shell's startup files unless you pass `--add-to-path`.
- It does not read your SSH keys, your browser's own profile, your keychain or any file outside its program folder and instance home, apart from a file you name yourself (the SSH public key above, an answers file, a file to import).
- It does not send anything to its makers.
- It does not switch off certificate or host-key checks.

## For people who build Cardea

- `npm run security:lint` keeps each behaviour on this page in the files named here. A hit anywhere else fails the check, and the commit hook, until the file is reviewed and listed in `scripts/security-allow.json` with a reason, a review date and an expiry date.
- `npm run lint` keeps the starting of other programs in the files of the table above.
- `npm run audit:security` runs both with the personal-data scan, the dependency audit, the lockfile check and, where they are installed, `shellcheck`, `hadolint`, `gitleaks` and `semgrep`.
- A release archive holds the program and its documents. The tests, the planning records and the research runs stay in the repository (`.gitattributes`), so an install does not carry the hostile test conversations or the recorded study runs.

See [`docs/contributing.md`](../contributing.md#security-checks). To report a fault, see [`SECURITY.md`](../../SECURITY.md).
