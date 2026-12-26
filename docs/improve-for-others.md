# Improve for others

Status: **built (PANT-3499, s23-setting-and-approval; PANT-3500, s23-export).** A real share from a real install is not proven live yet (`docs/live-checks.yaml`, `share-approve-real-install`), nor is a real filing on GitHub (`share-export-real-github`).

Improve for others lets an install share what its scored calls taught, so Cardea gets better for everybody. It is the install-wide setting `share.improve_for_others`, off on a new install. The plan is `.pHive/epics/cardea-s23-improve-for-others/docs/plan.md`, sections 4.1 to 4.3.

## What can leave

Four kinds of general lesson only:

- `rule_wording`: a reworded sentence of the fixed rules;
- `question_pattern`: a general wording of a screening question;
- `style_note`: a style note;
- `scoring_correction`: a scoring correction for one measure of the call scorecard.

Each carries scores, counts and versions as numbers, and a random share id made fresh for each share. A lesson is a general sentence that the judge model restated from a change the improvement loop kept ([scorecard.md](scorecard.md#improve-a-call)), never the change itself.

## What never leaves

A transcript or any part of one, a name, a phone number, an email address, a company or brand name, a calendar or booking title, a memory or knowledge entry, persona text, an install id, a receptionist, a call id or time, a key or an address. Code checks every lesson against everything this install keeps (its private index) and refuses what holds any of it. A refusal names the layer, the field and the rule, never the text.

## Cardea sends nothing itself

Cardea sends nothing itself. Switching the setting on only lets Cardea prepare shares. Nothing leaves until a person reads a share, approves it, and files it themselves from their own browser.

Your GitHub account is visible on what you file, and a filed lesson is public under the MIT licence of the Cardea repository. A person merges a lesson change into Cardea; nothing filed changes Cardea by itself.

## Switching it on and off

- **On is protected (D41).** At the CLI, `cardea share set on` shows the help below and a person types yes at a terminal; a script with `--yes` is refused. Over the API with a token, over MCP and from the setup chat, `share.set` only creates a pending approval, which a person approves with `cardea approve <id>` (the code typed back) or with one click in a signed-in browser ([browser-approvals.md](browser-approvals.md)).
- **Off takes effect at once**, with a confirmation a script can give (`cardea share set off --yes`): every share not approved is deleted and Cardea prepares no new ones. Approved shares stay, so their hash stays in the audit.

## Each share is approved after reading its exact text

- `cardea share prepare <slug>` (only while on) restates the receptionist's kept changes as lessons within its `improve.budget_cents`, gathers them into files of at most 5, checks each file against the install, and keeps what passes as waiting shares. A file that is refused is tried again one lesson per file; a lesson still refused is counted and stored nowhere.
- `cardea share list` and the app's Settings, Improve for others, show each waiting share: the full file exactly as it will be written, byte for byte, in a monospaced block, its hash and its kinds, under one line in plain words: "This text will be public on GitHub under your own account. It holds no name, number or words from your calls; Cardea checked it against everything this install keeps."
- `cardea share approve <id>` shows that line and the full file, then a person types yes at a terminal; a script is refused. The API, MCP and the browser pass the hash they were shown and only create a pending approval that names the share and its hash. The approval applies only if the stored bytes still have that hash. One call approves one share: there is no approve-all. In the browser each share has its own Approve.
- `cardea share edit <id> --lesson <n> --text "..."` rewords one lesson. The whole file is checked again; a passing edit stores new bytes and a new hash and puts the share back to waiting, so it needs its own approval, even when it had been approved.
- `cardea share drop <id>` deletes the file. The row keeps only the changes it came from, so they are not prepared again.

Every share operation is install-wide: a token limited to some receptionists is refused. Every change is written to `share_audit` with the share id, the kinds, the hash of the bytes and the surface. The audit holds no lesson text.

## Exporting an approved share

An approved share leaves as a file and a prefilled link. Cardea makes no network call and holds no GitHub credential. A person opens the link in their own browser, signed in to their own GitHub account, reads the form and submits it.

- `cardea share export <id>` writes the exact bytes a person approved as `lesson-<share id>.yaml` into the `exports` folder of the instance home, or at the CLI into the folder given with `--to <folder>`. Over the API, MCP and the browser the file goes only into the `exports` folder. It never writes over a file that exists.
- Export runs only while the setting is on, for an approved share whose stored bytes still have the approved hash, and only if the check passes again against everything the install keeps now. A refusal names the lesson, the layer, the field and the rule, never the text; nothing is written.
- The link opens the `lesson` issue form of the repository address with the label `lesson`, the title `Lesson <share id>` and the file as the form's field, byte for byte. A link longer than 8000 characters falls back to links of at most 2 lessons, then 1, each its own lesson file with the same share id and only approved lessons. The 8000 limit is not checked against GitHub yet.
- The repository address has no default. Until a person sets one, Export writes the file and makes no link, and says to set it. `cardea share repository <owner/name>` sets it: at the CLI a person confirms it at a terminal and a script is refused; over the API, MCP and the setup chat `share.repository` only creates a pending approval naming the address, which a person approves with `cardea approve <id>` or with one click in a signed-in browser. `cardea share repository --clear` removes it at once.
- The app's Settings, Improve for others, has the address field and an Export for each approved share, which shows the link (it opens in a new tab with no opener) and a download of the file.

Every export and every address change is written to `share_audit`: an export with the share id, the kinds, the hash and the surface; an address change with the surface only. The audit holds no lesson text, folder or address.

## The help shown before switching on

The same words are the help of the setting, in `cardea share list`, `cardea share set on`, the approval and the app:

- Improve for others lets this install share what its scored calls taught, so Cardea gets better for everybody.
- What can leave: four kinds of general lesson only. A reworded sentence of the fixed rules, a general wording of a screening question, a style note, and a scoring correction for one measure of the call scorecard. Each carries scores, counts and versions as numbers, and a random share id made fresh for each share.
- What never leaves: a transcript or any part of one, a name, a phone number, an email address, a company or brand name, a calendar or booking title, a memory or knowledge entry, persona text, an install id, a receptionist, a call id or time, a key or an address. Code checks every lesson against everything this install keeps and refuses what holds any of it.
- Cardea sends nothing itself. Nothing leaves until you read a share, approve it, and file it yourself from your own browser.
- Your GitHub account is visible on what you file, and a filed lesson is public under the MIT licence of the Cardea repository.
- Switching this off deletes every share not approved, and Cardea prepares no new ones.

## What this does not protect against

A person can still approve a bad share. The check runs first, the person reads the exact bytes, and the last step is their own browser on GitHub. The share tables are left out of the private index, so a share's own text never refuses it when it is checked again after an edit; a share holds only checked text.
