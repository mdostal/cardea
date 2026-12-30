# Receptionist lifecycle

One Cardea install can run several receptionists side by side. Each receptionist has its own database, adapter directories, route bindings and settings, and can be backed up, restored or removed without touching any other receptionist.

## Add a receptionist

```bash
cardea receptionist add [slug]
cardea receptionist list
cardea receptionist rename <slug> [name]
cardea receptionist answers-for <slug> [name] [--personal] [--together]
```

Left out, the short name (slug) is suggested from the name callers hear, as you type it; when another receptionist already uses it, the next free one is suggested (`example-tax-desk-2`). You can change it. A script (`--yes` or `--answers`) still gives it.

## Back up a receptionist

```bash
cardea receptionist backup <slug> --to <dir>
```

- Creates `<dir>/<slug>-<timestamp>/` with mode `0700`.
- Copies the SQLite database using `VACUUM INTO` so the snapshot is consistent while the service is running.
- Includes `install-memory.db`, a separate SQLite snapshot of **all receptionists’ built-in caller memory**. It holds cards, conversations, indexes, vectors and the contact salt. Keep the whole backup private even when exporting a single receptionist. The server move command omits this snapshot.
- Copies the receptionist's adapter directories and local recording files (symlinks are never followed).
- Writes `manifest.json` with the Cardea version, schema version, per-table row counts, adapter ids, required secret names, and what was left out.
- Never copies `secrets.env` or any secret value.
- Refuses to write inside a git work tree or over an existing target directory.
- Over the operator API and MCP, `receptionist.backup` is approval-required and the target must be under `<home>/backups/`.
- Keep backup directories private: they contain call transcripts, messages and contact records unencrypted at rest.

## Restore a receptionist

```bash
cardea receptionist restore --from <backup-dir> [--as <slug>]
```

- Restores into a free slug (defaults to the slug in `manifest.json`, or pass `--as <new-slug>`).
- Runs database migrations forward; refuses backups created by a newer schema version.
- Leaves the restored receptionist in state `blocked` until `cardea doctor` passes, because secrets are never included in backups.
- Over the operator API and MCP, `receptionist.restore` is approval-required and `--from` must be under `<home>/backups/`.

### Recover after disk loss

Stop the service and point `CARDEA_HOME` at a fresh, empty directory. Run the restore command above without `--as`, using the local backup directory or `<storage_folder>/backups/<stamp>/<slug>`. The first restore recovers the install identity, caller lookup salt, memory sharing setting and built-in memory. Retire the old home before reusing the same storage folder. Restore the remaining receptionists from the same copy cycle. Re-enter secrets and run `cardea doctor`.

With encrypted off-site backups (`storage.restic`), `scripts/restore-drill` restores the latest snapshot and runs these restores for you; the whole drill is in [restore-drill.md](restore-drill.md).

A restore with `--as` or into a registry with receptionists leaves shared memory alone. Older backups without a memory snapshot restore only the receptionist. A backup with a missing declared snapshot cannot recover the install.

## Remove a receptionist

```bash
cardea receptionist remove <slug> [--backup-to <dir>] [--drain-seconds <n>] [--now] [--purge-secrets]
```

- Requires typing the receptionist's slug at an interactive terminal. Over the operator API and MCP, `receptionist.remove` is approval-required and only creates a pending approval.
- Removal order:
  1. Optional backup (`--backup-to <dir>`).
  2. Sets state to `removing` in the instance registry (`receptionist.list` and `status.get` show `removing`). New conversations are refused with the standard unavailable response.
  3. Drains live sessions. When `cardea start` is running on the same home, the command asks that service to do it, because the calls are in the service's process:
     - the receptionist refuses new calls at once (a caller hears busy);
     - calls in progress go on for up to 60 seconds (`--drain-seconds <n>` changes this, `--now` skips the wait), and the removal goes on as soon as the last one ends;
     - a call still in progress after that hears the receptionist's closing line (`closingLines.limit`) and is hung up, as when the operator ends a call; a typed test conversation is ended without a line;
     - each call's record is written, and the service closes everything it has open of the receptionist.
     If the service answers and cannot do this, nothing is deleted, the receptionist stays `removing` and the command says to run it again. With no service running there are no calls to wait for and the removal goes straight on.
  4. Removes route bindings and stops adapters. The counts for the tombstone are read again so they include the calls that just ended. A session that was in progress and left no record is listed in `callsNotKept` in the result.
  5. Deletes `<home>/receptionists/<slug>/`.
  6. Keeps secrets by default; with `--purge-secrets`, removes only secrets not shared with another receptionist.
  7. Deletes the registry row and writes a tombstone (slug, time and counts) to `system_audit`.
- Resumable: if interrupted after `removing` is set, running `cardea receptionist remove <slug>` again finishes the removal.
- Other receptionists on the same install are untouched, including their calls in progress.
- How the command finds the service: `cardea start` writes `<home>/service.json` (its process id and operator address, no credential) once it is listening and removes it when it stops. The command sends `receptionist.release` to that address with the operator token. A file left by a service that died is ignored: its process is gone or nothing answers at its address.

## What is erased and what is not

**What is erased:**

- The receptionist's database (knowledge, contacts, calls, transcripts, messages, settings)
- Adapter files under `<home>/receptionists/<slug>/`
- Route bindings in the instance registry
- Contact proposals the receptionist made, in the contacts outbox in `<home>/install/memory.db`, whatever their state (waiting, sent, dropped or failed); they are deleted with `secure_delete` on, and the statement gives the count

**What is NOT erased:**

- Backups already made on disk
- Anything held by a provider: recordings at the carrier (named by count from `calls.audio_recording_id`) and the phone number, which stays rented until you release it in your carrier console
- Data in an external memory system
- Secrets in `secrets.env`, unless `--purge-secrets` is passed (shared secrets are always kept)
- Log files
