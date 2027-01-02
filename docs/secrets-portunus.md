# Adapter keys from Portunus

A server that hosts several installs can keep each install's adapter keys in that install's own Portunus vault instead of its local secrets file. This is optional. Without it, Cardea installs and runs alone, with `secrets.local` as always. PANT-5009; the plan and its grill are in `.pHive/pant-5009.md`.

## How it is turned on

Put a file named `secrets-portunus.json` directly in the Cardea home. Write it at the server's terminal, as the install's own user:

```json
{
  "version": 1,
  "install": "example",
  "home": "/var/lib/portunus/example",
  "refreshSeconds": 300,
  "fallback": "none"
}
```

| Field | Meaning |
| --- | --- |
| `version` | Always `1`. |
| `install` | This install's name: lowercase letters, digits and dashes. Reference names start with it and its references carry `project=<install>`. |
| `home` | The absolute path of this install's Portunus home. It must already exist: Cardea never creates a vault. |
| `command` | Optional. The Portunus command as a list, `["portunus"]` by default. It runs with no shell. |
| `refreshSeconds` | Optional. How long a value read from Portunus is kept in memory before it is asked again, 300 by default, 0 to ask every time. |
| `fallback` | Optional. `none` (the default): with Portunus down and nothing read yet, the read fails. `local`: read the key from the local secrets file instead. |

The file must be a regular file, not a symlink, readable only by the install's user (mode `0600`). No command, API call, MCP tool, setting or approval writes it, so no control surface can switch a home to Portunus. `cardea adapters list` still shows `secrets.local` as the `secrets` adapter; `cardea doctor` notes that keys are read from Portunus, and fails a file it cannot use. A file that is there but invalid stops the service from starting, with the reason. It never falls back silently.

Remove the file and restart to go back to the local secrets file. Keys saved while Portunus was in use stay in Portunus, and a saved key cannot be read back through Cardea: enter them again in settings.

## What Cardea does

- **Reading a key.** An environment variable or a `<NAME>_FILE` still wins, as with `secrets.local`. Otherwise Cardea runs `portunus --home <home> resolve --stdin` with the template `{{secret:<install>.<encoded key>}}`. Portunus writes the value to a `0600` file in `.portunus-tmp/` (a `0700` directory in the Cardea home) and prints only the path. Cardea checks the path is in that directory, reads it and deletes it. The value is never on a command line, in the child's environment, or in a log.
- **Another install's key.** A reference whose project is not this install is refused on read, save and delete, even in the same Portunus home.
- **A changed key.** After `refreshSeconds` the next read asks Portunus again, so a key changed in the vault is used without a restart.
- **Portunus down.** Each call is stopped after 15 seconds. Cardea keeps using the value it read earlier and logs the key's name only. With nothing read yet it uses the local secrets file when `fallback` is `local`, and otherwise the read fails with the reason.
- **Saving a key.** A key saved through Cardea (the wizard, a Google sign-in on the server) goes into Portunus through standard input, tagged `source=here`, and is enabled. It was born on this server: keep it with the server's encrypted backup. No sync overwrites it.
- **The operator token** stays in the local secrets file, so you can always sign in, even when Portunus is broken.

## Setting up a server with several installs

1. Run each install as its own operating-system user. Give each one its own Portunus home, owned by that user with mode `0700`. This is the wall: one install cannot open another's vault at all. If installs share a user, only the project check and Portunus roles (`portunus roles enforce on`, the principal is `cardea-<install>`) separate them, and the principal is self-declared. That is weaker.
2. Create the vault: `portunus --home /var/lib/portunus/example reg json`.
3. Copy in only the keys this install uses, never a whole vault. Name each `example.<encoded key>`, where the encoded key is the same name `secrets.local` uses (`CARDEA_SECRET__...`). Drop each value through standard input with `--project example`, tag where it came from (`--tags source=vault:<name>` or `source=gcp:<project>`), then `portunus state <ref> enabled`.
4. Write `secrets-portunus.json`, run `cardea doctor`, then start the service.

Empty `.portunus-tmp/` whenever the service is stopped. A file can only be left there if Cardea dies in the moment between Portunus writing it and Cardea deleting it.

## Where keys come from

Each reference says in its `source` tag where it came from:

| Source | Meaning | How it syncs |
| --- | --- | --- |
| `here` | Born on this server. | Never overwritten. Kept by the encrypted backup. |
| `gcp:<project>` | A cached copy of a cloud Secret Manager secret. | Portunus's own sync for cached bindings. |
| `vault:<name>` | Copied from another Portunus vault. | Not built yet: copying named keys from another vault and pulling their changes is Portunus work. |

Cardea only reads what is in its own Portunus home. It never asks another server at run time, so a source being down affects only sync.

## Testing against the real command

`apps/receptionist/test/adapters/secrets-portunus-real.test.ts` runs against a real `portunus` in a temp directory when `CARDEA_PORTUNUS_BIN` names the binary, and is skipped otherwise:

```sh
CARDEA_PORTUNUS_BIN="$(command -v portunus)" npx vitest run apps/receptionist/test/adapters/secrets-portunus-real.test.ts
```
