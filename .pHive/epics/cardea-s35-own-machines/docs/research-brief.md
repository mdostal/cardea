# What exists for several machines (PANT-4140)

Read in the code on 29 December 2026.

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

Missing: a list of machines, a connection between them, an ongoing copy, keys for another machine, one machine per number that
the machines themselves enforce, letting calls end before a change, taking a machine out at once.
