# Receptionist lifecycle

One Cardea install can run several receptionists side by side. Each receptionist has its own database, adapter directories, route bindings and settings, and can be backed up, restored or removed without touching any other receptionist.

## Add a receptionist

```bash
cardea receptionist add <slug>
cardea receptionist list
```

## Back up a receptionist

```bash
cardea receptionist backup <slug> --to <dir>
```

- Creates `<dir>/<slug>-<timestamp>/` with mode `0700`.
- Copies the SQLite database using `VACUUM INTO` so the snapshot is consistent while the service is running.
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

## Remove a receptionist

```bash
cardea receptionist remove <slug> [--backup-to <dir>] [--now] [--purge-secrets]
```

- Requires typing the receptionist's slug at an interactive terminal. Over the operator API and MCP, `receptionist.remove` is approval-required and only creates a pending approval.
- Removal order:
  1. Optional backup (`--backup-to <dir>`).
  2. Sets state to `removing` in the instance registry (`receptionist.list` and `status.get` show `removing`). New conversations are refused with the standard unavailable response.
  3. Drains live sessions up to 60 seconds (or ends them immediately with `--now`).
  4. Removes route bindings and stops adapters.
  5. Deletes `<home>/receptionists/<slug>/`.
  6. Keeps secrets by default; with `--purge-secrets`, removes only secrets not shared with another receptionist.
  7. Deletes the registry row and writes a tombstone (slug, time and counts) to `system_audit`.
- Resumable: if interrupted after `removing` is set, running `cardea receptionist remove <slug>` again finishes the removal.
- Other receptionists on the same install are untouched.

## What is erased and what is not

**What is erased:**

- The receptionist's database (knowledge, contacts, calls, transcripts, messages, settings)
- Adapter files under `<home>/receptionists/<slug>/`
- Route bindings in the instance registry

**What is NOT erased:**

- Backups already made on disk
- Anything held by a provider: recordings at the carrier (named by count from `calls.audio_recording_id`) and the phone number, which stays rented until you release it in your carrier console
- Data in an external memory system
- Secrets in `secrets.env`, unless `--purge-secrets` is passed (shared secrets are always kept)
- Log files
