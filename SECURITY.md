# Security policy

## Report a vulnerability

If you find a security fault in Cardea, please report it privately and do not open a public issue, pull request or discussion about it.

1. On the repository's GitHub page, open the **Security** tab and choose **Report a vulnerability**. Only the maintainers can read what you send there.
2. Say what is affected, how to reproduce it, and what someone could do with it. Leave out any real secrets, keys, phone numbers or personal data; invented examples are enough.

If the **Report a vulnerability** button is missing, open a public issue that says only that you have a security report and how to reach you, with no details of the fault. A maintainer will set up a private channel.

You should hear back within a week. Once a fix is released, the release notes credit you unless you ask not to be named.

## Supported versions

Fixes go into the newest release. Update by running the installer again (see [`README.md`](README.md#install-in-five-minutes)) or with `cardea update apply`; older releases do not get fixes.

## What counts

Anything that lets someone outside reach what they should not: the operator API or MCP on the public listener, a caller changing the receptionist's rules, one receptionist reading another's memory or knowledge, a saved key being read back, or an approval being skipped. [`README.md`](README.md#security-notes) lists the protections Cardea is meant to give.

## What Cardea does to a machine, and why

Cardea answers a phone line, so it does things a static scanner reports and a reviewer should ask about. They are real and meant. Each is listed here with the control that makes it safe; [`docs/security/what-cardea-changes.md`](docs/security/what-cardea-changes.md) has every file, command and download, and how to undo each.

| Behaviour | Where in the source | Control |
| --- | --- | --- |
| Installs a service of the signed-in user that starts with the computer | `apps/receptionist/src/service-manager/`; on macOS the start-at-login entry the installer adds (the release file `install`, not part of this repository) | User level, no root. Written only when the operator asks (`cardea where service install`) or runs the installer; `--no-service` skips the macOS agent. Removed by `cardea where service remove`. A unit file holds paths and listener settings, never a key or token |
| Can check for updates once an hour and install them | `apps/receptionist/src/update/`, `service-manager/units.ts` | Off by default. Installing by itself (`auto`) waits for a person's approval; `notify` only checks. A release is installed only when its Ed25519 signature matches a public key in `release-keys/` |
| The installer downloads Node and builds the program | The release file `install`. It is not in this repository or its download: each release publishes it, and `release-files.sha256` here names it by SHA-256 | Runs as the user and refuses `sudo`. Node is one pinned version, checked against a SHA-256 in the script. Only a signed release is installed. It edits the shell's startup file only with `--add-to-path`. Its first lines list what it writes and how to undo it |
| The server installer runs as root and adds users, services and a firewall table | The release file `install-server`, published and named the same way. When Cardea installs a server it has just rented (`cardea host rent`, OVH US), it fetches this file and uses it only when its SHA-256 is the named one (`apps/receptionist/src/where/release-files.ts`) | Run by the operator on their own server, or by `cardea host rent` after the operator approved the rental at the terminal. Pinned checksums for Node and Caddy, the signature check for Cardea, a firewall table of its own, and an `uninstall` that removes what it added |
| Reaches a server over SSH and runs the installer there | `apps/receptionist/src/where/host.ts`, `install-on-server.ts`, `move.ts` | The operator's own SSH set-up, in batch mode, with the host name checked against a fixed pattern and passed as an argument. No key or token is copied: the packed install leaves the secrets file out, and the server makes its own token |
| Sends the operator's SSH public key to a hosting provider | `apps/receptionist/src/where/operator-key.ts`, used by `adapters/host/*.ts` | Cardea looks for no key itself: the operator pastes the public key line or names the file, and only when they rent a server. The text must be one Ed25519 public key line or nothing is sent. No private key is ever asked for or read |
| Downloads and runs Tailscale's client, livekit-server and Google Chrome | `apps/receptionist/src/tunnel/binary.ts` with the pin files beside each use; `adapters/channel/meet-browser/install.ts` | One pinned version each, only when the operator chooses the feature. The download is checked against a pinned SHA-256 before anything is unpacked or run; a mismatch installs nothing |
| Makes the public listener reachable from the internet | `apps/receptionist/src/tunnel/` (Tailscale Funnel, when the operator chooses the free fixed address) | Only the public listener, which serves the phone company's routes and nothing else. The operator page, API and MCP are never on it. From 0.1.3 Cardea opens no link whose address changes |
| Keeps provider keys in a plain file | `apps/receptionist/src/adapters/secrets-local.ts` | Readable by the owner only (mode 0600), enforced on every read; `cardea doctor` fails on a looser mode. Backup, storage copy and a move never copy it |
| Starts Google Chrome on a separate display and steers it | `apps/receptionist/src/adapters/channel/meet-browser/` | For joining a meeting, on a profile of the receptionist's own that a person signs in. The debugging connection is on the loopback address, chosen by Chrome, and closes with the meeting. Cardea stores and types no Google password and passes no switch that hides that Chrome is being steered |

What Cardea does not do: it sends nothing to its makers, it does not read private keys, browser profiles of yours or a keychain, and it does not switch off certificate or host-key checks. On your own computer it never runs as root and never asks for `sudo`; root is used only on a server you set up, by the server installer and the commands it installs there.

### How this is kept true

- From 0.1.3 the two installers are not in this repository or its download; they are files of each release, kept in a separate tooling repository. That moved where two rows of the table live. It did not remove a behaviour: the service manager and the signed updater are in this repository, as the first two rows say.
- `npm run security:lint` holds each behaviour above in the files named for it. A hit in any other file fails the check, and the commit hook, until the file is reviewed and listed in `scripts/security-allow.json` with a reason, a review date and an expiry date at most a year away.
- Only the files listed under `overrides` in `biome.json` may start another program; `npm run lint` refuses the import anywhere else.
- `npm run audit:security` runs that lint with the personal-data scan, the dependency audit, the lockfile check and, where they are installed, `shellcheck`, `hadolint`, `gitleaks` and `semgrep`.
- `npm run security:archive` applies six text rules to exactly the files a download holds, with no allow list, and fails on any match; a tag whose source has one is not signed. It reads the source files, not the compiled program a signed release archive adds. A clean result says that text is not in the download. It does not say the behaviours above are gone: this table is where they are declared.
- No dependency runs code at install time (`.npmrc`, `--ignore-scripts`), the container image is built from an allow list, and a release archive holds the program and its documents without the tests, the planning records, the research runs, the installers or the tooling that checks and releases Cardea (`.gitattributes`).
