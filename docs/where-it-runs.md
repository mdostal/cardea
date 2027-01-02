# Where it runs

The whole path from this computer to a server, step by step, with sizes, costs, addresses, updates, backups and how to stop paying, is in [deploy.md](deploy.md). This page is the reference behind it.

Cardea runs on the machine where you set it up. The setup wizard asks where it should run and what runs its model, and `cardea where` changes both later. Every command below is also an operation on the operator API and the MCP server (see [control-surfaces.md](control-surfaces.md)).

## This machine (the default)

Press Enter at "Where Cardea runs" (`this-machine`) and it stays here. "Start Cardea at boot?" defaults to no: you run `cardea start` yourself. Answer yes and the next question picks the service; setup writes it and starts it:

- **systemd** (the default): a service file of your own account, running this machine's Node and Cardea. `cardea where show` prints its full path (`file`); it is below your account's config folder, and a second home's file has a name of its own.
- **Podman**: a Quadlet file, `$HOME/.config/containers/systemd/cardea.container`, running an image built from this checkout's `Dockerfile`. The container is read-only, drops every capability and publishes the operator port on 127.0.0.1 only.

```sh
cardea where service install --kind systemd     # or --kind podman
cardea status                                   # the receptionists, then service: {"kind":"systemd","enabled":true,...}
cardea where show                               # the same, on its own
cardea where service remove                     # stops it and removes the file
```

Both are user services: nothing needs root. A user service starts at boot only when your user "lingers"; when it does not, setup says so and names the one command that turns it on (`sudo loginctl enable-linger "$(id -un)"`). On a machine with no systemd user manager the receptionist is still created, and setup names the reason and the command to try again.

Over the API or MCP, setup does not install a service: it returns the command for a person to run at the terminal.

### Two homes on one machine

Each home has its own service, port, update timer and restart, so a second home never takes over the first. The first home on the machine keeps the names it always had: `cardea.service` (or `cardea.container`), `cardea-update.timer`, and ports 8752 and 8753. Every other home gets names of its own, `cardea-<folder>-<hash>.service`, `cardea-<folder>-<hash>-update.timer` and a container of the same name, from its folder name and a hash of its path, and its service file carries free ports: the second home `CARDEA_PORT=8762`, `CARDEA_PUBLIC_DEFAULT_PORT=8763` and `CARDEA_VOICE_PORT_BASE=30000`, the third 8772, 8773 and 30300, and so on.

```sh
CARDEA_HOME="$HOME/cardea-annex" cardea where service install   # writes cardea-annex-<hash>.service; cardea.service keeps running
CARDEA_HOME="$HOME/cardea-annex" cardea where service remove    # removes that home's service only
```

Cardea finds a home's service by the home its file names (`Environment=CARDEA_HOME=` or the Podman `Volume=`), so installing a service again, an update, `cardea where answer` and a restart from the operator page each stop and start that home's service only. Removing a home's service, and `cardea update mode off` for it, remove only that home's files. A `cardea.service` that names no home (one written by hand) is taken as the home's own, as before. Ports you set yourself in the environment win over the ones Cardea picks. Two homes installed with the installer into the same install folder share its program, so an update takes both along: it waits until neither has a call or a meeting, stops both, copies the databases of each aside, migrates them, and starts and checks both; if one does not answer, both go back to the old version with the databases they had. A home that was switched off is copied and migrated too, and stays off.

On the computer Cardea runs on, **Add a company, or Personal**, where you choose a company, makes such a second home with its service in one step, and the list of companies links the homes of this computer to each other; see [Separate Cardeas on this computer](receptionist-names.md#separate-cardeas-on-this-computer-pant-3663-d140).

### macOS: keeps running after the window closes

On macOS the installer (the file `install` of each [release](https://github.com/mdostal/cardea/releases), not part of this source) adds a start-at-login entry for your own account, named `local.cardea`, that runs `cardea start` in the background: it starts when you log in, restarts after a crash or a new install, and keeps running after the terminal window is closed. The installer starts it before it opens the setup page (with `--terminal`, once a receptionist is set up), and Cardea's output goes to `$HOME/Library/Logs/Cardea/cardea.log`. Install with `--no-service` to add no entry. `cardea where show` prints the full path of the entry's file on a Mac (`login_entry.file`), whether it is there, and the command that stops it; the first lines of the installer, which is what writes the file, name it too.

```sh
launchctl print gui/$(id -u)/local.cardea     # whether it runs
launchctl bootout gui/$(id -u)/local.cardea   # stop it until the next login or install
```

To remove it for good, stop it as above and delete the entry's file, the one `cardea where show` names. Cardea itself never writes or deletes that file.

On a Mac nobody is signed in to at the screen, for example a Mac mini reached over SSH, macOS has no desktop session to run the agent in. The installer then marks the agent for the background session of your account; write `user/` instead of `gui/` in the commands above. It starts with the first sign-in to that account after a restart of the Mac, over SSH or at the screen.

### Windows: stopping Cardea (PANT-3724)

Windows has no `SIGTERM`: ending Cardea from outside would stop it at once, before it closes its calls and the programs it started. So on Windows, from another window:

```sh
cardea stop                # asks the Cardea of this home to close, and waits until it has
cardea stop --home <path>  # the same for another home
```

`cardea stop` leaves a request in the home naming the running Cardea's process; Cardea looks for it once a second, closes as it does on Ctrl+C, and says `Cardea stopped.` It says so plainly when no Cardea runs on the home, and when Cardea is still running 30 seconds later. Ctrl+C in Cardea's own window still works too.

When Cardea stops a program it started (the voice runtime, the tunnel, the phone bridge, the meeting display), it stops the programs that one started as well: on Windows with `taskkill /T`, asking first and forcing only when the program does not end, and elsewhere through the program's process group, as before. No console window opens for them.

On Linux and macOS `cardea stop` does nothing and says how Cardea stops there: Ctrl+C, `systemctl --user stop cardea.service`, or `launchctl bootout` as above. Neither of these has been run on a real Windows computer yet; `docs/live-checks.yaml` lists them as not run.

### Windows: who may open Cardea's files

On Linux and macOS Cardea keeps its home, databases and secrets private by their modes: `0700` for folders, `0600` for files, owned by you. Windows has no such modes, so there Cardea uses the folder's access list instead. When Cardea creates its home it runs `icacls` once, so that only you, SYSTEM and the Administrators group may open the folder, and every file Cardea later creates inside it gets the same list. When Cardea reads a database or a secret, or takes over a receptionist folder it finds already there, it reads the access list (with PowerShell's `Get-Acl`) and refuses anything that someone else may open, or that you do not own.

`cardea doctor` checks the same lists. When a file is open to others it names the file and gives the command that fixes it, for example:

```sh
icacls "%LOCALAPPDATA%\Cardea\secrets.env" /inheritance:r /grant:r *<your SID>:F *S-1-5-18:F *S-1-5-32-544:F
```

`whoami /user` shows your SID. When Windows cannot say who may open a file (for example because `icacls`, `whoami` or PowerShell will not start), Cardea refuses to read the file, and `cardea doctor` reports that as a failure, never as a pass. Windows has no way to open a file "only if it is not a link", so Cardea looks first and refuses a link in place of a secret or database file.

This has been checked only with Windows' commands stood in for on Linux; it has not been run on a real Windows computer yet. `docs/live-checks.yaml` lists it as `windows-private-files`, not run.

## Your own server

Answer `own-server` and give the SSH host you already use (`server.example.org` or `user@server.example.org`). Setup creates the receptionist here and leaves a **pending approval** to move it; nothing reaches the server until you approve it at the terminal:

```sh
cardea where move <slug> --host <host>          # asks for terminal approval, or:
cardea approve <id>                             # the approval setup left
```

The move:

1. Connects with `ssh -o BatchMode=yes`, so the host must be one you reach without a password prompt and with a known host key.
2. Checks the server for Node 24.15 or newer with npm, or Podman, and for a systemd user manager. If none fits, it stops and says what it found.
3. Copies this checkout of Cardea and builds it there (`npm ci` and the build, or `podman build`), under `$HOME/.local/share/cardea` on the server.
4. Copies the receptionist's settings and data as a backup **without secrets**, and restores it there (`cardea where receive`, run on the server). No key, token or password crosses: the restored receptionist stays blocked until you enter its secrets on the server.
5. Installs and starts the user service on the server, and waits for its health check.

It then prints the operator listener's address on the server (127.0.0.1:8752 there; it is never opened to the network), how to reach it through an SSH tunnel, and each secret to enter:

```sh
ssh -N -L 18752:127.0.0.1:8752 <host>             # then open http://127.0.0.1:18752/ui/
ssh -t <host> .local/share/cardea/bin/cardea settings wizard <slug> <capability>
ssh -t <host> .local/share/cardea/bin/cardea doctor
```

The copy on this machine is not changed or removed, and only one copy answers a number: the server holds the numbers it was given until `cardea where answer` is run there. Once the server copy is ready, remove the one here with `cardea receptionist remove <slug>`, then run `cardea where answer` on the server. A request to move over the API or MCP only creates the pending approval (D41).

To set up an empty Debian server with its web server, certificate and firewall in one command, use [install-server.md](install-server.md).

### Moving the whole install

```sh
cardea where pack --to <folder> [--keep]        # every receptionist, callers' data, numbers and settings; no keys
cardea where unpack --from <folder>             # on the other machine; what it had is set aside
cardea where answer                             # this copy answers the phone again
```

All three are confirmed at the terminal. Packing marks this copy as moved: it stops answering, also after a restart, until `where answer`. The service stops for as long as the copy takes, and starts again also when the command is killed or its terminal closes; a move cut short that way leaves this copy answering. `--keep` packs a copy without stopping anything and leaves this one answering, also during a call; the unpacked one then holds its numbers. `cardea where show` and the "Where it runs" page say which copy answers and name the keys still to paste.

How much memory a server needs for the meetings it joins, and what happens when one more would not fit: [install-server.md](install-server.md).

## What runs the model

There is one question for it, the AI model (PANT-3459). It opens with "Cardea itself runs on this computer either way; this is only about which AI it uses to think." and lists the recommended model online first, then the other models online, each with what it typically costs for 100 conversations, then "A model on your own computer" for people who already run one (Ollama, for example). A model online uses the provider's API with your key. A model on your own computer points at an OpenAI-compatible endpoint, by default `http://localhost:11434/v1`, and needs no key. An answers file or script that still gives `where.models` (`hosted` or `local`) works as before and is asked nothing more. Setup then makes one short check call and times it:

```sh
cardea where model check <slug>                 # ok, slow, failed, or hosted (not timed)
```

A live call needs the model's first words quickly. When the timed call takes longer than 1500 ms, setup, this check and `cardea start` (for each receptionist that answers calls) warn that callers would hear long pauses, and suggest a smaller model, a faster machine or a hosted model for calls. A local model runs on this machine; Cardea never signs you up for a hosted one.

## Rent a server for me (PANT-3022)

Choose **Rent a server for me**, then OVH US and a US region, and give the web name callers' phone company will use (like `calls.example.org`). Setup shows the VPS-2 quote read from OVH's catalog at that moment, for the month-to-month term with no commitment (a price that needs a year paid in advance is never shown), and leaves a pending request. Run `cardea approve <id>` at the terminal. The approval names the price before tax, the tax when OVH tells it, and the total; check those, the region and the destination receptionist before approving. Setup shows these steps with links, and the terminal shows them again when it asks for the keys:

1. Make an OVHcloud US account, or sign in: <https://us.ovhcloud.com/auth/>.
2. Add a payment method under Billing in the [control panel](https://us.ovhcloud.com/manager/).
3. Open OVH's key page from the link in setup. The rights are filled in; leave the validity at one day.
4. Type the application key, application secret and consumer key at the hidden prompts. They are used for that step only and are not saved.

Cardea first asks OVH what the keys may do (`GET /auth/currentCredential`) and checks that the account has a payment method. A wrong key, an expired or unconfirmed key, a key missing rights (each missing right is named) or an account with no payment method says which step to redo, and nothing is ordered. These checks run before the approval is used up, so after fixing the keys or the payment method run the same `cardea approve <id>` again. Inspecting and releasing check the keys the same way before changing anything (PANT-3392).

The order uses the preferred payment method. A changed monthly rate stops the purchase. OVH US adds sales tax at checkout (PANT-3688): the order goes through when the checkout total is at most the total you approved, and stops with nothing bought when it is higher. That message names OVH's price, tax and total, and gives the `cardea host rent <slug> ... --tax-usd <tax> --total-usd <total>` that asks again at that total. If checkout is interrupted, check orders at OVH before trying again. Keep the order number. A delayed deployment or failed SSH connection does not cancel a paid server. Inspect it with `cardea host inspect <service>`. When a step after the order stops, the message says how to finish by hand (fetch the release's `install-server` there as [Install on a server](install-server.md) shows and run it, then `sudo cardea public-address set <web name>` and `sudo cardea public-address check` there).

Run `cardea host release <service>` and approve at the terminal to request termination. Leave the email token blank on the first request. Repeat with the confirmation token OVH emails the administrator to confirm termination. Check the effective date with OVH.

Acceptance uses a fake catalog, checkout, order details and termination API with the own-server SSH test host. Check refusal, price drift, the tax and total, a yearly-only price, the install steps and the first check, terminal approval, and pending-only API and MCP requests. Live ordering waits for home call and meeting checks. The operator listener stays on loopback; [install-server.md](install-server.md) sets up the public address and WireGuard.

After the server exists, Cardea does what [install-server.md](install-server.md) does and shows each step (PANT-3688). For the first login it runs `ssh-copy-id`, which installs your SSH key and chooses it as OpenSSH does (the keys your agent holds, else your newest public key): compare the SSH fingerprint against the server console before accepting it, then enter the initial Debian password at the SSH prompt. Every later SSH session requires that known host key. It copies the server installer there (the `install-server` file of its own release, used only when its SHA-256 is the one `release-files.sha256` names, and fetched before the order) and runs it with sudo (Cardea as its own user started at boot, Caddy with a certificate, a firewall, signed updates), copies the receptionist without secrets into `/var/lib/cardea/moves` and takes it in with `cardea where receive`, then runs `cardea public-address set <web name>` there for you to approve. Last it runs `cardea public-address check` once and says plainly whether `https://<web name>` answers; when it does not, it names the DNS record to make and how to check again, because no call can arrive until it does. No provider token goes to the VPS.

install-server installs the release that the releases page marks as the newest. To install another signed release, set `CARDEA_SERVER_RELEASE` to its archive on this machine (`cardea-x.y.z.tar.gz`, its `.sig` beside it, and for 0.1.3 or newer its `install` file too) and Cardea copies them and installs with `--from`. The server installer takes only an archive signed with a Cardea release key, so a build signed with a key of your own is refused; Cardea checks the signature, and that the archive is not older than the Cardea you run, before anything is ordered. install-server sets up no backups; connect them on the server ([deploy.md](deploy.md#7-backup-and-restore)).

To request a new quote outside setup run `cardea host quote --region US-EAST-VA` (or `US-WEST-OR`). Use its exact price in `cardea host rent <slug> --region US-EAST-VA --monthly-usd <amount> --address <web name>`. Each pending rental approval can attempt checkout once; a key or payment problem found before the order does not use it up. If checkout fails, check the OVH order list before creating a fresh request.

Each rental gets its own order name, `cardea-<slug>-<id>`. Hetzner, IONOS and Vultr give it to the server, data center or instance; an OVH cart takes no name. When a rental fails after the order was sent, or the answer never comes, the error names the order and says where to look for it, and Cardea keeps `host-pending-<order>.json` in the Cardea home. While such a file exists, the next `cardea host rent` shows a warning with the order before you approve. Check the provider for that order, then delete the file. A rental that stops before anything was ordered (a changed price, a missing key or image) says that nothing was bought and keeps no file (PANT-3323).

### Hetzner Cloud (PANT-3031)

Choose Hetzner during setup and continue at the terminal. Run `cardea host quote --provider host.hetzner --json` with a project token at the hidden prompt. The [pricing API](https://docs.hetzner.cloud/reference/cloud) supplies plans and locations. The USD host contract accepts only USD projects. Quotes include the gross monthly server and primary IPv4 charges. Usage charges such as extra traffic can add to the bill.

Register your SSH public key in the project. Run `cardea host rent <slug> --provider host.hetzner --plan <plan> --region <region> --monthly-usd <amount> --ssh-id <key-id>`. Check the key ID, location and price before approving. Enter a read-write project token only at the terminal. Cardea rechecks pricing before creating one Debian server, named after the order (`cardea-<slug>-<id>`). If the request is interrupted, the error names the order; look for a server with that name in the project before retrying.

Keep the numeric server ID. Run `cardea host inspect <id> --provider host.hetzner`. After verifying the fingerprint in the console and preparing a non-root account with Podman, use the own-server move above. Run `cardea host release <id> --provider host.hetzner` to approve permanent deletion. Check completion in the console.

Fake API acceptance covers quote, approval, price changes, inspection and deletion. Live rental remains unverified.
### IONOS (PANT-3029)

IONOS sells its monthly VPS without an ordering API, so `host.ionos` rents an IONOS Cloud Cube instead, billed by the hour. Choose IONOS under **Rent a server for me**: setup rents nothing and points you to the terminal, because IONOS prices are only shown to an account and the token is entered there only.

Run `cardea host quote --provider host.ionos` and enter an IONOS Cloud API token at the hidden prompt. Cardea reads the locations, the Cube templates with at least 2 cores and 4 GB, and their hourly USD price from the contract's Billing API, and lists every Cube in every location with a monthly price (hourly price × 730). Nothing is hard-coded; every quote and every rental reads them again. `--json` gives the offers to copy.

Request the rental with `cardea host rent <slug> --provider host.ionos --region us/las --plan "<plan>" --monthly-usd <amount> --public-key-file <file>` and approve it at the terminal with `cardea approve <id>`, entering the token again. A changed price stops the rental before anything is created. Cardea creates a data center named after the order (`cardea-<slug>-<id>`) with a public LAN and one Cube running the latest public Debian image, with the SSH public key you named installed for root (`--public-key-file` takes the file holding it, `--public-key` the line itself; it must be an Ed25519 key, and the approval shows which one). It returns the contract number and the data center ID; keep both. Cardea does not install itself on a Cube: find the address in the IONOS console, log in as root, prepare a non-root account with Podman, then run `cardea where move <slug> --host <user>@<address>`.

`cardea host inspect <data center ID> --provider host.ionos` shows the server state. `cardea host release <data center ID> --provider host.ionos` deletes the whole data center (server, disk and LAN) after terminal approval; check in the IONOS console that it is gone, since billing stops only then.

Not proven live yet (live check `host-rent-ionos`): that the Billing API meter for a Cube names its template and is priced per hour, and that the public Debian image carries the `debian:latest` alias in each location. Acceptance runs the host conformance suite against a fake IONOS API.

### Vultr (PANT-3032)

`host.vultr` rents a Vultr cloud instance, billed by the hour up to the plan's monthly price. Choose Vultr under **Rent a server for me**: setup rents nothing and points you to the terminal, because Vultr offers a plan for each size in each region.

Run `cardea host quote --provider host.vultr`. Vultr shows plans and prices without an account, so the quote needs no key. Cardea reads the regions and the cloud compute plans with at least 2 CPUs and 4 GB (no GPU plans) and lists every plan in every region it is sold in, with Vultr's monthly price. Nothing is hard-coded; every quote and every rental reads them again. `--json` gives the offers to copy.

Request the rental with `cardea host rent <slug> --provider host.vultr --region ewr --plan <plan> --monthly-usd <amount> --public-key-file <file>` and approve it at the terminal with `cardea approve <id>`, entering a Vultr API key (Account, API) at the hidden prompt. The key is used for that operation only and never saved. A changed price stops the rental before anything is created. Cardea registers the SSH public key you named with Vultr once (as `cardea`, or reuses it when it is already there) and creates an instance labelled after the order (`cardea-<slug>-<id>`) on the newest Debian Vultr offers. Vultr has no order number, so the result names the instance ID; keep it. Cardea does not install itself on the instance: when `cardea host inspect <instance ID> --provider host.vultr` shows `running`, find its address in the Vultr console, log in as root, prepare a non-root account with Podman, then run `cardea where move <slug> --host <user>@<address>`.

`cardea host release <instance ID> --provider host.vultr` deletes the instance and its disk after terminal approval; check in the Vultr console that it is gone, since billing stops only then. The registered SSH key stays in the account for the next rental.

Not proven live yet (live check `host-rent-vultr`): the shapes of the plans, regions, operating systems, SSH keys and instances responses the adapter reads. Acceptance runs the host conformance suite against a fake Vultr API.

### DigitalOcean (PANT-3033)

`host.digitalocean` rents a DigitalOcean Droplet, billed by the hour up to the size's monthly price. Choose DigitalOcean under **Rent a server for me**: setup rents nothing and points you to the terminal, because DigitalOcean shows sizes and prices only to an account.

Run `cardea host quote --provider host.digitalocean` and enter a DigitalOcean personal access token (API, Tokens, read and write scope) at the hidden prompt. Cardea reads the available regions and the available Droplet sizes with at least 2 CPUs and 4 GB (no GPU Droplets) and lists every size in every region it is sold in, with DigitalOcean's monthly price. Nothing is hard-coded; every quote and every rental reads them again. `--json` gives the offers to copy.

Request the rental with `cardea host rent <slug> --provider host.digitalocean --region nyc3 --plan <size> --monthly-usd <amount> --public-key-file <file>` and approve it at the terminal with `cardea approve <id>`, entering the token again. The token is used for that operation only and never saved. A changed price stops the rental before anything is created. Cardea registers the SSH public key you named with DigitalOcean once (as `cardea`, or reuses it when it is already there) and creates a Droplet named `cardea-<region>`, tagged `cardea`, on the newest Debian DigitalOcean offers in that region. DigitalOcean has no order number, so the result names the Droplet ID; keep it. Cardea does not install itself on the Droplet: when `cardea host inspect <Droplet ID> --provider host.digitalocean` shows `active`, find its address in the DigitalOcean console, log in as root, prepare a non-root account with Podman, then run `cardea where move <slug> --host <user>@<address>`.

`cardea host release <Droplet ID> --provider host.digitalocean` deletes the Droplet and its disk after terminal approval; check in the DigitalOcean console that it is gone, since billing stops only then. The registered SSH key stays in the account for the next rental.

Not proven live yet (live check `host-rent-digitalocean`): the shapes of the sizes, regions, images, SSH keys and Droplets responses the adapter reads. Acceptance runs the host conformance suite against a fake DigitalOcean API.
