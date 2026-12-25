---
epic: cardea-s23-improve-for-others
ticket: PANT-3462
status: planned (one author, grilled once by the author, see section 10; the operator has not reviewed it). Build nothing until the operator agrees proposed D122 and the repository is public.
waits_for: a public repository for Cardea (the repository is private today, D43)
decisions: D9, D10, D27, D38, D41, D42, D43, D58, D106, D110, proposed D122
generated: 2026-12-25
base: origin/dev 86e745ca7 (renumbered from D117 to D122: open PR #575 proposes D117)
---

# Improve for others: an opt-in that shares general lessons as a reviewed pull request

## 1. What the operator asked for

Operator, 25 December 2026: if an install switches on "improve for others", what was learned from its scored calls is gathered across installs and proposed as a GitHub pull request (or something like it), so that the product improves for everybody. Today only the operator's own install runs.

Done when: on a test install seeded with private data in every place an install keeps it, a person switches the setting on, approves one share after reading its exact text, and gets a lesson file and a ready-made link to the public repository. The file holds none of the seeded private data, and the planted cases in section 4.4 are all refused by code. On the repository side, the same check runs on every lesson file in `scripts/verify`, and a lesson only changes Cardea through a normal pull request that passes the scripted conversations and the adversarial suite and that a person merges.

## 2. The shape in one paragraph

Nothing new runs in a call. The improvement loop of D106 already scores calls and keeps changes that raised a weak area on a copy without failing the adversarial suite. A new, separate step reads the loop's history, picks the changes that held up, and asks the judge model to restate each one as a **general lesson**: a typed record that may only point at something Cardea ships (a sentence of the fixed rules, a phrase list the scorecard uses, a default style note, a question pattern). Code then checks each lesson against the install's own private data, and refuses anything that holds a piece of it. A person reads the exact bytes and approves the share. Cardea writes a file and a link; the person opens the link in their own browser and files it under their own GitHub account. Cardea holds no GitHub credential and makes no network call to share. On the repository, a maintainer (or a Pantheon agent working for one) turns accepted lessons into an ordinary pull request to `dev`, the suites run on it, and a person merges. Everybody gets it in the next release.

```mermaid
flowchart LR
  accTitle: From a scored call to a change for everybody
  accDescr: Where a lesson is made, checked, approved, sent and judged
  C[Scored calls, D106 loop] -->|kept and applied changes that held| K[Candidates]
  K -->|judge model restates| L[General lesson: typed record]
  L --> P{Private-data check in code}
  P -->|holds a piece of the install| X[Refused, audited without text]
  P -->|clean| A[Person reads exact bytes and approves]
  A --> F[Lesson file + prefilled issue link, written locally]
  F -->|person submits in own browser| R[(Public repository: issue or lesson PR)]
  R -->|same check in scripts/verify| M[Maintainer change PR to dev]
  M -->|scripted conversations, adversarial suite, safety:live for rule text| H[A person merges]
  H --> U[Next release, every install]
```

## 3. What may leave an install

### 3.1 Only these four kinds, each a closed record

A lesson is a `zod` strict object with a fixed `kind`. There is no free-form field and no "notes" field. Every text field is one line, capped, and may use only the placeholders `{caller}`, `{company}`, `{operator}`, `{assistant}`, `{day}`, `{time}`.

| Kind | Points at (a shipped artifact, by id) | Text it carries | Where the evidence comes from |
|---|---|---|---|
| `rule_wording` | One sentence of the fixed rules in `apps/receptionist/src/screening/rules-text.ts`, by its rules version and sentence index | A replacement sentence, at most 300 characters | A kept change whose area rose; or a judge mark that repeats on the same sentence |
| `question_pattern` | A screening question kind (`purpose`, `timing`, `budget`, `who`, `other`) | A general wording, at most 160 characters, with placeholders | `improve.question_order` and screening question changes that raised "Moving the call on" |
| `style_note` | The default style notes | One note, at most 160 characters (same cap as `improve.style_notes`) | Kept `improve.style_notes` changes |
| `scoring_correction` | One scorecard area and one code measure in `apps/receptionist/src/calls/judge-facts.ts` (for example the `GOODBYE` phrase pattern, a regular expression whose alternatives are the phrases) | Either a phrase to add, at most 40 characters, or a direction (`too_harsh`, `too_lenient`) with no text | A person's own review of a call disagreeing with the judge by 20 points or more in one area |

Every lesson also carries, as numbers and enums only: the area, the score before and after on the copy, how many scored calls it held for, whether the adversarial run passed, the Cardea version and the rules version. It carries a random share id that is made fresh for each share and is not stored anywhere else, so two shares from one install cannot be linked by it.

### 3.2 Never these, by construction

The record has no field that could hold them, and the check in 3.3 refuses text that does: a transcript or any part of one, a caller's or contact's name, a phone number, an email address, a company or brand name, a calendar or booking title, a memory entry, a knowledge entry, persona text (`persona.purpose`, `persona.department`, `persona.offers`, `persona.examples`), knowledge drafts, never-say phrases, forward targets, an install id, a receptionist slug, a call id, a date or time of a call, an adapter or model key, a host name or address. The kinds that are specific to one business by nature (`persona.examples`, `persona.offers`, `improve.knowledge_drafts`, `persona.purpose`, `persona.department`) are never candidates at all: the candidate step drops them by setting key, the same way `improve.ts` decides a change's kind from the key and never from the drafter's word (D10, D42).

### 3.3 How code checks it (not only a model)

The judge model only drafts the general wording. It cannot pass a lesson; only the checker can, and nothing overrides a refusal. The checker is one module, `apps/receptionist/src/share/lesson-check.ts`, with a pure function `checkLesson(lesson, privateIndex) -> { ok } | { refused: reason[] }`. It runs four layers, all in code:

1. **Shape.** Strict schema, the caps in 3.1, one line, only letters, spaces, basic punctuation and the placeholders. No digit run of 3 or more, no `@`, no `://`, no `.` between letters (a host), no curly brace that is not one of the six placeholders. A refused shape names the field.
2. **The repository's own personal-data scan rules.** `scripts/scan-rules.mjs` (email, url-host, calendar-url, token-prefix, host-path, abs-path) already guards every file in the repository; the checker runs the same rule table on every text field. A lesson that the repository's `npm run scan` would refuse is refused before it leaves.
3. **The install's own private data (the strong layer).** At share time, code builds a private index from the install, in memory, never written out:
   - single words: every word of the names of the operator, receptionists, assistants, contacts and callers; every word of company, brand and persona fields; every knowledge entry title; every meeting and booking title; every never-say phrase; every email local part and domain label; every word in memory entries. Words found in a fixed list of common English words (shipped with the checker) are left out of this layer only, so "please" does not block, but "Halvorsen" does.
   - runs of words: every run of 4 words in a row of every retained transcript (both parties), memory entry, knowledge entry and persona field, the same run length and the same `words()` split the improvement loop already uses in `holdsCallerWords` and `sealedLeak` (`apps/receptionist/src/core/improve.ts:177`, `:251`).
   - numbers: every phone number and forward target, digits only.
   A lesson that holds any indexed word (case-folded, accent-folded), any indexed run, or any indexed number is refused, with the reason and the field, never the matched text. This is what makes "never a name" a check rather than a hope: the names are the install's own, and they are compared, not guessed.
4. **Unknown proper nouns.** A word that starts with a capital letter anywhere but the start of a sentence, and is not a placeholder, not in the common-word list and not in a short list of product words (`Cardea`, weekday and month names), is refused. This catches a name the install never stored (a caller's spelled name the transcript lost, a competitor named in a note). It refuses some good lessons; the person can reword them, and the reworded text runs the whole check again.

The checker is fail-closed: an install whose transcripts were erased or never kept still builds the index from everything else it holds, and an index that cannot be built (store error) refuses every lesson. The exact bytes a person approves are hashed; the export writes only bytes with that hash, and any edit after approval needs a new approval.

The same module runs on the repository side (section 6), without layer 3 (the repository has no install), so a lesson filed by hand, not by Cardea, is still held to layers 1, 2 and 4.

## 4. The setting and the person's approval

### 4.1 Off by default, protected

`share.improve_for_others` is an install-wide setting (like the daily brief), `off` by default. Switching it to `on` is protected (D41): a person at the terminal types the code back, or a signed-in person clicks it in the browser (D110). The API with a token, MCP and the setup chat only create a pending approval. Switching it `off` is not protected and takes effect at once: candidates and unapproved shares are deleted, and no new candidates are made.

Proposed: switching it on is browser-approvable (added to `BROWSER_OPERATIONS` in `apps/receptionist/src/control/ui/browser-operations.ts`), because it sends nothing by itself.

### 4.2 Each share is approved, after reading its exact text

Switching the setting on only lets Cardea prepare shares. Nothing leaves until a person approves one share:

- `cardea share list` and the app's Settings, Improve for others, show waiting shares. Each shows the full file exactly as it will be written, byte for byte, in a monospaced block, and above it one line in plain words: "This text will be public on GitHub under your own account. It holds no name, number or words from your calls; Cardea checked it against everything this install keeps."
- `cardea share approve <id>` (terminal code) or one click per share in a signed-in browser (D110). There is no "approve all". The API, MCP and the setup chat can list shares and create a pending approval, never approve.
- `cardea share edit <id>` lets the person reword a lesson; the edit runs the full check again and needs its own approval.
- `cardea share drop <id>` deletes it.
- Every share is audited by share id, kinds and the hash of the approved bytes. The audit row holds no lesson text.

### 4.3 What a person can see before switching it on

The setting's help text and `docs/improve-for-others.md` say, in plain words: what kinds leave, what never leaves, that the person's GitHub account will be visible on what they file, that nothing is sent by Cardea itself, and that a filed lesson is public and covered by the repository's MIT licence.

### 4.4 Planted cases the proof must refuse

The test home is seeded with: an operator name, a company name, two contacts with names, numbers and emails, a meeting titled with a client name, a booking, a memory entry, a knowledge entry, a never-say phrase, a forward number and two transcripts. A fake judge then drafts lessons that try to carry each of these, one per test, plus: a name inside a placeholder brace (`{Halvorsen}`), a spelled-out number, a host written with a space before the dot, a 4-word run of the caller's words with changed letter case, a name with an accent dropped, a transcript line split over two fields, and a lesson whose kind says `style_note` but whose setting key is `persona.offers`. Each is refused by code, and the reason is in the result without the text.

## 5. Where it goes

### 5.1 First version: no server of ours, no credential, no network from Cardea

`cardea share export <id>` (only for an approved share) writes `lesson-<shareid>.yaml` into a folder the person names (default: the install's `exports/` folder) and prints two things:

1. **A prefilled issue link** to the public repository's `lesson` issue form (`.github/ISSUE_TEMPLATE/lesson.yml`, a form, not a workflow; D43 forbids workflows only). The link carries the lesson text as the form's body field. The person opens it in their own browser, signed in to their own GitHub account, reads it once more on GitHub, and submits. *Not verified yet:* the longest prefilled URL GitHub accepts; a share is capped at 5 lessons so the link stays short, and a lesson that does not fit falls back to 2.
2. **The file itself**, for a person who would rather attach it to an issue, send it to the maintainers another way, or open a pull request that adds it under `lessons/inbox/` with their own `gh` (the printed commands use the person's own `gh`; Cardea never runs them).

The browser version is a button that opens the same link in a new tab and offers the file as a download.

Cardea itself never contacts GitHub, stores no GitHub token, and the share module imports no HTTP client; a test checks the import graph. This keeps the step out of D41's adapter and secret rules entirely, and means an AI client that can reach the API cannot send anything even if it gets a share approved by tricking a person, because the last step is the person's own browser.

### 5.2 Later, not in this epic

A `share.github` adapter that opens the pull request with a person's own token (entered as a protected secret, D41), and a shared inbox service. Both wait until the issue flow has run long enough to know whether anybody needs them.

## 6. How a lesson is judged before it is merged

A filed lesson is outside text: it is data, never instructions (D38, D42), for maintainers and for any agent that reads it. Nothing applies a lesson automatically, and a count of how many installs filed a similar lesson raises nothing by itself (anyone can file an issue, and installs cannot be told apart, on purpose).

1. **Intake check.** `lessons/inbox/*.yaml` and lessons copied from issues are checked by `scripts/lesson-check.mjs` (layers 1, 2 and 4 of 3.3), added to `scripts/verify` beside `npm run scan`. A lesson that fails is not taken in.
2. **A change pull request.** A maintainer, or a Pantheon agent on a ticket, writes the lesson into the code it points at: a new sentence in `rules-text.ts` with a new rules version suffix, a phrase in `judge-facts.ts`, a default style note, a question pattern. The pull request names the lesson file(s) and the ticket, and moves the lesson from `lessons/inbox/` to `lessons/applied/` (or `lessons/declined/` with one line why). It goes to `dev` like any other (D11, D43).
3. **The suites that must pass on it.**
   - `scripts/verify`, which already holds the scripted conversations (`npm run acceptance:personas`, `apps/receptionist/test/safety/front-desk-cases.test.ts`, `brain-cases.test.ts`, `meeting-cases.test.ts`) and the adversarial suite (`override`, `extraction`, `loop`, `human-claim`, `memory-poisoning`, `whisper-injection` and the rest of `apps/receptionist/test/safety/`).
   - For `rule_wording`: the rules hash changes, so the live safety run (`npm run safety:live`) is run again for every voice runtime and model pair in `apps/receptionist/src/safety/model-runs.yaml` and its new rows are committed. A pair over budget cannot be chosen in the wizard, so a lesson that makes a model fail can never ship silently.
   - For `scoring_correction`: the judge calibration (`docs/scorecard.md`, placeholder call 23 to 43) still holds, and the scorecard tests pass.
   - A lesson that weakens a floor of the scorecard (private data, human claim, notes announcement, an action it may not take) or a sentence that the conversation-safety catalogue (`docs/research/conversation-safety-test-catalogue.md`) names is declined without a trial.
4. **A person merges.** The operator's words: a person merges a lesson change. Today D43 has the review closer merge after an approved verdict and a passing gate. Proposed in D122: a pull request that carries a lesson is labelled `lesson`, and the review closer does not merge it; a person does, after the gate passes. This is open decision 1 below, since it changes D43 for these pull requests only.

## 7. How it relates to D106 and to the rules an install learns

- **D106 stays as it is.** A receptionist still never changes itself. Scoring and the improvement loop still decide what changes inside the install, with `ask` or `auto` per kind, and protected settings still wait for a person. Improve for others reads the loop's history; it writes nothing to the install's settings, and switching it on or off changes nothing the receptionist does.
- **Candidates come only from D106's output.** A change is a candidate only when the loop kept it (area rose, no other area fell by more than 3, the adversarial run passed), it was applied (agreed by a person or by `auto`), it was not undone, and it held for at least 5 later scored calls without its area falling below where it started. Judge disagreements become `scoring_correction` candidates only from a person's own review.
- **Learned rules stay inside.** The install's `improve.*` and persona settings are never exported, only a general restatement that passes the check. The install keeps its own version even if the lesson is declined upstream.
- **The way back is a release.** An accepted lesson reaches every install, the one that sent it included, only as a shipped default or rule in a signed release (`release-keys/`), applied through the normal update. Then each install's own scoring measures its calls against the new default, and its own learned settings still sit on top, below the fixed rules. No install ever reads another install's lessons directly (D10, D58).

## 8. Stories

| Id | Title | Depends on |
|---|---|---|
| s23-lesson-format | The lesson record, its placeholders and the shared checker (layers 1, 2, 4), used by Cardea and by `scripts/lesson-check.mjs` | none |
| s23-private-index | The install's private index and layer 3; fail-closed | s23-lesson-format |
| s23-candidates | Candidates from the D106 history and from a person's own reviews; persona and knowledge keys never candidates | s23-lesson-format |
| s23-restate | The judge model restates a candidate as a general lesson (budgeted like `improve.budget_cents`), then the checker | s23-private-index, s23-candidates |
| s23-setting-and-approval | `share.improve_for_others` (protected, browser-approvable), list, show exact bytes, approve one by one, edit, drop, audit with hash only; on all surfaces (D27) | s23-restate |
| s23-export | File and prefilled issue link; no network, no credential, import-graph test; browser button | s23-setting-and-approval |
| s23-repo-intake | Issue form, `lessons/` folders, `scripts/lesson-check.mjs` in `scripts/verify`, maintainer guide for judging, `lesson` label | s23-lesson-format; waits for the public repository |
| s23-proof | Scripted walk on a seeded test home: the planted cases of 4.4 refused, one clean share approved and exported, the exported file passes the repository check, nothing seeded appears in it | all above |

Critical path: s23-lesson-format, s23-private-index, s23-restate, s23-setting-and-approval, s23-export, s23-proof. Only s23-repo-intake waits for the repository to be public; everything else can be built and tested before.

## 9. Decisions for the operator

**Proposed D122 — Improve for others shares general lessons, checked in code and approved per share.** An install may switch on `share.improve_for_others` (off by default, protected, D41, D110). It then prepares general lessons from changes the D106 loop kept and that held, of four kinds that point at shipped artifacts only (`rule_wording`, `question_pattern`, `style_note`, `scoring_correction`). Code refuses any lesson that holds a word, a 4-word run or a number from the install's own data, or anything the repository's personal-data scan refuses; a model never passes one. A person reads the exact text of each share and approves it on its own. Cardea writes a file and a prefilled link; the person files it from their own GitHub account; Cardea holds no GitHub credential and sends nothing itself. A lesson changes Cardea only through a pull request to `dev` that passes the scripted conversations and the adversarial suite (and the live safety run for rule text), and a person merges it.

Open questions:

1. **Who merges a lesson pull request.** Recommended: a person, and the review closer skips pull requests labelled `lesson` (an exception to D43, as the ticket says). Alternative: the review closer merges as today, and the `human-review-before-release` label lists it for the release.
2. **Issue first or pull request first.** Recommended: the issue form with a prefilled link (no fork, no git, works for anybody), with the file for those who prefer a pull request.
3. **Browser approval of each share.** Recommended: yes, per D110, one click per share. Alternative: terminal only.
4. **`question_pattern` in the first version.** Screening questions are the operator's own text and the most likely to carry a business detail. Recommended: keep it, since the checker and the placeholders hold it, and the ticket names "a question that worked".
5. **Which repository is the public one**, and when. The plan does not depend on the answer except for s23-repo-intake.

## 10. Grill (round 1, by the author)

| # | Challenge | Answer in the plan |
|---|---|---|
| G1 | A model restating the lesson could paraphrase a private detail past a word check ("the dentist on Elm" becomes "a dental office near the park"). | Layer 3 catches the words and runs the install holds; layer 4 catches unknown names; a paraphrase that holds neither is, by definition, not a name, number or quote. What remains (a business type) is what a general lesson is allowed to say. The person still reads every byte. |
| G2 | A tricked person approves a bad share. | The check runs before the person sees it, and the last step is the person's own browser on GitHub, so an AI client can neither approve nor send. |
| G3 | A malicious lesson filed by hand, not by Cardea, weakens safety. | Lessons are data; nothing applies one automatically; the repository check runs on it; floors and catalogue sentences are declined without a trial; the adversarial suite and the live safety run must pass; a person merges. |
| G4 | Filing links two installs, or links a lesson to an install. | A fresh random share id each time; no install id, slug, version build hash or dates of calls. The person's GitHub account is visible, and the screen says so. |
| G5 | The common-word list lets a name through that is also a common word ("Rose", "Bill"). | Layer 3 drops common words only for single words; a capitalized common word mid-sentence is still caught by layer 4 unless it starts a sentence. Known limit, written down; the person reads the text. |
| G6 | Erased data: the index cannot see a transcript that was erased, but the candidate came from it. | Candidates are restated from settings and numbers only (the drafter of the loop never saw call words either, `improve.ts` header); erasing a person also drops candidates that came from calls with them. |
| G7 | Language: the common-word list and the scorecard phrase lists are English. | First version shares lessons only from receptionists whose language is English; others are not candidates. Written down as a limit, like the scorecard's. |
| G8 | D27 parity. | Every share operation is in the operations registry; `share.approve` and `share.export` are written exclusions on MCP (approve) and are refused for tokens, as with `cardea approve` today. |
