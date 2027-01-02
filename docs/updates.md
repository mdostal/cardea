# Updates

Cardea updates itself from signed releases. Every command below is also an operation on the operator API and the MCP server (see [control-surfaces.md](control-surfaces.md)).

```sh
cardea update check                  # the running version, the newest release, and whether it is newer
cardea update apply                  # install the newest release now (asks to confirm)
cardea update mode notify            # off (the default), notify or auto
cardea update window 90              # minutes before a scheduled meeting when auto never restarts (default 60)
cardea update source github:<owner>/<repo>   # or folder:<absolute path>
cardea update send <server>          # copy the newest signed release of a folder here to a server's folder: source
cardea update quiet                  # whether a restart now would interrupt a call or a meeting
cardea update pending                # whether a newer install waits for the running Cardea to restart, and why
```

Add `--host <ssh host>` to `check` and `apply` to update a server set up by `cardea where move`, from your own machine.

## What `cardea update apply` does

1. Fetches the newest release from the update source and refuses it unless it is signed by a trusted key (below).
2. Unpacks it beside the running version (`app.new` next to `app`) and makes it ready as the installer does: `npm ci` fetches the packages it runs with, and since 0.1.1 the release brings its compiled program, so nothing is compiled on your device. A release without one is built whole, operator UI included. Both run with a lower priority than a call. For the Podman service it runs `podman build`. Nothing stops while it builds; a failed build changes nothing.
3. Checks again that no call is live and no meeting is held (on the server, with `--host`); if one is, it stops there and says so. A receptionist whose database cannot be opened might hold a meeting: the timer waits, while a person running `cardea update apply` goes on after a warning, so the release that fixes that database can still be installed. Then it stops the service and copies every database of the home aside (`update-backup/` in the install folder).
4. Puts the new version in place, keeping the old one as `app.old`, and runs its migrations on every database.
5. Starts the service and waits up to three minutes for its health check: a small device needs a while to bring its databases up to date and load the program.

If any step from the swap on fails, Cardea puts back the old code **and the old databases**, starts the old version and checks it answers. A newer build may upgrade a home so far that the older one can no longer open it, so code alone is never rolled back. The databases a rollback replaces are set aside in `update-aside/` in the install folder, never deleted: the new version may have taken calls before it failed.

What an update needs to finish or undo is kept in the install folder, not in the process:

- `update.lock`: one update at a time. A manual `apply` while the timer updates (or the other way round) says another update is running and changes nothing. The lock records the machine, the process and the boot. A lock left by a process that no longer runs, or by one from before the machine restarted, is taken over, and any lock older than three hours is stale; of two processes taking over the same lock, one wins.
- `update-journal`: written before the stop. If the update is killed part way (the machine restarts, the SSH connection drops), the next run (`cardea update apply` or the timer) finds it and ends the update before anything else, so the service never stays down behind a "newest release" answer. The journal records when the new version was started: from then on it may have taken calls, so when it answers its health check the update is finished forward and kept. Otherwise the old version is put back. The journal also records when the old databases were put back, and they are never put back twice: a rerun after a slow health check starts or keeps the old version on the databases it has. Ending an interrupted update stops the service, so it waits for a live call or meeting like an update does.
- The database copy is extracted beside the home and checked before any live database is replaced, and it is never deleted or overwritten while it has not been put back. If putting the old version back fails too, the copy stays and `cardea update apply` tries again.
- A kill between the two folder moves of the swap leaves `app.old` and no `app`. The `cardea` launcher and the update timer move `app.old` back first, so the next run can end the update.

The database copy and the databases set aside hold callers' data. They are deleted 7 days after the update ended (at the next update or hourly timer run), and at once when a caller is erased with `cardea contacts forget`, except a copy an update that did not end still needs; `forget` says so.

## What the install line installs

The installer (the `install` file of a release, which the README's two lines download and run) installs the newest published release, not a branch. It finds the newest release on the repository's releases page, downloads `cardea-<version>.tar.gz` and its `.sig`, and installs it only when one of Cardea's release keys signed that exact version and archive (the same check as the server installer and `cardea update`, described under [Verified releases](#verified-releases)). The check uses the Node that the installer has already brought, not `openssl`, so it works with the LibreSSL that ships with macOS. When it is done the window says `installed: <folder> (signed release <version>)`.

- If the archive or the signature does not match, nothing is installed and the message says so. A Cardea that is already installed stays as it was and keeps running.
- If no release is published yet, the installer says so in one sentence and changes nothing. If the releases page cannot be reached, it says that and changes nothing.
- `--release <x.y.z>` installs that release instead of the newest one, with the same check. The Mac app uses it to install its own version.
- `--ref <branch or tag>` installs the source of a branch or tag. This is not a checked release: the window says so, and no signature is checked. `--release` and `--ref` cannot be used together.
- `--release-key <file.pem>` adds one more public key to trust, for example for a test release signed with your own key.
- `CARDEA_INSTALL_RELEASES` points the installer at another releases page with the same layout (`<base>/latest`, `<base>/download/v<version>/…`).
- `--add-to-path` adds one line, ending in `# cardea`, to your shell's startup file so that new terminal windows find `cardea`. Without it the installer edits none of your files: it prints the full path of the command and that line.
- Node comes from nodejs.org as one pinned version, unless a Node 24.15 or newer is already there. The installer holds the SHA-256 of that archive for each system and installs nothing when the download differs. `CARDEA_INSTALL_NODE_DIST` names a mirror; the checksum still has to match.

The top of the installer lists every file it writes and how to undo it. The installers are not part of the source or of the release archive: each release publishes `install` and `install-server` as files of their own, and the archive names them by SHA-256 in `release-files.sha256`. Because the archive is signed, that list is signed with it.

Installing again keeps your assistants, keys and data: they live in the Cardea home, and the installer replaces only the program.

## Installing again over a running Cardea

Running the install lines again replaces the program under a Cardea that is already running. The running Cardea notices the new program within a few seconds and restarts on it once no call is live and no meeting is being joined or held. Until then it keeps the old version: the installer says what it waits for, the operator page shows "Cardea version X is installed … right now 1 call is live", and `cardea update pending` answers the same. A Cardea started from a git checkout you develop in is never restarted by itself.

How it restarts depends on what runs it: systemd restarts the home's own service (`cardea.service`, or the `cardea-<folder>-<hash>.service` of another home on the machine, see [where-it-runs.md](where-it-runs.md#two-homes-on-one-machine)); the macOS launchd agent (see [where-it-runs.md](where-it-runs.md#macos-keeps-running-after-the-window-closes)) starts the new program; a `cardea start` in a terminal window on macOS hands over to that agent, so it keeps running once the window closes; anywhere else the same command starts again in its window. A Cardea started by an older version, which does not watch for a new program, is restarted by the installer itself when `cardea update quiet` says nothing is live, and left alone otherwise.

## Automatic updates

`update.mode` is `off` by default. `notify` installs an hourly user timer (`cardea-update.timer`; another home on the machine gets its own, `cardea-<folder>-<hash>-update.timer`, which updates and restarts that home only) that only records the newest release, shown by `cardea update check`. `auto` installs each new verified release by itself, but never restarts:

- while a call is live, or a meeting is being joined or held;
- within the meeting window (`update.meeting_window_minutes`, default 60) before a scheduled meeting.

When it is not quiet, it tries again at the next hourly run. A release it cannot make ready (a download that broke off, a step that took longer than 30 minutes) is tried at three hourly checks; a release that is refused or rolled back is tried once. After that it is recorded as `update.failed` and not tried again by the timer, so a broken release never restarts Cardea every hour; `cardea update apply` tries it, and a successful install clears the mark. If an update's rollback failed, the timer leaves the install alone until a person runs `cardea update apply`. `update.auto`, what the timer runs, is approval-required over the API and MCP: the service serving them is the one an update stops. Turning on `auto` takes effect only when a person approves it at the terminal: over the API or MCP it creates a pending approval (`cardea approve <id>`), and `--yes` does not stand in for the person. Shortening the meeting window needs the same.

Updates run from an install laid out by the installer or `cardea where move` (`<install folder>/app`). They are refused from a git checkout you develop in, and from inside the Cardea container: the code cannot replace itself there. For a Podman service on a server, run `cardea update apply --host <host>` from your own machine.

## The update source

`update.source` is one setting. The default is this repository's GitHub releases (`github:mdostal/cardea`, one release per tag `vX.Y.Z`). `folder:<absolute path>` reads a folder holding the same files: a local mirror or a USB stick.

While the repository is private, give a read-only token (a fine-grained token with read access to the repository's contents) when you set the source. It is typed at the terminal, stored with the install's secrets and never printed:

```sh
cardea update source github:mdostal/cardea   # asks for the token; press Enter for a public repository
```

## Verified releases

A release is two files, `cardea-<version>.tar.gz` (the source of the tag and the program compiled from it, with no folder prefix) and `cardea-<version>.tar.gz.sig`, a base64 Ed25519 signature over the version and the SHA-256 of the archive (the exact text is in `scripts/release-sign.mjs`), so a signed archive cannot pass as another version. Cardea installs a release only when one of the public keys in `release-keys/*.pem` of the running code signed it; with no key there, every release is refused.

To publish a release, tag it, then sign it and upload both files as assets of the GitHub release of that tag:

```sh
node scripts/release-sign.mjs v1.2.0 --key <private-key.pem> --out dist-release
```

It compiles the tag in a folder of its own first, which takes some minutes, and writes `prebuilt.json` into the archive with a checksum of the sources. An install compiles again only when its sources no longer match that checksum. `--sources-only` leaves the compiled program out. Packing the compiled program needs GNU tar, as `tar` or `gtar` (on a Mac: `brew install gnu-tar`); without it the command stops and signs nothing (`--sources-only` needs none), and the two tests in `test/scripts/prebuilt.test.ts` that pack one are skipped.

`../cardea-ops/scripts/release-files <version> --from dist-release --out <empty folder>` then puts everything the release page carries into one folder: the archive, its signature, `install` and `install-server` from the tooling repository (`--installers <folder>`), which must be the two the archive names in `release-files.sha256`, `Install-Cardea-<version>.zip` (the Mac app around that `install`, made by `../cardea-ops/scripts/mac-app`; see [install-mac.md](install-mac.md)), and `SHA256SUMS` with their checksums. It checks the signature against `release-keys/*.pem` first and writes nothing if it does not match. Run it on a Mac with a Developer ID certificate to get a signed Mac app; elsewhere the app is built unsigned and the command says so. When the folder also holds the Windows bundle and its signature (below), they are checked and added too, and `SHA256SUMS` names them. It uploads nothing; attach the files it lists (six, or eight with the Windows bundle) to the GitHub release yourself.

### The Windows bundle

`cardea-<version>-win-x64.zip` is what the Windows installer unpacks into the person's own folder: no administrator, no Ubuntu, no Node of their own. It holds one folder, `Cardea`, with:

- `node`: Node for Windows x64, the version pinned in `../cardea-ops/packaging/windows/node.json`. Any other file is refused, by its SHA-256.
- `app`: the release, built, with its production dependencies installed for Windows x64. `onnxruntime` keeps only `win32/x64`. Links, `.bin` folders and source maps are left out, so Windows can unpack it without special rights.
- `cardea.cmd`: the `cardea` command. It runs that Node and no other.
- `bundle.json`: the version, the system and the SHA-256 of the release archive it was built from.

Build it on Linux or macOS, after signing the release, with the same key:

```sh
node ../cardea-ops/scripts/windows-bundle.mjs 1.2.0 --from dist-release --key <private-key.pem>
```

It checks the release's signature, downloads the pinned Node from nodejs.org (or takes `--node <zip>`), builds and installs the release, then zips it. It then checks the zip and refuses it if:

- a native file is not Windows x64, or a file is a Linux or macOS binary;
- it holds a link;
- a name Windows refuses or reserves (`aux`, `con`, a colon), or two names that differ only in case;
- a path would pass 215 characters with the `Cardea` folder in it. That limit is MAX_PATH under `%LOCALAPPDATA%` for a user name of 20 characters, the longest Windows allows;
- a required file is missing;
- it is larger than 400 MB.

It signs the zip over its own message, "cardea windows bundle" with the version and the SHA-256 of the zip (the exact text is in `../cardea-ops/scripts/windows-bundle.mjs`), so the bundle and the release archive can't pass for each other. It writes the zip and its `.sig` next to the release and never replaces them. `node ../cardea-ops/scripts/windows-bundle.mjs --check <zip>` runs the same check on a bundle you already have.

It refuses to run on Windows itself. Nothing on Linux starts `node.exe`, loads the native modules or runs `cardea.cmd`, and the command says so after each build. Until it is run on a real Windows computer, the bundle is not proven to work there: `windows-bundle-runs` in [live-checks.yaml](live-checks.yaml) is `not_run`. The first build, of 0.1.0-dev.0 on Linux, was 272 MB zipped (625 MB unpacked), 45,579 files, and its longest name was 182 characters.

Attach the set-up videos made from that tag as well (`npm run videos -w @cardea/operator-ui`, see [demo.md](demo.md#set-up-videos)), so they show the release they come with.

## A private install without published releases

A server can be kept up to date while the repository is private and no release is published anywhere. The server reads a folder, and `cardea update send` fills it from your own machine over the SSH that `cardea where move` set up:

```sh
# once, on the server (ssh <host>):
cardea update source folder:<server home>/cardea-releases
cardea update mode auto                  # or notify, and install with cardea update apply --host <host>

# each release, on your machine:
node scripts/release-sign.mjs v1.2.0 --key <private-key.pem> --out dist-release --send <host>
# or, for files already signed:
cardea update send <server> --from <absolute path of dist-release>
```

`update send` (also `update.send` on the API and MCP; it asks to confirm, `--yes` in a script) takes the newest release of the folder here and:

1. Refuses it unless one of the trusted keys here signed it; nothing is sent.
2. Asks the server's Cardea for its version and its update source, and refuses a server that takes its releases from GitHub, runs a newer version, or already holds a newer release in its folder. A newer release there is never replaced, nor a different file of the same name.
3. Copies both files into a hidden folder inside the server's release folder, then checks there that the archive's SHA-256 is the one sent and, with the server's own Node and its own `release-keys/`, that the signature is good. A damaged or refused copy is deleted and the folder is left as it was.
4. Moves the signature in, then the archive, so the server's hourly check never sees an archive without its signature.

Nothing is pushed into the running service: the server's own timer installs the release at its next hourly check, the normal way (it waits for calls and meetings, and rolls back on failure), or `cardea update apply --host <host>` does it now. A server that cannot be reached is named in plain words, with the SSH command to try; the release here is not touched. Sending the same release again says it is already there. `update send` exits 1 when the server refuses the release, so `release-sign.mjs --send` exits 1 as well and says which servers did not take it.

`node scripts/release-sign.mjs --new-key <private.pem> release-keys/<name>.pem` makes a key pair. Keep the private key outside the repository.
