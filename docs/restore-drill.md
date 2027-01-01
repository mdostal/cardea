## Encrypted off-site backups and the restore drill

`storage.restic` sends every receptionist's backup (its databases, its memory and its recordings) to an encrypted [restic](https://restic.net) repository off this machine, every night. The repository can be a Google Cloud Storage bucket, an S3-compatible bucket (Backblaze B2 first), an SFTP server such as a Hetzner Storage Box, or Google Drive through [rclone](https://rclone.org) (PANT-4119). `secrets.env` is never sent: after a restore the secrets are typed again.

This page covers connecting the backups, checking them, and the restore drill that proves a backup can be brought back onto a clean machine.

## What you need

- restic on the machine that runs Cardea (`restic` on `PATH`, or `CARDEA_RESTIC_BIN` set to its absolute path). `cardea doctor` says when it is missing.
- One of these:
  - A bucket and an application key that can read and write it. For Backblaze B2, create a private bucket and an application key limited to that bucket. The repository is `s3:https://<the bucket's S3 endpoint>/<bucket>/cardea`, for example `s3:https://s3.us-west-004.backblazeb2.com/example-cardea-backups/cardea`.
  - A Google Cloud Storage bucket and a service account that may read and write it (role **Storage Object Admin** on that bucket only). In the Google Cloud console make the bucket, then the service account, then a JSON key for it. The repository is `gs:<bucket>:/<path>`, for example `gs:example-cardea-backups:/cardea`. Google bills for storage and traffic.
  - Google Drive, through rclone on the same machine: run `rclone config` once as the user that runs Cardea, choose Google Drive, sign in and give it a name such as `gdrive`. The repository is `rclone:gdrive:cardea`. rclone keeps the sign-in in its own settings file. Drive is slower than a bucket and Google limits how fast it takes many small files.
  - An SFTP account reached with an SSH key (never a password). The repository is `sftp:<user>@<host>:<path>`, for example `sftp:u123@storagebox.example.com:cardea`. For a Hetzner Storage Box (SSH on port 23; its host name is in the Hetzner console), use the form `sftp://u123@storagebox.example.com:23//home/cardea`. The SSH key and the host's entry in `known_hosts` must be in place for the user that runs Cardea.
- A repository password. Keep a copy somewhere safe, away from this machine: without it no backup can be restored.

## Connect

```bash
cardea storage connect s3:https://s3.us-west-004.backblazeb2.com/example-cardea-backups/cardea
```

It asks, at this terminal, for the repository password and, for a bucket, its keys: the key id and secret key, or for Google Cloud Storage the full path of the JSON key file. Cardea stores the content of that file with the install's secrets, so you can delete the file afterwards. It checks that restic can reach the repository with them before anything is stored. Then it stores the password and keys in the install's secrets, stores the repository in the install settings (`storage_restic_repository`), and sets `storage_adapter` to `storage.restic`. A new repository is created by the first backup.

Connecting changes the install's storage adapter and enters secrets, so it is approval-required (D41). Over the operator API and MCP, `storage.connect` only creates a pending approval; the person who runs `cardea approve <id>` types the password and keys. No request ever carries them. Running `cardea storage connect` again with another repository changes where backups go, with the same rules.

## Nightly backups and retention

While `cardea start` runs, a backup goes to the repository every night at 03:00 (this machine's time). Each backup is one restic snapshot tagged with the install (`cardea-install-<id>`). After each backup, restic keeps 7 daily, 4 weekly and 6 monthly snapshots of this install and removes the rest (`forget --prune`).

```bash
cardea storage backups   # the snapshots of this install, newest first
cardea storage backup    # one backup now, as the nightly backup does
```

`storage.backup` is approval-required over the API and MCP. `storage.backups` is a read. `cardea doctor` checks the repository setting, that restic is installed, and that the password is stored.

## The restore drill

Run the drill after connecting, and again from time to time, on a clean machine (a fresh VM is best). It proves that a nightly backup brings back the receptionists, their memory and their recordings, and that a call works afterwards.

1. On the clean machine, install Cardea and restic. Do not run `cardea setup`.
2. Make sure `cardea storage backups` on the old machine lists a recent backup.
3. Run the drill script from the Cardea checkout, with an empty home for the restored install:

   ```bash
   RESTIC_REPOSITORY=s3:https://s3.us-west-004.backblazeb2.com/example-cardea-backups/cardea \
   CARDEA_HOME="$HOME/cardea-restored" \
   scripts/restore-drill
   ```

   It asks for the repository password (and for an S3 bucket, the key id and secret key; for Google Cloud Storage set `GOOGLE_APPLICATION_CREDENTIALS` to the JSON key file; for Google Drive run `rclone config` on the clean machine first), lists the snapshots, restores the latest one, and runs `cardea receptionist restore --from <dir>` for every receptionist in it. The first restore recovers the install identity, the caller lookup salt and the install memory. If the repository holds more than one install, set `CARDEA_DRILL_TAG=cardea-install-<id>` (the tag `cardea storage backups` shows on the old machine). The script ends with `cardea doctor`.
4. Every restored receptionist is `blocked` until `cardea doctor` passes, because secrets are never in a backup. Type again the secrets doctor names (model keys, carrier keys and channel secrets), then run `cardea doctor` until it passes.
5. Smoke call: `cardea try <slug>` for each receptionist, or a real call to its number once the carrier is connected. Check that the receptionist answers and that `cardea contacts card show <slug> --phone <a caller's number>` lists the earlier conversations.
6. If this machine now replaces the old one, run `cardea storage connect <repository>` here so the nightly backups go on. Retire the old machine's home first: two installs must not send backups as the same install.

### What you set again after a restore

A backup holds the receptionists: their settings, knowledge, calls, messages, held replies, recordings and what they remember about callers. It does not hold what belongs to the install as a whole. After a restore, set these again:

- the install settings (`cardea settings install show` on the old machine lists them): the public address, the memory for each meeting, your own knowledge levels, where backups go;
- the morning brief: `cardea brief daily set`;
- the role each receptionist has (screening callers, sales, answering inside the company);
- the phone number's connection to the receptionist: run `cardea settings wizard <slug> phone`;
- who is signed in: pair your browsers again.

The record of who changed what in the install, and the ratings of past bookings and threads, do not come back. To move a working install to another machine with everything in it, use [`cardea where move` or `cardea where pack`](where-it-runs.md) instead.

The same drill runs unattended against a local repository in `scripts/acceptance-restore-drill.mjs` (part of `npm run acceptance:memory`). It backs up an install with two calls, wipes the home, restores the latest snapshot with restic, checks the receptionist, its memory and a recording, runs `cardea doctor`, and makes a smoke call that recalls the earlier conversation. Without restic it prints `SKIP`.
