# Cardea on Windows without Ubuntu or a terminal

Study for PANT-3716. Facts were checked on 2026-12-28 against `dev` at `be0d2e543`; prices, versions and download sizes change.

In the newcomer check of 28 December, all nine simulated people with Windows stopped before setup (`docs/research/persona-sim/newcomer-check/journey.json:15-18`). The installer tells them to install WSL and Ubuntu and run a command in its window (`scripts/install:77`, and the header at `scripts/install:16`). The notes say what they expected instead: "a normal download button for Windows" (`docs/research/persona-sim/newcomer-check/notes.json`, notes n003, n030, n032, n042, n048 and n052). This study asks what Cardea needs so that it runs on Windows itself, from an installer a person double-clicks. It builds no installer.

## Summary

- Cardea's TypeScript is mostly portable. What stops it on Windows is a set of Unix assumptions: private files are proved private with Unix modes and owner ids, child processes are stopped through process groups and signals, the background service is systemd or launchd, three places run `/bin/sh`, and the pinned helper binaries have no Windows entries. The meeting browser is Linux x64 only by design.
- One of these is a security finding, not only a missing port. On Windows, `process.getuid` does not exist, so adoption of an existing home skips the owner check (`apps/receptionist/src/core/init.ts:207-213`). A simulated Windows run of the unit tests shows it: a directory owned by another user is adopted. The mode checks next to it would refuse every adoption on real Windows instead, so today the two errors cancel out by accident.
- Every native module Cardea loads has a Windows x64 build. There is no Windows ARM64 build of the LiveKit bindings.
- Recommendation: a per-user installer (no administrator) around a bundled Node, started at sign-in by a per-user scheduled task, with the operator UI opened in the browser's app window as planned in PANT-3570. Ship it unsigned first, with a page that shows the SmartScreen warning, and sign it with Azure Artifact Signing when the operator approves the monthly fee. A packaged WSL is not recommended: it still needs an administrator, a restart and virtualization switched on.
- Ten tickets follow, in order. Six of them can only be proved on a real Windows computer.

## 1. What breaks natively today

The sweep covered `apps/receptionist/src` and `packages/conversation/src`. Counts are of matching lines: modes and `chmod` (97 lines in 42 files), symlink, `lstat` and `realpath` (205 in 41), signals (46 in 17), systemd and launchd (79 in 15), Unix home paths such as `/tmp`, `HOME` and `XDG_*` (116 in 36), and 13 `process.platform` checks.

### 1.1 File modes and private files

Cardea proves that a file is private by its Unix mode and owner. On Windows, Node reports a file's mode as `0o666`, or `0o444` when it is read-only. `fs.chmod` changes only the read-only flag, and `process.getuid` is undefined. Access is controlled by ACLs, and Node does not read them.

| Where | What it does | On Windows |
|---|---|---|
| `apps/receptionist/src/core/init.ts:194-217` | Adopting an existing home: every directory must be `0700`, every file `0600` (`:216`), and the owner must be the current user (`:207-213`). | The owner check is skipped because `uid` is undefined (`:212`). The exact-mode check fails for every file (`0o666`), so a real Windows home is refused for its mode. See 1.10 for the test run. |
| `apps/receptionist/src/core/doctor.ts:261`, `:411-415` | `cardea doctor` fails a file that others can read, and its fix is `chmod 600`. | It always fails. The fix it gives does nothing on Windows. |
| `apps/receptionist/src/home/token.ts:166-168` | The header token file counts as Cardea's own only when it is `0600` and owned by the current user. | Always false (`:167`). The owner check is skipped (`:168`). |
| `apps/receptionist/src/adapters/secrets-local.ts:47-61`, `:69-87` | The local secrets file must have a private mode, and a symlink there is refused through `O_NOFOLLOW`. | Reading secrets always fails on mode. `constants.O_NOFOLLOW` is undefined on Windows, and `undefined \| flags` is just `flags`, so the symlink refusal disappears without an error. |
| `apps/receptionist/src/store/sqlite.ts:126-144` | The database file is created with `O_CREAT\|O_EXCL\|O_NOFOLLOW` and mode `0600`. | It is created, but with the inherited ACL, and `O_NOFOLLOW` is dropped as above. |
| `0o600` writes elsewhere | `room-sound/clips.ts:23`, `store/migrate-contact-ids.ts:117`, `operations/ops/intake.ts:262`, `operations/ops/host.ts:276,285`, `data-handling/export.ts:70`, `character/library.ts:43`, `character/voice-sample.ts:23`, `cli/services.ts:176`, `lifecycle/memory-snapshot.ts:22,43`, `lifecycle/remove.ts:203-204`, `lifecycle/install-pack.ts:102,176` (all under `apps/receptionist/src`). | They succeed, but the file is only as private as the folder's ACL. |

A per-user folder under `%LOCALAPPDATA%` is readable only by that user, SYSTEM and Administrators by default. That is the Windows equivalent of `0700`. It holds only if Cardea creates the folder there and checks its ACL, not its mode.

### 1.2 Symlinks

Cardea never creates a symlink. It refuses them in about 130 `lstat` checks, for example `apps/receptionist/src/store/slug.ts:116`, `:126`, `:165`, `:234` and `:290`, and `apps/receptionist/src/core/init.ts:210`. On Windows, Node reports both symlinks and directory junctions as symbolic links, so these checks still refuse them. Creating a symlink on Windows needs Developer Mode or an administrator, but Cardea does not need to. The one gap is `O_NOFOLLOW`, described in 1.1: where Cardea relies on the open call to refuse a link instead of an `lstat` first, the refusal is lost.

### 1.3 Unix signals and process groups

Windows has no process groups that Node can signal, and `process.kill(-pid)` does not stop a tree there. Node starts a child with `detached: true` in its own console, and `process.kill(pid, 'SIGTERM')` ends only that one process, immediately, with no handler run.

- Child trees stopped through the group: the LiveKit voice runtime (`apps/receptionist/src/adapters/voice-runtime/livekit/supervisor.ts:107`, `:131-132`), the meeting display (`apps/receptionist/src/adapters/channel/meet-browser/display.ts:277-281`, `:308`), the SIP bridge (`apps/receptionist/src/adapters/channel/phone-sip/bridge.ts:45`, `:61`) and the tunnel (`apps/receptionist/src/tunnel/cloudflared.ts:86`, `:134-135`). On Windows their grandchildren would be left running. Use `taskkill /T` or a job object instead.
- Handlers: `SIGINT` and `SIGTERM` (`apps/receptionist/src/cli/main.ts:77-78`, `:99-100`), and the interactive commands (`apps/receptionist/src/operations/interactive/dev-phone.ts:38-39`, `try-it.ts:228-229`, `apps/receptionist/src/cli/commands/talk.ts:68-69`). Ctrl+C reaches Node as `SIGINT` on Windows, so these work in a console. A scheduled task has no console, so a clean stop needs another signal, such as a local stop request.
- `SIGHUP` is forwarded on restart (`apps/receptionist/src/cli/restart.ts:83-86`). Windows has no `SIGHUP` that can be sent.

### 1.4 Services

- `scripts/install` writes a launchd agent on macOS (`:303-365`) or a systemd user service on Linux (`:396-403`), and fails on Windows (`:77`).
- `apps/receptionist/src/where/service.ts:17` knows only `systemd` and `podman`. Unit paths are at `:40-45`, the unit itself at `:130`, the "no systemd user manager" message at `:217`, and `systemctl --user` at `:460-479`.
- `apps/receptionist/src/cli/restart.ts:40-72`: restart after an update uses systemd on Linux and `launchctl` on macOS (`:56` uses `process.getuid`). Anywhere else, Cardea runs again in the same window, which a background task does not have.
- `apps/receptionist/src/home/resolve.ts:12`, `:36-39`: the home is `XDG_DATA_HOME` or `$HOME/.local/share/cardea`. On Windows that would be `.local\share\cardea` inside the user's profile folder, which works but is not where Windows apps keep data (`%LOCALAPPDATA%`).

A per-user Task Scheduler task with a sign-in trigger can be created by a standard user for their own account (Microsoft's `schtasks /create` reference, [learn.microsoft.com](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/schtasks-create), read 2026-12-28; a standard user can only create a task for their own account, [tenforums.com](https://www.tenforums.com/tutorials/173596-how-create-task-run-app-script-logon-windows-10-a.html)). Not verified here; needs a real Windows computer. A shortcut in the user's Startup folder is the fallback, and it needs no rights at all.

### 1.5 Shell scripts

- `scripts/install` is a 560-line bash script, as is everything else under `scripts/` that people run. On Windows it would need Git Bash or WSL, and Git Bash fails at `:77` by design.
- `/bin/sh` inside the app: the gamescope child (`apps/receptionist/src/adapters/channel/meet-browser/display.ts:329`), the `cardea` wrapper written when the data moves (`apps/receptionist/src/where/move.ts:236`), and the automatic update command (`apps/receptionist/src/update/services.ts:214`). The first is Linux only anyway. The other two need a `.cmd` file or a direct `node` call on Windows.

### 1.6 SQLite

Cardea uses Node's built-in `node:sqlite` (`DatabaseSync`), imported only in `apps/receptionist/src/store/sqlite.ts:5`. There is no `better-sqlite3` dependency to compile. `node:sqlite` is part of the Windows Node build, so the database itself needs nothing. Two differences matter: a file that is open cannot be renamed or deleted on Windows (`EBUSY`/`EPERM`), which affects moving the data (`where/move.ts`) and removal (`lifecycle/remove.ts`), and the `O_NOFOLLOW` gap in 1.1.

### 1.7 onnxruntime and other native modules

- `onnxruntime-node` 1.24.3 (pulled in by `@livekit/agents-plugin-silero`) ships every platform's binary in one package: `bin/napi-v6/win32` is 124 MB, against 53 MB for Linux and 35 MB for macOS (measured with `du -sh node_modules/onnxruntime-node/bin/napi-v6/*`). A Windows bundle should keep only `win32/x64`.
- `@livekit/rtc-ffi-bindings` 0.18.0 has a `win32-x64-msvc` optional package and no `win32-arm64` one. Windows on ARM would need the x64 Node under emulation or no LiveKit runtime.
- sharp, esbuild, rollup, lightningcss and biome publish Windows packages. Only sharp is needed at run time.
- `npm ci --ignore-scripts` (`scripts/install:489`) selects optional native packages for the machine it runs on. A Windows bundle built on Linux has to ask for them: `npm ci --os=win32 --cpu=x64`.

### 1.8 The meeting browser

The meeting browser is Linux x64 only, on purpose:

- `apps/receptionist/src/adapters/channel/meet-browser/install.ts:8` downloads the Chrome `.deb`, and `:29` throws "Chrome Stable setup requires Linux x64." on anything else. It unpacks with `dpkg-deb`.
- `apps/receptionist/src/adapters/channel/meet-browser/chrome.ts:7` runs `google-chrome-stable`.
- `apps/receptionist/src/adapters/channel/meet-browser/display.ts:1-20`: the displays are gamescope, Xvfb, an existing X display or the desktop.
- `apps/receptionist/src/meetings/capture/sources.ts:77-90`: audio capture is PipeWire or PulseAudio, and on any other system there is no capture source.

On Windows, meetings would use the installed Chrome or Edge, on the desktop, and a Windows audio capture. That is its own piece of work and not needed for phone calls.

### 1.9 Pinned helper binaries and paths

- The tunnel: `apps/receptionist/src/tunnel/pins.ts:42-61` pins cloudflared for darwin-arm64, darwin-x64, linux-x64 and linux-arm64 only. Cloudflare publishes `cloudflared-windows-amd64.exe` with every release (GitHub API, release `2026.12.2`, read 2026-12-28).
- The LiveKit server: `apps/receptionist/src/adapters/voice-runtime/livekit/pins.ts:11-26` pins 1.14.0 for Linux only. The release also has `livekit_1.14.0_windows_amd64.zip` (21.3 MB) and `windows_arm64.zip` (GitHub API, read 2026-12-28).
- Tailscale: `apps/receptionist/src/operator-address/pins.ts:12-18` is Linux only. On Windows, Tailscale is an installer that needs an administrator, so Cardea would use an existing install rather than its own pinned one.
- The downloader: `apps/receptionist/src/tunnel/binary.ts:110` sets the executable mode, and `:145-163` reads only gzipped tar. Windows assets are `.exe` or `.zip`.
- The browser opens on its own only where there is a desktop: `apps/receptionist/src/operations/interactive/setup-browser.ts:100-102` checks for macOS or `DISPLAY`/`WAYLAND_DISPLAY`, so on Windows the setup page would not open. `apps/receptionist/src/operations/interactive/flayr-link.ts:23` already handles Windows with `explorer`, which is the model to follow.
- "This computer" (`apps/receptionist/src/control/ui/this-computer.ts:42-48`) reads `/proc/net/tcp` to tell whether a local caller is the same user. On Windows the answer is `unknown`.
- Other `process.platform` checks that would take the "other" branch: `apps/receptionist/src/phone/start-hook.ts:59`, `apps/receptionist/src/operator-address/service.ts:113`, `apps/receptionist/src/operations/interactive/talk-voice.ts:84` and `apps/receptionist/src/adapters/voice-runtime/livekit/descriptor.ts:353`.
- Paths are built with `node:path` throughout, which uses `\` and drive letters on Windows. The only hard-coded separators found are inside the Linux-only parts above.

### 1.10 The unit tests with `process.platform` as win32

Method: a scratch vitest config (outside the repo) ran the repo's own `test/setup.ts` plus a setup file that makes `process.platform` read `win32` for Cardea's code, and removes `process.getuid`, `geteuid`, `getgid` and `getegid`. Calls from `node_modules` still see `linux`, because the native loaders of dependencies would otherwise fail to find a binary and stop 80 test files before they ran.

```ts
const real = process.platform;
Object.defineProperty(process, 'platform', { configurable: true, get() {
  const caller = (new Error().stack ?? '').split('\n')[2] ?? '';
  return caller.includes('node_modules') ? real : 'win32';
} });
for (const k of ['getuid', 'geteuid', 'getgid', 'getegid'] as const)
  Object.defineProperty(process, k, { value: undefined, configurable: true });
```

The run covered the test folders nearest to the platform code: `test/cli`, `core`, `home`, `store`, `tunnel`, `update`, `lifecycle`, `control/ui`, the LiveKit adapter, the meeting browser and `settings/where*` in `apps/receptionist`. That was 345 files and 843 tests, with `--maxWorkers=4` on Node 24.24.0. Result: 834 passed, 6 skipped, 2 todo, **1 failed**.

The failure is `test/core/init-failure.test.ts:502`, "a directory owned by another user is refused (injected stat)". Under win32, adoption returned `{ ok: true }`. The same file on Linux passes all 9 tests. The cause is `apps/receptionist/src/core/init.ts:207-213`: without `getuid`, the owner check is skipped. The same pattern is in `apps/receptionist/src/home/token.ts:168` and `apps/receptionist/src/control/ui/this-computer.ts:48`. On a shared Windows computer, Cardea would take over a home another user left behind if its modes looked right.

What this run cannot show:

- `node:path`, `fs` and `os` stay POSIX, so separators, drive letters, reserved names (`CON`, `NUL`) and path length limits are untested.
- Real Windows file modes (`0o666`) and ACLs. The tests inject `0o600` and `0o700`, so the mode failures of 1.1 do not appear.
- Signals and process groups (1.3): the tests use fake children.
- File locking: `EBUSY` on renaming or deleting an open file.
- Whether the native modules and pinned Windows binaries load and run.
- Task Scheduler, the Startup folder, SmartScreen, and Defender scanning `node_modules` on unpack.

All of these need a real Windows computer.

## 2. Three ways to do it

Sizes marked "estimate" were not built. They add up measured parts: Node 24.24.0 for Windows x64 is a 37.9 MB zip and a 33.5 MB `.msi` (from `nodejs.org/dist/v24.24.0`, read 2026-12-28), and the Linux `.tar.xz` is 32.3 MB for comparison. The app's own production dependencies with only Windows binaries were not measured, so the bundle figures are estimates.

| | A. Per-user installer around bundled Node | B. The desktop app of PANT-3570 | C. Packaged WSL that hides Ubuntu |
|---|---|---|---|
| What the person gets | `Cardea-Setup.exe`: installs under `%LOCALAPPDATA%\Cardea` with no administrator, adds a sign-in task, opens the operator UI in an Edge or Chrome app window. | The same, but the window is Cardea's own (Tauri with WebView2, or Electron), and Cardea is its child process or a sign-in task. | One `.exe` that enables WSL, imports a Cardea Linux image (`wsl --import`) and runs the existing Linux install inside it. |
| Code work | All of section 1 except the meeting browser: about 8 tickets (section 3). | Option A's work plus the wrapper, its updater and its signing. PANT-3570 already puts macOS and Linux first. | Little in Cardea. The installer wrapper and the image build are new, and the WSL failure cases are new support work. |
| Download size | Estimate 90 to 130 MB: Node 38 MB, onnxruntime `win32/x64` only, LiveKit bindings, sharp and the built app. | Tauri: Option A plus a few MB, since hello-world Tauri installers measure 1 to 4 MB (sources below). Electron: Option A plus about 60 to 100 MB. | Estimate 300 MB or more for a minimal Linux image with Node and Cardea. WSL's own kernel and components come from Windows Update. Not measured. |
| Administrator and restart | Neither. | Neither, for a per-user install. | Yes. `wsl --install` runs from an elevated prompt and needs a restart, and WSL 2 needs virtualization switched on in the firmware, which can be off. |
| First-open warning when unsigned | SmartScreen (below). | SmartScreen for the installer, and again for the app on some systems. | SmartScreen for the installer, then the administrator prompt. |
| Main risk | Six of its tickets can only be proved on real Windows. | Two pieces of Windows work instead of one. PANT-3570 is not decided yet. | The step that stopped the newcomers (administrator, restart, a Linux system) is still there, only hidden. Support cases in the firmware settings. |

What an unsigned download shows on first open: a blue window, "Windows protected your PC", with "Microsoft Defender SmartScreen prevented an unrecognized app from starting. Running this app might put your PC at risk." The only button is "Don't run". After "More info", the window shows "App:" with the file name, "Publisher: Unknown publisher", and a "Run anyway" button. With Smart App Control on, or where an organisation blocks it, there is no "Run anyway". Sources: [answers.microsoft.com](https://answers.microsoft.com/en-us/windows/forum/all/microsoft-defender-smartscreen-prevented-an/16d21d6c-6d3f-4d39-a17d-a26fb374fe7a), [kb.wisc.edu](https://kb.wisc.edu/hd-cps/144696), [thewindowsclub.com](https://thewindowsclub.com/microsoft-defender-smartscreen-prevented-an-unrecognized-app-from-starting), all read 2026-12-28. Microsoft's own page with the exact wording was not found; the wording above is consistent across these secondary sources. The browser may warn before this too ("isn't commonly downloaded"). That was not checked.

Sources for the WSL row: [Microsoft Learn: import a custom distribution](https://learn.microsoft.com/windows/wsl/use-custom-distro) and [build a custom distribution](https://learn.microsoft.com/windows/wsl/build-custom-distro) (a `.wsl` file installs on double-click); the administrator, restart and virtualization needs come from [helpdeskgeek.com](https://helpdeskgeek.com/install-wsl-linux-distro-windows-11-wsl-install/) and [Microsoft Support: enable virtualization](https://support.microsoft.com/da-DK/Windows/Experience/enable-virtualization-on-windows). All read 2026-12-28. Microsoft's own `wsl --install` page was not read; check it before any decision that leans on C.

Sources for the Tauri and Electron sizes: [dev.to/gethopp](https://dev.to/gethopp/tauri-vs-electron-performance-bundle-size-and-the-real-trade-offs-1el4), [dev.to/levminer](https://dev.to/levminer/tauri-vs-electron-real-world-application-eah) and [tech-insider.org](https://tech-insider.org/tauri-vs-electron-2026/), read 2026-12-28. Their hello-world figures are 1 to 4 MB for Tauri and 62 to 106 MB for Electron. These are blog measurements, not Cardea's.

### What signing costs

| Way | Cost | Notes | Source, read 2026-12-28 |
|---|---|---|---|
| Azure Artifact Signing (was Trusted Signing), Basic | $9.99 a month, 5,000 signatures included, then $0.005 each. Premium is $99.99 a month. | Needs a paid Azure subscription. Individuals only in the US and Canada; organisations need checking on Microsoft's page. Billing starts when the account is made. Electron's docs say it removes SmartScreen warnings. | [gdgsoft.com](https://www.gdgsoft.com/faq/azure-trusted-signing-cost-effective-exe-code-signing), [licenseseat.com](https://licenseseat.com/azure-trusted-signing), [electronjs.org](https://electronjs.org/docs/tutorial/code-signing). Third-party pages; confirm on Microsoft's pricing page before buying. |
| OV certificate from a CA | From $64.50 a year (SSL.com) to $219 a year (SSL Dragon), plus a FIPS hardware key ($249 at SSL.com) or a paid cloud signing service. Since 2026, certificates last at most about 458 to 460 days. | A new OV certificate starts with no SmartScreen reputation, so the warning can stay until enough people have run the file. | [ssl.com OV](https://www.ssl.com/?p=1074), [ssl.com eSigner pricing](https://ssl.com/guide/esigner-pricing-for-code-signing/), [ssldragon.com](https://www.ssldragon.com/ssl-certificates/code-signing/) |
| Unsigned | Free | The warning above on every download until the file earns reputation, which is slow for a new file per release. | as above |

Signing needs a paid account, so it is an operator decision (money), not a build step.

## 3. Recommendation and tickets

**Option A**: a per-user installer around a bundled Node, started at sign-in by the user's own scheduled task, with the operator UI in the browser's app window. It needs no administrator, no restart and no Linux, which removes the step where all nine stopped. It reuses PANT-3570's thin-launcher idea instead of adding a second app shell, and Option B can be built on it later. Ship it unsigned, with a page that shows the SmartScreen window and "More info" then "Run anyway", and add Azure Artifact Signing when the operator approves the fee.

Phone calls come first. Meetings on Windows are a later ticket, as they are for macOS today.

The tickets, in order. Each one can be built and merged alone. **[real Windows]** marks a ticket that can only be proved on a real Windows computer; Linux tests with an injected platform cover its logic but not its acceptance.

1. **Refuse adoption when the owner cannot be checked.** Where `process.getuid` is missing, `core/init.ts:207`, `home/token.ts:168` and `control/ui/this-computer.ts:48` say "unknown owner" and refuse, rather than skipping the check. Proved on Linux with an injected platform (the failing test of 1.10). Do this first, whatever is decided about Windows.
2. **A Windows home.** `home/resolve.ts` uses `%LOCALAPPDATA%\Cardea` on Windows. Proved by unit tests. Done in PANT-3723: `defaultHome` in `home/resolve.ts` gives `Cardea` under `%LOCALAPPDATA%` (else `%USERPROFILE%\AppData\Local`) and skips the systemd unit there, proved in `apps/receptionist/test/home/resolve.test.ts` with an injected platform; the real-Windows run is `windows-home` in `docs/live-checks.yaml`, `not_run`.
3. **Private files by ACL on Windows.** One private-file module replaces the mode checks of 1.1 (init, doctor, token, secrets-local, sqlite): on Windows it creates the home with an ACL that allows only the current user (through `icacls`) and checks that ACL instead of the mode, and refuses links with `lstat` where `O_NOFOLLOW` is missing. `cardea doctor` gives a Windows fix. **[real Windows]**
4. **Stopping child trees on Windows.** One helper for the four supervisors of 1.3: `taskkill /T` on Windows, the process group elsewhere, and a stop request in place of `SIGTERM` for the main process. **[real Windows]**
5. **Windows helper binaries.** cloudflared and the LiveKit server get `win32-x64` pins, and the downloader reads `.zip` and plain `.exe` (`tunnel/binary.ts`). Tailscale uses an existing install. Proved by unit tests with recorded hashes; running them is **[real Windows]**. Done in PANT-3725: cloudflared 2026.12.0 `cloudflared-windows-amd64.exe` and LiveKit 1.14.0 `livekit_1.14.0_windows_amd64.zip` are pinned for `win32-x64` (hashes read 2026-12-28), Windows arm64 is left unpinned, and `apps/receptionist/test/tunnel/binary-windows.test.ts` proves the logic; the real-Windows run is `windows-helper-binaries` in `docs/live-checks.yaml`, `not_run`.
6. **Start at sign-in and restart after an update.** A `taskscheduler` service kind beside systemd and podman (`where/service.ts:17`), created with `schtasks /create /sc onlogon` for the current user, with the Startup folder as fallback; `cli/restart.ts` and `update/services.ts:214` restart through it with no `/bin/sh`; `where/move.ts:236` writes a `.cmd`. **[real Windows]** Done in PANT-3728: `where/sign-in-task.ts` writes a per-user task (`schtasks /Create /XML`, a logon trigger for the current user, no administrator) that runs a hidden launcher, and falls back to the Startup folder with the reason; `cli/restart.ts` restarts through `schtasks /Run` (queued behind the running instance) or the launcher, never `/bin/sh`. `update/services.ts` refuses the systemd timer and a local `update apply` on Windows, since the update there is the newer installer. `where/move.ts` was left as it is: its wrapper runs on the Linux server, not on Windows. Proved with an injected platform in `apps/receptionist/test/settings/where-windows-sign-in.test.ts`, `test/cli/restart.test.ts` and `test/update/approval.test.ts`; the real-Windows runs are `windows-sign-in-task`, `windows-startup-fallback` and `windows-restart-after-update` in `docs/live-checks.yaml`, `not_run`.
7. **A Windows bundle in the release.** The release build makes a zip with Node 24 `win-x64`, the built app and `npm ci --os=win32 --cpu=x64` dependencies, with onnxruntime trimmed to `win32/x64`, signed with the existing release key. Proved on Linux by unpacking and checking the file list and size.
8. **The installer.** A per-user `Cardea-Setup.exe` (Inno Setup or NSIS, no administrator) that checks the bundle's signature, unpacks it, adds the sign-in task, makes a Start menu entry and opens the operator UI as an app window (`setup-browser.ts:100` learns Windows). Uninstall removes the task. The website's Windows button points to it, with the SmartScreen page. **[real Windows]**
9. **A first run on a real Windows computer.** The newcomer check's Windows path, run on a clean Windows 11 machine as a standard user: download, SmartScreen, install, setup, a test call, restart, update, uninstall. Results go in `docs/research/`. **[real Windows]**
10. **Signing.** An Azure Artifact Signing account and signing of the installer and `cardea.exe` in the release. `needs-operator`: it costs $9.99 a month. Proved by the signature shown in the file's properties on Windows. **[real Windows]**

Later and not in this list: meetings on Windows (installed Chrome or Edge on the desktop and Windows audio capture, replacing 1.8), Windows on ARM (blocked by the missing LiveKit `win32-arm64` bindings), and PANT-3570's own window if it chooses a packaged wrapper.

## What this study did not check

- No Windows computer was used. Everything under "real Windows" above is unproved.
- Microsoft's own pages for the SmartScreen wording, the `wsl --install` requirements and Artifact Signing eligibility were not read; secondary sources are cited instead.
- The Windows bundle size was not built or measured here. PANT-3726 built it on Linux: 272 MB zipped, 625 MB unpacked, 45,579 files ([updates.md](../updates.md#the-windows-bundle)).
- Whether Defender or SmartScreen treats an unsigned bundled `node.exe` differently from the installer was not checked. The official `node.exe` inside is expected to carry the Node.js project's own signature; not checked here.
