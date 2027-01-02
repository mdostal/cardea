# From this computer to a server

This guide takes a Cardea you have set up once, on your own computer, and makes it run somewhere that stays on: this computer as a service, a server you already have, or a server Cardea rents for you. It goes from an empty server to a receptionist answering calls, then covers the address callers reach, moving an existing install, updates, backups and how to stop paying.

**The shortest way to an empty server is [install-server.md](install-server.md)**: one command there sets up Cardea, the web server with its certificate and the firewall, and the page does the rest. This guide covers the other ways too.

Each step is one command at the terminal. Every command is also an operation on the operator API and the MCP server ([control-surfaces.md](control-surfaces.md)), but anything that spends money, moves data or enters a secret only becomes a pending approval there: a person approves it at the terminal with `cardea approve <id>`, or in the signed-in browser where [browser-approvals.md](browser-approvals.md) allows it. The details behind each step are in [where-it-runs.md](where-it-runs.md), [install-server.md](install-server.md), [updates.md](updates.md), [receptionist-lifecycle.md](receptionist-lifecycle.md) and [restore-drill.md](restore-drill.md).

## Before you start

- Cardea is installed and `cardea doctor` passes on your computer. If not, start with the README ("Install in five minutes") and [first-receptionist.md](first-receptionist.md).
- You know the short name (slug) of the receptionist you want to move: `cardea receptionist list`.
- For a server: an SSH key pair of your own. `ssh-keygen -t ed25519` makes one if you have none, and says where it saved the public key (a file ending in `.pub`). Cardea does not look for your key: where a provider needs it, you name that file.

## 1. Choose where it runs

| Where | Good for | Size | Monthly cost of the server |
| --- | --- | --- | --- |
| This computer | trying it, or a computer that is always on | what you have | nothing extra |
| A server you have | you already pay for a Linux server | 2 cores, 4 GB for calls and two meetings in a browser | what you pay now |
| OVH US (rented by Cardea) | Cardea orders, logs in, runs install-server and checks the address | VPS-2: 4 cores, 8 GB | about $8.50 to $10 |
| Hetzner Cloud | Europe and US locations | 2 or more cores, 4 GB | about $6 to $12 (US locations cost more) |
| Vultr | many regions, no account needed to see prices | 2 cores, 4 GB | about $20 to $24 |
| DigitalOcean | many regions | 2 cores, 4 GB | about $24 |
| IONOS Cloud | IONOS customers | a Cube with 2 cores, 4 GB | billed by the hour; the quote shows it only to an account |

The prices are rough ranges from the providers' public price pages, checked 2026-12-25, and change without notice. Cardea never uses them: it reads the live price at quote time and again before it orders, and stops if the price changed. The quote is the number to trust.

How big to go:

- **Phone calls only:** 2 cores and 2 GB is enough; a phone call runs inside the service.
- **Meetings in a browser:** each one needs about 1.3 GB. A 4 GB server holds 2 at once, 8 GB holds 5, 16 GB holds 11 ([install-server.md](install-server.md)). A meeting joined by a hosted bot or by dialling in takes no memory here.
- Two cores at least, so a call and a meeting never wait on each other.

The server is only one part of the bill. The model, the voice and the phone number are billed by their providers to your keys, the same wherever Cardea runs: see "How it runs" in the app, or `cardea settings show <slug>`.

## 2a. This computer, as a service

Cardea starts at boot and restarts itself if it stops. Nothing needs root.

```sh
cardea where service install --kind systemd     # or --kind podman
cardea where show                               # service: {"kind":"systemd","enabled":true,...}
```

If it says your user does not "linger", the service only runs while you are logged in. Run the one command it names (`sudo loginctl enable-linger "$(id -un)"`) and check again. To stop running it as a service: `cardea where service remove`.

Skip to [3. The address callers reach](#3-the-address-callers-reach).

## 2b. A server you have

**An empty Debian server** that is only for Cardea: use [install-server.md](install-server.md) and skip to section 4. The steps below suit a server that also does other work, and take one receptionist.

**Prepare the server once.** It needs Debian or Ubuntu, a normal (not root) user you reach with your SSH key, and either Podman or Node 24.15 with npm. As that user on the server:

```sh
sudo apt-get update && sudo apt-get install -y podman uidmap dbus-user-session
sudo loginctl enable-linger "$(id -un)"
```

From your computer, check that the login works without a password prompt:

```sh
ssh -o BatchMode=yes you@server.example.org true && echo ok
```

**Move the receptionist.** From your computer:

```sh
cardea where move <slug> --host you@server.example.org
```

It asks you to approve at the terminal, then checks the server, copies Cardea and builds it under `$HOME/.local/share/cardea`, copies the receptionist's settings and data **without secrets**, installs the user service and waits for its health check. When it finishes it prints three things to do:

```sh
ssh -N -L 18752:127.0.0.1:8752 you@server.example.org            # then open http://127.0.0.1:18752/ui/
ssh -t you@server.example.org .local/share/cardea/bin/cardea settings wizard <slug> <capability>   # once per secret it lists
ssh -t you@server.example.org .local/share/cardea/bin/cardea doctor
```

The receptionist on the server stays blocked until every secret it lists is entered there and `doctor` passes. The copy on your computer is not changed. A receptionist with a phone number does not answer on the server while your computer still has it. Remove the local one with `cardea receptionist remove <slug>`, then run `cardea where answer` on the server, so the two never answer the same number.

If the move stops, it says what it found (no Node and no Podman, no user services, a host key it does not know). Fix that on the server and run the same command again.

## 2c. A server Cardea rents for you

Get a quote, ask for the rental, approve it at the terminal. Nothing is ordered before you approve, and the provider key is typed at a hidden prompt, used for that one step and never saved.

**OVH US** (Cardea orders, logs in and installs, ending in a server that answers calls):

1. Make an OVHcloud US account and add a payment method under Billing: <https://us.ovhcloud.com/manager/>. Buy the web name callers' phone company will use (like `calls.example.org`) wherever you buy names.
2. `cardea host quote --region US-EAST-VA` (or `US-WEST-OR`). The price is read from OVH at that moment, for the month-to-month term; a price that needs a year paid in advance is never offered. It is the price before tax.
3. `cardea host rent <slug> --region US-EAST-VA --monthly-usd <price> --address <web name>`, then `cardea approve <id>`. The approval names the price before tax, the tax when OVH tells it, and the total; check those, the region and the receptionist before approving. If OVH tells the tax only at checkout, the approval says so, and an order whose total is above the price you approved stops with nothing bought. That message names the tax and the total and gives the command to ask again at that total (`--tax-usd <tax> --total-usd <total>`); the order then goes through at that total and no higher.
4. Open OVH's key page from the link it shows (the rights are filled in; leave the validity at one day) and type the three keys at the hidden prompts.
5. Cardea then does what [install-server.md](install-server.md) does, and shows each step as it goes:
   1. the first login: compare the SSH fingerprint with the one in the OVH console, then type the server's initial Debian password once, so your SSH key is put there;
   2. it copies the server installer there: the `install-server` file of the release you run, taken from the folder of your release archive or update feed, else from the release's page, and used only when its SHA-256 is the one your Cardea names (`release-files.sha256`). Cardea gets and checks it before the order. It also looks up which release the server would download, and orders nothing when that one is older than the Cardea you run (an older one may not be able to take over this install) or has no signed archive yet. With an archive handed over (`CARDEA_SERVER_RELEASE`) it checks that one instead: its version and its signature;
   3. runs it: Cardea as its own user started at boot, Caddy with a certificate for the web name, a firewall and signed updates (`cardea-update.timer`);
   4. copies the receptionist there without its secrets and takes it in;
   5. sets the web name there with `cardea public-address set`, which you approve at that terminal;
   6. checks once whether `https://<web name>` answers, and says so plainly. If it does not, no call can arrive yet: it names the DNS record to make where you bought the name, and `ssh -t debian@<service> sudo cardea public-address check` checks again.

   Then type the receptionist's keys on the server (`ssh -t debian@<service> sudo cardea settings wizard <slug> <capability>`, as it lists them) and let that copy take the calls with `sudo cardea where answer`.

install-server installs the release that the releases page marks as the newest. To install another signed release, put its archive, its signature and, for 0.1.3 or newer, its `install` file into one folder and point Cardea at the archive before approving: `CARDEA_SERVER_RELEASE=/path/to/cardea-x.y.z.tar.gz`. The server installer takes only an archive signed with a Cardea release key, so a build signed with a key of your own is refused, and Cardea says so before anything is ordered. install-server sets up no backups: connect them yourself on the server (section 7).

Keep the order number it prints. If anything stops after the order, the server is still paid for: `cardea host inspect <service>` shows it, and the message says how to finish by hand: copy the `install-server` file of your release there and run `sudo bash install-server` ([install-server.md](install-server.md)), then `sudo cardea public-address set <web name>` and `sudo cardea public-address check` there.

**Hetzner, Vultr, DigitalOcean, IONOS** (Cardea orders the server; you finish the install):

```sh
cardea host quote --provider host.vultr --json                     # or host.hetzner, host.digitalocean, host.ionos
cardea host rent <slug> --provider host.vultr --region ewr --plan <plan> --monthly-usd <price>
cardea approve <id>
cardea host inspect <id> --provider host.vultr                     # wait for running / active
```

Hetzner also needs `--ssh-id <key-id>` (the SSH key you registered in the project). IONOS, Vultr and DigitalOcean need `--public-key-file <file>`, the file holding your SSH public key (or `--public-key "<line>"` with the line itself), and install that key on the new server so that you can sign in. Hetzner, DigitalOcean and IONOS need a key even for the quote; Vultr does not. When the server is running, find its address in the provider's console, log in as root, make a normal user and prepare it as in 2b, then run `cardea where move <slug> --host <user>@<address>`.

Keep the ID the rental prints: you need it to stop paying. If a rental breaks after the order was sent, Cardea names the order and keeps `host-pending-<order>.json` in the Cardea home; look for that order at the provider before trying again, then delete the file.

## 3. The address callers reach

There are two addresses, and they are kept apart on purpose.

**Your own screen (the operator UI)** listens on `127.0.0.1:8752` on the server and is never opened to the internet. Reach it in one of three ways:

- An SSH tunnel, nothing to set up: `ssh -N -L 18752:127.0.0.1:8752 <host>`, then open `http://127.0.0.1:18752/ui/`.
- Tailscale, for your phone too: `cardea operator-address set --provider tailscale`. Turn on HTTPS certificates in Tailscale when it asks; Funnel must not lead to this port. Tailscale supplies the certificate.
- An https name of your own in front of the operator port, reachable only by you: `cardea operator-address set --provider own_url --url https://desk.example.org`.

Each change is approved at the terminal; `cardea operator-address show` shows the result and `cardea doctor` checks it. Then `cardea ui pair` prints the address and a sign-in code.

**The public address (for the phone carrier)** is the https address the carrier sends calls to. It only exists for a receptionist with a phone number, and it serves only the call routes.

- **A free fixed address** (`tailscale`, the wizard's default): a Tailscale name that stays the same at every start, with no domain and no certificate to manage. `cardea public-address fixed`, or the button on the page; see [phone.md](phone.md#a-free-address-that-stays-the-same).
- **Your own https address** (`own_url`): for a number people rely on. On a server set up with [install-server.md](install-server.md) the page asks for the name, says which DNS record to make and checks it; the certificate comes by itself. `cardea public-address set <address>`, `check` and `show` do the same at the terminal. Anywhere else, put a web server with a certificate in front of `127.0.0.1:8753` that forwards only `/hooks/*`, `/ws/*` and `/_cardea/ping`, and choose `own_url` with that address.

`cardea tunnel status` shows the public address in use; `cardea doctor` warns when it is not plain https.

**On Windows (x64)** Cardea fetches its own `livekit-server.exe` for browser voice, from a pinned release whose checksum it checks before anything is saved, and keeps it in the Cardea home. Tailscale is never fetched there: install it from tailscale.com first, and Cardea uses that install (in `Program Files` or on `PATH`); without one, `cardea operator-address set --provider tailscale` says Tailscale is not installed and changes nothing. Windows on ARM has no pinned release of it; use a LiveKit server of your own. Running these on a real Windows computer is not proven live yet (`docs/live-checks.yaml`, `windows-helper-binaries`).

## 4. Check it answers

On the server (prefix each command with `ssh -t <host> .local/share/cardea/bin/` when you are on your computer):

```sh
cardea doctor                     # no fail
cardea status                     # <slug>: ready, and the service line
cardea try <slug>                 # a typed test conversation
```

Then call the number from another phone. It should answer, and the call should show in the operator UI. If you moved a receptionist that already had callers, check one of them: `cardea contacts card show <slug> --phone <their number>`.

## 5. Moving an install that already has callers

`cardea where move` takes one receptionist. To take everything (all receptionists, names, knowledge, callers, numbers and settings), pack the install on one machine and unpack it on the other:

```sh
cardea where pack --to <folder>           # here: names the folder it made; this copy stops answering
cardea where unpack --from <folder>       # there, after copying the folder over (on a server: sudo cardea-server unpack <folder>)
```

Keys are not in the folder: "Where it runs" lists by name what to paste again. The same two commands bring it back. The steps are in [install-server.md](install-server.md#moving-an-install-over).

With encrypted off-site backups connected (section 7), `scripts/restore-drill` rebuilds an install from the latest nightly backup.

## 6. Updates

Cardea installs only signed releases, builds them beside the running one, and puts back the old code and databases if anything fails.

```sh
cardea update check --host <host>      # from your computer: the running version and the newest
cardea update apply --host <host>      # install it now; it waits if a call or meeting is live
cardea update mode notify              # on the server: an hourly check that only records new releases
cardea update mode auto                # on the server: install by itself, never during a call or within an hour of a meeting (approved at the terminal)
```

While the repository is private and no release is published, the server takes its releases from a folder, and you send each signed release there from your computer over the same SSH:

```sh
cardea update source folder:<server home>/cardea-releases   # once, on the server
cardea update send <server> --from <absolute path of dist-release>   # each release, from your computer
```

The release is checked again on the server when it arrives, a damaged or unsigned one is refused and the folder stays as it was, and a newer release there is never replaced. The server's own hourly check installs it (with `update mode auto`), or `cardea update apply --host <host>` does it at once. `node scripts/release-sign.mjs <tag> --key <key> --out dist-release --send <host>` signs and sends in one step.

Details: [updates.md](updates.md#a-private-install-without-published-releases).

## 7. Backup and restore

A backup never holds secrets: after a restore you type them again.

- **One-off, to a folder:** `cardea receptionist backup <slug> --to <dir>`. Keep it private; it holds transcripts and contacts unencrypted.
- **Every night, encrypted, off the server:** `cardea storage connect <repository>` with a Backblaze B2 bucket or an SFTP account (a Hetzner Storage Box, for example). It needs restic on the server. Backups run at 03:00 and keep 7 daily, 4 weekly and 6 monthly. `cardea storage backups` lists them.
- **Restore:** `cardea receptionist restore --from <dir>` into an empty home, or `scripts/restore-drill` from the encrypted repository. Run the drill once on a fresh machine to know it works ([restore-drill.md](restore-drill.md)). Keep the repository password away from the server: without it no backup can be restored.

## 8. How to stop paying

Do these in order, so nothing keeps billing and nothing is lost.

1. **Keep a copy** if you may want it back: `cardea receptionist backup <slug> --to <dir>` on the server, and copy the folder home.
2. **Stop the receptionist:** `cardea receptionist remove <slug> --backup-to <dir>` on the server. It finishes live calls first.
3. **Give back the rented server:** `cardea host release <id>` (add `--provider host.hetzner`, `host.vultr`, `host.digitalocean` or `host.ionos`), approved at the terminal. For OVH run it once with the token blank, then again with the confirmation token OVH emails you. Check in the provider's console that the server is gone: billing stops only then. A server you have yourself is cancelled with its provider.
4. **Release the phone number** in your carrier's console (Plivo or Twilio). Cardea does not release numbers; a number you keep goes on costing its monthly fee.
5. **Off-site backups:** delete the bucket or the Storage Box with its provider if you no longer want them.
6. **Model and voice keys:** cost nothing while unused. Revoke them with their providers if you are done.

## Rehearsal

Before relying on this guide, follow it word for word on a clean machine and a fresh server, and note every step that was unclear or failed:

1. A clean Mac or Linux computer: install from the README, set up one receptionist with a phone number.
2. Section 2a, then 2b against a fresh Debian server (or 2c with one rental), then 3 with the fixed free address.
3. Section 4: a real call reaches the server.
4. Sections 6 and 7: one `update check --host`, one backup, one restore into an empty home on a second machine.
5. Section 8: release everything, and confirm with each provider that nothing is still billed.

Status: the server part is rehearsed in containers by `../cardea-ops/scripts/server-rehearsal.mjs`: an empty Debian server to an answered call, a move over and back, a restart, an update, the page over WireGuard and an uninstall, on Debian 12 and 13 (2026-12-26). It uses a certificate authority and a phone company of its own. A real domain, a real provider and a real call are still to be done. Live rentals are proven only against fake provider APIs so far (see each provider's "not proven live yet" note in [where-it-runs.md](where-it-runs.md)).
