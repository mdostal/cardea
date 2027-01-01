# What exists for several machines (PANT-4140)

Read in the code on 29 December 2026, and again on 30 December for the switch per machine. Paths are below
`apps/receptionist/src/` unless they start with another folder.

## First reading, 29 December

| Piece | Where | What it gives |
|---|---|---|
| What an install is made of | `instance.db`; `receptionists/<slug>/cardea.db`; `install/memory.db`; `secrets.env`, `tokens.json`, `ui-sessions.json` | Three kinds of database; keys in a private file, not in a database |
| Moving a whole install | `where/whole-install.ts`, `lifecycle/install-pack.ts` | Pack and unpack with the service stopped; a restored copy holds its numbers until a person says `where answer` |
| Moving one receptionist to a server | `where/move.ts`, `where/receive.ts` | Over SSH, with a copy and a build there; the copy is another install and shares nothing afterwards; keys are typed in again |
| Two copies never answer the same number | `settings/standing.ts` (`where.moved`, `numbers.held`) | A person's word; the machines do not see each other |
| Who gives a number its address | `phone/start-hook.ts`, `phone/line-keeper.ts` | **Every start and every repair points the numbers at this machine**; an old machine that wakes up takes its numbers back |
| Way in from the internet | quick tunnel, Tailscale Funnel, own address | Each machine can open its own |
| Same install | `instance_id`, `contact_salt` | A database of another install is refused; contact ids match only with the same salt |
| Schema | forward-only migrations | An older program refuses a newer database |
| Pairing | codes of 8 characters, 30 minutes, for browsers | A pattern for a one-time key |
| Cryptography in use | Ed25519 release signatures; ECDH, HKDF and AES-GCM in web push | No key pair of an install, no TLS on any listener, no pinning |

## Second reading, 30 December

| Piece | Where | What it means for a switch per machine |
|---|---|---|
| Several homes on one computer | `where/service.ts` (`namesAmong`, `ownPorts`), `where/new-home.ts` | Each home has its own service and ports. A home that arrives gets free ones; the ports of the old machine must not come along |
| One program for all homes of a folder | `update/services.ts` (`otherHomes`), `update/group.ts` | Homes that share a program folder update together. A home that needs a newer program there takes the others along |
| List of the Cardeas of a computer | `home/installs-list.ts`, D140 | A file of the user account, outside every install: name and local address only. The place and the pattern for a list of machines |
| A release brings its compiled program | `update/services.ts` (`nodeBuildScript`), `scripts/prebuilt.mjs` | The other machine compiles nothing. It fetches Node and the packages for its own processor (`scripts/install --release`, `npm ci --omit=dev`) |
| `where pack` | `lifecycle/install-pack.ts`, `lifecycle/backup-restore.ts` | **Made for a backup, not for a move.** It takes out keys, waiting approvals, every link of a coming meeting (`deleteAllTargets`) and what mail searches found (`clearMail`), leaves out receptionists that are not finished, and brings the others back as blocked |
| Tables and files | `STAYS`, `LOCAL_SETTING`; `test/lifecycle/install-pack.test.ts` | Tables of the registry are on a list. **Files of a home are not**, for instance `personas` |
| "This copy moved" | `settings/standing.ts` (`parkInstall`) | It lives in the database it protects. An old backup put back has no mark. The service still starts |
| Stopping and starting | `where/whole-install.ts` | `systemctl --user` only. Elsewhere it refuses: "Cardea runs here outside its service" |
| Quiet moment | `update/quiet.ts` (`judgeQuiet`) | No live call, no meeting on, none soon. Good for a move as it is |
| Plivo | `adapters/numbers/plivo/adapter.ts` (`bind`) | The application's name comes from number and route, so both machines write **the same one**. `bind` already reads it; nothing gives the answer to the rest of Cardea (`boundTo` is optional and Plivo leaves it out) |
| Missed while silent | `phone/unseen.ts`, `incomingSince` | Calls that came in during a change can be listed as missed. Built |
| Free fixed address | `tunnel/tailscale-funnel.ts`, D160 | Only ports 443, 8443 and 10000: **at most three homes with it per machine**. The name belongs to the machine, so the address changes with a move |
| Chrome | `adapters/channel/meet-browser/install.ts` | Fetched from Google for Linux, x64 and arm64. **Refused on a Mac.** On Debian its libraries and Xvfb need an administrator |
| Chrome's sign-in | `attach.ts` (`--password-store=basic`, `SingletonLock`), D102 | In the profile itself on Linux, not in a keyring. Copies leave the profile out. D102 says "never copy a session between profiles" |
| Hidden screen | `display.ts` | gamescope or Xvfb, Linux only |
| How many fit | `core/seat-memory.ts`; `cardea-ops:scripts/load-test.mjs`, `cardea-ops:scripts/load/` | Meetings: an estimate from memory. Calls: only the load test, whose figures go to a file nobody reads afterwards |
| Running commands elsewhere | `where/host.ts` (`sshShell`) | SSH with the operator's own set-up, never a password question. In use by `where move` and `update send` |
| Mac service | `scripts/install` (`write_agent`) | A launchd agent with **one fixed name**, so one home per account. The program itself (`where/service.ts`) knows systemd and Podman only |

## For a test and a live side, 30 December

| Piece | Where | What it means |
|---|---|---|
| Test first, then real | `.pHive/epics/cardea-s41-test-first`, D169 | Planned and grilled, not built: a role for an install, a short list of adapters, a signed pass. The role waited for the pass and belonged to the install |
| One feed | `update/source.ts` | A folder offers its highest version, a release page only its latest. **No word for "passed"**: with `update.mode auto` every install takes a new version within the hour, the live line included |
| Skipping a version | `update.failed`, `update/services.ts` | Only one that failed on this very machine |
| A separate company | `where/new-home.ts` | A new, empty home with a service, ports and identity of its own. The right start for a test copy |
| Copying a receptionist | `where/move.ts`, `lifecycle/backup-restore.ts`, `lifecycle/memory-snapshot.ts` | A backup carries **conversations, and the caller memory of all receptionists**, and it keeps phone and calendar settings. Not usable for a test copy |
| Taking only rules and persona | nothing | No operation writes a receptionist's settings and knowledge out and in again. Setup by answers file and starter personas are the nearest |
| Knowledge | `receptionists/<slug>/cardea.db`, `instance.db` (`install_knowledge`) | Held by level. Public facts and private notes about people are in the same tables |
| Mixing two installs | `instance_id`, `contact_salt` | Already refused, and contacts have other ids |
| Sign-in | `home/token.ts` | Each home has its own operator token and browser sessions; a code per browser and home. **No password, no account over several homes.** The page keeps its token itself and uses no cookie, so companies at different ports do not see each other's |
| Google sign-in for meetings | tried by hand on 20 December | One session used from two profiles was ended in both. A test copy must never get the live one |
| Phone account | `adapters/numbers/plivo/adapter.ts` | The keys reach every number of the account, and `bind` works on any of them |

After the second grill, read and partly tried on 30 December:

| Piece | Where | What it means |
|---|---|---|
| Opening the page on its own computer | D133 | What is to be made stricter: ticket PANT-4558 |
| Restoring one receptionist | `lifecycle/backup-restore.ts` | Writes the company's identity over the copy's, so the check for another install does not stop it |
| Ways in | `where/receive.ts`, `where/move.ts`, `where/install-on-server.ts`, `lifecycle/install-pack.ts` | None knows a side |
| Load test | `cardea-ops:scripts/load-test.mjs` | Ends at 8 calls and 2 meetings, with stand-ins. It can say "held 8", never "8 is the limit" |
| Updates | `update.mode` | `off`, `notify`, `auto`. `notify` says that there is a version and installs nothing |

## The move by hand, 30 December

A home with several receptionists went from an x64 Linux computer to a small arm64 one by script. What it taught:

1. First copy while the old one runs, then stop and copy only what changed: about 10 seconds down.
2. 816 MB became about 60 MB without what Chrome downloads again. Tools for the other processor stay behind too.
3. A trial start of the copy with the network off, before the real change, costs no downtime.
4. The public address has to be right **before** the first start, because the start rewrites the application at the phone company.
5. An update source that is a folder of the old machine has to go.
6. The public port has to be opened there.
7. The old service has to be off for good, also its timer.
8. A call between two of its own numbers proved it. A real meeting from the new machine was not proven.
9. `cardea backup` leaves out some settings (PANT-4498).

## Missing

A list of machines, what a machine can carry, a connection between them, a full copy of a home, fetching what another processor
needs, a mark that keeps the old copy off outside its database, a change that goes back by itself, reading where a number points,
a Mac service that the program knows, and any way to join a browser meeting from a Mac.
