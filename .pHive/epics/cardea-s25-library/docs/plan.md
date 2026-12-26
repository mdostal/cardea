---
epic: cardea-s25-library
ticket: PANT-3539
status: planned (one author, grilled once by the author, see section 11; the operator has not reviewed it). Build nothing until the operator agrees proposed D130 and answers section 10.
decisions: D8, D9, D10, D16, D17, D27, D38, D41, D45, D51, D58, D59, D81, D110, proposed D130
generated: 2026-12-26
base: origin/dev bd0bd6a00 (D129 is proposed by open PR #613, so this plan proposes D130)
---

# The library: calls, meetings, notes, one-pagers and recordings, kept here or where the operator chooses

## 1. What the operator asked for

PANT-3539: the operator screens many sellers and would-be partners and wants a library to come back to: who they were, what they offered, their one-pager, the notes and the recording. Today it all stays in folders on the machine that runs Cardea; a second copy can go to a folder or a restic repository.

Done when (from the ticket):

- "Library" is one screen: every call and meeting with person, company, kind (client, partner, seller, other), date, score, notes, one-pager, and the recording with a player that jumps to the sentence. Search and filters. Nothing leaves without the operator's choice.
- By default everything stays on the install. A `files` destination can be chosen per kind of thing (recordings, transcripts, notes, one-pagers): this machine, my server, Google Drive, a Google Cloud Storage bucket, any S3-compatible bucket, each an adapter with the same conformance suite. Google Drive uses the narrowest permission (only files Cardea made).
- Files have a readable layout, `<year>/<month>/<date> <company> <person>/`, holding the recording, transcript, notes and one-pager, so they are useful without Cardea.
- Each file states where it is and whether it arrived; a failed copy is tried again and shown; the local copy is deleted only after the check matches and only if the operator asked for that. Retention and "forget this person" reach the copies too, or say plainly which copy a person must delete.
- Recordings exist only where recording was announced and allowed (D51); an objection removes the file everywhere.
- Links from the contact (Rolodex where connected) to the folder.
- An optional `video` destination for fast playback and sharing is an adapter kind with a documented contract; the first one is built by the hosted product, not here.

## 2. What exists today (checked on `origin/dev` bd0bd6a00)

| Need | What is there | Gap |
|---|---|---|
| A list of calls | `apps/operator-ui/src/screens/Calls.tsx`: list, search, outcome filter. Meetings have their own screen (`Meetings.tsx`). | Calls and meetings are two lists. No person, company, kind or score column; no kind filter. |
| Detail with a player that jumps to a line | `CallDetail.tsx` plays the recording and has a play button per timed line (`records/Playback.tsx`, `components/Transcript.tsx`). Every line has `at_ms` (migration 0049) and the call has `audio_lead_ms` (0051). | Works today for phone calls only, because audio is streamed from the carrier. |
| Recordings | Audio is the carrier's (Twilio). Cardea keeps only the recording id (`calls.audio_recording_id`, `more_audio_recording_ids`) and streams it (`recording/playback.ts`). `docs/recording.md` says outright: "No audio passes through Cardea or is stored by it." `data-handling/recordings.ts` already looks for a local `recordings/<id>` file, but nothing writes one. | Recordings must become files here for the library to work without Cardea and without the carrier. That changes a documented choice: proposed D130 (1). |
| Recording only where announced | `recording/host.ts` forces the announcement and starts the recording after it; meetings record only with `meetings.record_audio` and a way in that can. A caller's "stop recording" is final (`recording/control.ts`). | An objection stops the recording; it deletes nothing. The ticket asks that it removes the file everywhere: D130 (4). |
| Transcript | `call_turns`, with times. | Not written as a file anywhere. |
| Notes | `call_notes` (model notes after the call, untrusted, `read_sensitive`), `call_reviews` (operator's own), s24 own notes (`screen_notes`). | Not written as a file. |
| One-pager | `contacts-outbox/one-pager.ts` turns the page into three untrusted fields on a contact proposal; `dispatch/one-pager.ts` asks for it by mail. | The document itself is not kept. |
| Score | `call_scores` (0 to 100). | Fine as is. |
| Kind | Three partial sources: the `relates_to_operator` edge (`knowledge/kinds.ts`: client, past_client, partner, colleague, vendor, friend, imported, unknown), the triage `seller` flag (`triage/inbound.ts`), the request kind (`value/kind.ts`: buy, hire, partner, advice, pitch_to_us, other). | No single field. |
| Person and company | Contact name, org, title (untrusted); `works_at` in the graph. | Fine; the folder name needs a safe form of them. |
| Second copy | The install-level `storage` capability (D59, s8): `storage.local`, `storage.folder`, `storage.restic`, one at a time. `lifecycle/storage-copy.ts` copies database snapshots and `recordings/` on a timer. | One adapter for everything, no per-file record of where a copy is, no checksum, no retry per file, no deleting the local copy after a match. |
| Forget and retention | `data-handling/erase.ts` and `retention.ts` delete rows, the local recording file and the carrier's recording. | `NOTES.backups`: copies are not reached. |
| Link from the contact | A Rolodex proposal carries one `source.link` (the conversation's address on the operator listener). | No link to a folder. |
| Adapters and their tests | `AdapterDescriptor`, `adapters/index.ts`, `adapters/planned.ts` for unbuilt ones, `test/conformance/*.suite.ts` with `defineConformance`. | No `files` kind. |

## 3. The shape in one paragraph

Nothing changes during a call except what happens to a stopped recording. After a call or meeting ends, a new step writes its **package**: a folder named `<year>/<month>/<date> <company> <person>/` with up to four kinds of file (recording, transcript, notes, one-pager) and a small `about.json` saying what each file is. The package is always written here first, under `<home>/library/` (the folder layout the operator can open in Finder or a file manager). For each kind of file the operator may pick one **files destination** (an adapter: this machine, their own server, Google Drive, a Google Cloud Storage bucket, any S3-compatible bucket). A **copy ledger** records, per file and destination, its key, size, checksum, the time it arrived or the last error; a failed copy is retried with growing waits and shown. With a setting on, the local copy of a kind is deleted once the destination's own checksum matches. The **Library** screen reads the call records and the ledger: one list for calls and meetings, filters for kind, date, score, receptionist and "has recording", search over person, company and notes, and a detail with the one-pager, notes, score and the existing player. Forgetting a person, retention and an objection delete through the same ledger, on every destination that can delete, and name the copies that cannot. The existing `storage` capability stays what it is: a backup of the databases (restic, folder).

```mermaid
flowchart LR
  accTitle: From a finished conversation to the library and its copies
  accDescr: The package is written here first, then copied per kind of file, and every copy is recorded in a ledger
  C[Call or meeting ends] --> P[Package written here: library/year/month/date company person/]
  R[Carrier recording, only if announced and allowed] -->|fetched, checked, carrier copy kept or deleted by setting| P
  P --> L[(Copy ledger: file, destination, size, checksum, arrived or error)]
  L -->|recordings| D1[files destination A]
  L -->|transcripts, notes, one-pagers| D2[files destination B]
  D1 & D2 -->|checksum read back| L
  L -->|match and setting on| X[Local copy deleted]
  L --> S[Library screen and library.list / library.show]
  F[Forget person, retention, objection] -->|delete on every destination| L
```

## 4. What is kept, and how it is written

### 4.1 The package

One folder per conversation:

```
library/2026/12/2026-12-26 Example Co Jane Doe/
  recording.mp3            only where recorded (D51)
  transcript.txt           one line per turn: [mm:ss] Speaker: words
  transcript.vtt           the same lines as timed captions, so any player jumps to a sentence
  notes.md                 the model's notes, the operator's review and own notes, the score
  one-pager.pdf            the document as received (or one-pager.md when it was a page or text)
  about.json               conversation id, receptionist, kind, date, file list with checksums
```

- **Names.** `<date>` is the conversation's local date in the install's time zone. `<company>` and `<person>` are what Cardea knows at the time of writing, reduced to a safe form: letters, digits, spaces, `-` and `.`, at most 40 characters each, no leading dot. Unknown parts are left out (`2026-12-26 Jane Doe`, `2026-12-26 +44 20 xxxx 0123`, last four digits only), and a second conversation on the same day with the same names gets ` (2)`. The folder name is decided once and kept in the ledger; renaming a contact later does not move files (section 11, G3).
- **Untrusted text stays text.** Everything a caller said or sent is written as plain text or as the original document; nothing is turned into HTML. `notes.md` marks model notes and caller words as such, as the operator UI does (D38).
- **Phone meetings and browser calls** without audio get a package without `recording.*`.
- **What is never in a package:** secrets, other people's conversations, knowledge levels, the receptionist's rules, memory entries. The package is the conversation's own record only (D10, D58).

### 4.2 Recordings become files (proposed D130, part 1)

After a recorded call ends, Cardea fetches the carrier's recording once (the existing `recorder.fetch`), writes it as `recording.<ext>` in the package, and checks its length against the carrier's. A setting per receptionist, `recording.carrier_copy` (`keep` by default, or `delete_after_check`), says whether the carrier's copy is then deleted. Meetings follow the same path where `meetings.record_audio` captured audio. A call that was not recorded, or where recording was never announced, has no recording file; the step refuses to write one when the call record says `transcript_only` or the announcement was not spoken, whatever else says so.

### 4.3 An objection removes the recording everywhere (proposed D130, part 4)

Today a caller's "stop recording" stops the recording and keeps the part before. With this epic, an objection (the caller's stop phrase, a meeting participant's "stop recording", the operator's remove) deletes the whole recording of that conversation: the carrier's copy, the local file and every destination copy through the ledger. The transcript up to the objection is kept, as today, because the caller was told only about the recording. The sentence the caller hears stays "I have stopped the recording."; deletion happens after the call, and a deletion that fails is shown in the library with the destination named.

### 4.4 The one-pager is kept

When a contact sends a one-pager (attachment, link or pasted text), the original is kept with the contact and copied into the package of every conversation with that contact after it arrived. A link is fetched once by the existing guarded fetch for public pages (`net/public-get.ts`), stored as received, and never opened as instructions (D38). The three fields the outbox already extracts stay where they are.

### 4.5 Kind

`kind` is one of `client`, `partner`, `seller`, `other`, worked out in this order: the operator's own choice; the `relates_to_operator` edge (`client` and `past_client` give client, `partner` gives partner, `vendor` gives seller); the triage `seller` flag; the request kind (`pitch_to_us` gives seller, `partner` gives partner, `buy` and `hire` give client); otherwise `other`. The operator changes it on the contact or in the library (`contacts.kind.set`, an ordinary confirmed operation, not protected). The rule is code, never a model.

## 5. Files destinations

### 5.1 The `files` capability

A new install-level capability `files`, separate from `storage` (proposed D130, part 2, and question 1). Its contract:

```ts
interface FilesAdapter {
  put(key: string, data: Uint8Array, meta: { contentType: string; sha256: string }): Promise<{ ref: string }>;
  head(key: string): Promise<{ size: number; sha256?: string; md5?: string } | undefined>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<'deleted' | 'absent' | { cannot: string }>;
  link?(key: string): Promise<string | undefined>;   // a link the operator can open, never shared by Cardea
  canDelete: boolean;
}
```

Keys use the package layout and the existing key grammar (`assertValidStorageKey`). `head` gives the destination's own checksum where it has one (S3 and GCS give MD5 or CRC, Drive gives MD5, SFTP and folders are read back and hashed), so "arrived" means the destination says it has the same bytes. `delete` returns `cannot` with a reason when the destination refuses; the ledger keeps that and the library and the forget report name it.

Settings: `files.recordings`, `files.transcripts`, `files.notes`, `files.one_pagers`, each an adapter instance id or `here` (the default). Choosing or changing one is approval-required (D41, changing adapters), approvable in the browser (D110); its keys are entered once and never read back. `files.delete_local.<kind>` (off by default) is a protected setting.

### 5.2 Adapters

| Adapter | Where | Notes |
|---|---|---|
| `files.local` | This machine (`<home>/library/`) | The default and the place every package is written first. |
| `files.folder` | Another folder this machine can write (a mounted drive or share) | Mirrors `storage.folder`'s ownership check, so two installs never write one folder. |
| `files.sftp` | The operator's own server | Key-based SSH; the host key is pinned in the wizard. |
| `files.s3` | Any S3-compatible bucket (AWS, Backblaze B2, Cloudflare R2, MinIO, Wasabi) | Path-style option for MinIO; a bucket policy check in `doctor` warns when the bucket is public. |
| `files.gcs` | A Google Cloud Storage bucket | Service account key with `storage.objects.*` on that bucket only; same public-bucket warning. |
| `files.gdrive` | Google Drive | OAuth with the `drive.file` scope only: Cardea sees and changes only files it made. It makes a `Cardea library` folder and the package folders inside it. |

Every adapter passes one conformance suite (`test/conformance/files.suite.ts`): put and head agree on size and checksum; a key with every allowed character round-trips; a missing key is `undefined`; delete is idempotent; a refused delete is `cannot`, never a throw; a partial upload never reads as arrived; concurrent puts of different keys do not mix. S3 runs against a local fake (an in-process S3 server in the test), GCS and Drive against recorded HTTP fixtures, SFTP against an in-process server; none needs a real account to pass. The real accounts are live checks (`docs/live-checks.yaml`, `not_run`).

### 5.3 `video`, a contract only

`video` is an adapter kind for fast playback and sharing of recordings (transcoding, a streaming link, an expiring share). This epic writes its contract in `docs/adapters.md` (put a recording with its timed captions, get a playback link and a share link with an expiry, delete) and lists it in `adapters/planned.ts` as planned. No adapter is built here; the hosted product builds the first one (D8).

## 6. The copy ledger

A new table per install (`library_files`): conversation id, kind of file, destination instance, key, size, sha256, state (`waiting`, `copying`, `arrived`, `failed`, `deleted`, `cannot_delete`), tries, next try, last error (a short code and message, never file content), arrived at, local copy deleted at.

- A copy worker runs in the service, one file at a time per destination, after the package is written and on start. Waits between tries grow from 1 minute to 6 hours; after 10 failures the file stays `failed` and the library shows it with a "Try again" button (`library.retry`).
- "Arrived" is set only after `head` shows the same size and checksum.
- With `files.delete_local.<kind>` on, the local file is deleted only when the copy is `arrived`. The library then plays and opens the file from the destination (or says it is only there).
- Changing a destination does not move old files; the library offers "Copy older files too" (`library.copy_older`), which queues them.

## 7. The Library screen and its operations

`library.list` (filters: kind, receptionist, date range, score range, has recording, has one-pager, copy state; text search over person, company, notes and the operator's own notes; paging) and `library.show` (one conversation: the package, each file with where it is and its state, links to the call detail). Both read-only, on the CLI, API and MCP (D27), scope `read_sensitive` for notes and transcript text, which come back in the `untrusted` field. `library.retry`, `library.copy_older` and `contacts.kind.set` mutate and are confirmed. Search runs on SQLite FTS over the fields above, kept per install; nothing is sent to a model.

The screen (`apps/operator-ui/src/screens/Library.tsx`) is one list for calls and meetings with person, company, kind, date, score and a short line of the notes; filters as chips; the detail reuses `CallDetail`'s player and timed transcript, and adds the one-pager (shown as a download and, for PDF, in the browser's own viewer in a sandboxed frame), the notes, the score and a "Where it is" panel. It works on a phone and a desktop like every screen. Calls and Meetings stay where they are; the library is the long view, they are today's.

## 8. Deleting

- **Forget this person** (`data-handling/erase.ts`) deletes the person's packages here and through the ledger on every destination. A destination that cannot delete, or is unreachable, is named in the report with the keys: "Delete these files in Google Drive: Cardea library/2026/12/... ". The ledger keeps a tombstone (no names, only keys) so a later retry of the delete can finish it.
- **Retention**: each kind of file follows the receptionist's existing periods (`retention.transcripts_days` for transcripts and notes, `retention.recordings_days` for recordings, `meetings.keep_days` for meetings); a destination copy is deleted with the local one. A setting per destination, `files.<kind>.keep_remote` (off), lets the operator keep remote copies longer on purpose; the retention dry run then lists them as kept by that setting.
- **Objection**: section 4.3.
- `storage` backups (restic, folder) are database snapshots and stay as documented: forgetting a person still names them (`NOTES.backups`).

## 9. Stories

| Id | Title | Depends on |
|---|---|---|
| s25-files-contract | The `files` capability, settings per kind, `files.local` and `files.folder`, the conformance suite, wizard and settings entries (approval-required) | none |
| s25-layout-and-ledger | Package writer and names, `library_files` and the copy worker, checksums, retries, delete-local-after-match | s25-files-contract |
| s25-recording-files | Fetch the carrier recording after the call where announced and allowed, `recording.carrier_copy`, an objection deletes everywhere | s25-layout-and-ledger |
| s25-documents | `transcript.txt`, `transcript.vtt`, `notes.md`, the one-pager kept as a document | s25-layout-and-ledger |
| s25-kind | Kind from what is known, `contacts.kind.set` | none |
| s25-library-ops | `library.list`, `library.show`, `library.retry`, `library.copy_older` on every surface; FTS search | s25-layout-and-ledger, s25-kind |
| s25-library-screen | The Library screen and its detail, phone and desktop | s25-library-ops, s25-recording-files, s25-documents |
| s25-forget-and-retention | Forget, retention and objection through the ledger; tombstones; the report names what a person must delete | s25-layout-and-ledger |
| s25-contact-link | The contact card links to its folders; the Rolodex proposal carries the folder link where connected | s25-library-ops |
| s25-s3 | `files.s3` | s25-files-contract |
| s25-gcs | `files.gcs` | s25-files-contract |
| s25-drive | `files.gdrive` with `drive.file` | s25-files-contract; question 6 |
| s25-server | `files.sftp` | s25-files-contract |
| s25-video-contract | The `video` contract in `docs/adapters.md` and a planned entry | s25-files-contract |
| s25-proof | The done-when walk on a test home (epic.yaml) | all of the library and deleting tracks, s25-s3, s25-contact-link |

Critical path: s25-files-contract, s25-layout-and-ledger, s25-recording-files, s25-library-ops, s25-library-screen, s25-forget-and-retention, s25-proof. The cloud adapters run alongside once the contract is merged.

## 10. Decisions for the operator

**Proposed D130 — The library keeps every conversation as a readable package here, and copies each kind of file where the operator chooses.** (1) A recorded call's audio is fetched from the carrier after the call and kept as a file in the conversation's package; this changes the line in `docs/recording.md` that no audio is stored by Cardea. Whether the carrier's copy is then deleted is a setting, `keep` by default. (2) Recordings, transcripts, notes and one-pagers each have one `files` destination, `here` by default; choosing one is approval-required (D41, D110). `files` is a new capability next to `storage`, which stays the database backup. (3) A copy counts as arrived only when the destination's checksum matches, and the local copy is deleted only after that and only with the operator's setting on. (4) An objection to recording deletes the whole recording of that conversation everywhere; the transcript up to the objection is kept. (5) Forget and retention delete every copy that can be deleted and name those that cannot. (6) Google Drive uses `drive.file` only. (7) `video` is a documented adapter kind with no adapter here (D8).

Open questions (the plan is built on the recommended answers until told otherwise):

1. **A new `files` capability, or more of `storage`.** Recommended: new `files`, because `storage` is one adapter for the whole install and holds database snapshots, while the library needs one destination per kind of file and a per-file record. Alternative: give `storage` categories and a ledger; fewer names, but restic snapshots do not fit "this file arrived" or "delete this file".
2. **Fetching recordings into the install.** Recommended: yes, as section 4.2, with the carrier's copy kept by default. Alternative: keep audio at the carrier and copy it straight to the destination; then the library has no recording when the carrier is gone.
3. **What an objection removes.** Recommended: the whole recording, everywhere; the transcript up to the objection stays. Alternative: only the audio after the objection (today's behaviour), which the ticket rules out.
4. **Names in folder names.** Folder names on a cloud destination carry the person's and company's names (the ticket's layout). Recommended: yes, as asked, with a setting `files.names_in_paths` (on) that switches to `<date> <short id>` for operators who do not want names in a bucket listing.
5. **Delete-local default.** Recommended: off for every kind. Alternative: on for recordings, the biggest files.
6. **Whose Google OAuth client Drive uses.** Cardea has no server and no Google project of its own here (D8, D9). Recommended: the wizard walks the operator through making their own OAuth client (D45), as `calendar.google` already does with its own `clientId`. Alternative: a Cardea-registered client, which needs Google's app verification and a project someone owns.
7. **Score shown for meetings.** Meetings are scored only when s21/D106 scoring ran. Recommended: show the score where it exists and a dash otherwise; no new scoring here.

## 11. Grill (round 1, by the author)

| # | Challenge | Answer in the plan |
|---|---|---|
| G1 | Fetching audio into the install makes Cardea hold recordings it did not hold before; more to protect and to forget. | It is what the ticket asks; the package lives in the install's home with the same file modes as exports (0600, 0700); forget, retention and objection all go through one ledger; D130 (1) says it plainly and changes `docs/recording.md`. |
| G2 | A destination copy outlives the local one and retention never reaches it. | Retention deletes destination copies with the local one unless `files.<kind>.keep_remote` is on, and the dry run lists what that setting keeps. |
| G3 | A contact renamed after the call: the folder name is stale, or files move and links break. | The name is fixed when the package is written; the ledger maps conversation to key; `about.json` holds the current names; links come from the ledger, never from guessing a path. |
| G4 | A caller's name or company is hostile (`../../`, very long, control characters, a name that looks like a command). | Names are reduced to a fixed character set and length before they become a key, and the key grammar refuses the rest; files are written as text, never rendered as HTML (D38). A test plants each case. |
| G5 | A public bucket leaks every recording. | `doctor` checks the bucket's public access for S3 and GCS and fails the setup when it is public; Drive files stay private to the operator's account; Cardea never makes a share link (`link` is for the operator only). |
| G6 | A destination that lies about the checksum, or a partial upload. | Arrived means `head` matched size and checksum; SFTP and folders are read back and hashed; a test adapter that truncates is in the conformance suite. Local is deleted only after that. |
| G7 | Forgetting a person while a copy is in flight. | Forget cancels queued copies for that person first, then deletes; a copy that finishes after is deleted on its arrival by the tombstone. |
| G8 | An MCP client reads every transcript through `library.list`. | Text comes back only with `read_sensitive` and in the `untrusted` field; `cardea mcp` is read-only and needs the scope like any other read (D41). |
| G9 | Two installs pointed at one bucket or folder. | The adapter writes an ownership marker on first use, as `storage.folder` does, and refuses a destination another install owns (D10). |
| G10 | Drive's `drive.file` cannot see a folder the operator made by hand, so the operator cannot choose where in Drive. | Cardea makes its own `Cardea library` folder; the operator may move it in Drive and Cardea keeps the folder id. Written down as a limit of the narrow permission. |
| G11 | D27 parity. | Every library and files operation is in the registry and on all three surfaces; choosing a destination is approval-required, so API and MCP only create a pending approval. |
