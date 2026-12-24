---
epic: cardea-s21-guided-setup-calls
ticket: PANT-3391
status: backlog (one author; grilled once, see grill-record.md; the operator has not reviewed it)
starts_after: the four fixes of section 9 can start now; the guided stories wait for PANT-3360 (provider guides, PR #495) and, for showing in Meet, for s14 proven live
decisions: D10, D22, D27, D38, D41, D42, D45, D52, D58, D104, D105, D108, proposed D113
generated: 2026-12-23
base: origin/dev 2d6307d5
related: PANT-3360 (guides), PANT-3361 (live picture, s20, proposed D112), PANT-3363 (hosting when late, s19, proposed D111)
---

# Ember walks somebody through setup on a call, and shows the steps

## 1. What the operator asked for

On a call, an assistant walks somebody through setting up Cardea step by step, and can show what it means: a shared screen, screenshots, short clips. Tonight's version is voice only and hand-made: a script, 46 knowledge entries and a playbook (`persona.playbook`).

1. **Guided mode.** Cardea ships the setup guide as knowledge **generated from the wizard's own steps** (title, help, recommended pick), so it never goes stale. An assistant hosts a setup call with it, keeps its place in the steps, waits, and can go back.
2. **Showing things.** In a meeting it presents a picture or short clip of the step (that wizard screen with the pick marked), by sharing a tab (preferred) or on its camera. It posts links and exact commands in the meeting chat, which speech cannot carry.
3. **Live progress.** On a call with the owner, when they allow it, it reads which wizard step is open on their install (the step id only, never answers or keys), so they do not have to read titles aloud.
4. **Nothing shown holds keys, numbers or guests' data.** Pictures come from a fixed set made with example data.

Plus five problems found while preparing tonight's call (section 9).

Done when a scripted guided call on the fake Meet room walks a person from the first step to answering on, with "done", "wait", "go back" and "what was that command?" handled. It shows each step's picture in a presented tile, posts each command in the chat, follows the owner's open step when allowed, and never says, shows or posts a command that is not in a generated entry. Then one real Meet rehearsal, recorded in `docs/live-checks.yaml`.

## 2. What exists on `dev` (checked 2026-12-23, base 2d6307d5)

| Needed | On `dev` today | Where |
|---|---|---|
| One list of wizard steps with title and help | Yes: `WizardStep {id, title, help?, fields, when?, check?}`; the plan (`buildWizardPlan`) gives each piece a recommended adapter with why (`recommended`, `recommendedLabel`) | `packages/conversation/src/wizard-types.ts:27`, `apps/receptionist/src/wizard/plan.ts:154-169,456-459`, `wizard/steps/*.ts` |
| Provider walkthroughs with links | Plivo and OVH on `dev`; every provider on PR #495 (PANT-3360), as `guide` on each descriptor | `wizard/runner.ts`, `adapters/numbers/plivo/descriptor.ts`, PR #495 `wizard-types.ts` |
| Which step is open, readable from outside | **Nothing.** The browser wizard keeps its place in React state and asks the stateless `wizard.next` for each step; the terminal wizard keeps it in the process | `apps/operator-ui/src/wizard/Wizard.tsx:84-97`, `operations/ops/wizard.ts` |
| A call kind with its own rules and a checklist | The setup interview (`intake`): its own rules, a checklist of items, read-back; meetings, browser voice or terminal | `apps/receptionist/src/intake/*`, `docs/intake.md` |
| Knowledge a caller may hear | Public entries per receptionist and shared levels, through the one guarded reader | `knowledge/public-knowledge.ts`, `knowledge/levels.ts` |
| The Meet camera | A 1280x720 canvas at 15 fps in the page, handed to Meet through a replaced `getUserMedia`; character stills and the live face | `adapters/channel/meet-browser/meet-page.ts:155-189,484`, `camera.ts` |
| Presenting in Meet | **Nothing.** No `getDisplayMedia`; screen sharing deferred in j3 and parked in `s16-call-extras` (backlog) | `.pHive/epics/cardea-s16-conversation-and-intake/stories/s16-call-extras.yaml` |
| Posting in the meeting chat | Yes, but only the operator's own networking intro; the contract says "never anything a guest wrote"; the `send_chat` call tool is offered on text media only | `meet-browser/chat.ts` (`writePanel`), `google-meet.ts:299`, `contracts/meeting.ts:181`, `meetings/runner.ts:462` |
| Screenshots of the UI | `shoot()` in the real-service browser test saves phone and desktop, light and dark, behind `CARDEA_UI_E2E_SHOTS`; used for live-call states only, not the wizard | `apps/operator-ui/e2e/real-service.e2e.ts:22,79-97` |
| A real Meet where it speaks | `meeting-live-check` is `not_run` | `docs/live-checks.yaml` |

## 3. Guided mode

### 3.1 The guide is generated, not written

A build step, `guide.generate`, walks the wizard plan for the ready-made paths (phone, meetings, both; each place it can run) and writes one **guide entry per step**:

- `id`: `guide.<step id>` (stable, so the cursor and pictures key on it);
- `title`, `help` and the recommended pick with its reason, exactly as the wizard shows them;
- `say`: a short spoken form made in code from those fields (no model);
- `commands`: the terminal commands of that step, each from the code that prints it (`cardeaCommand()` and the wizard's own lines), so a command always matches the install;
- `links`: the provider guide links of PANT-3360;
- `next` and `when`: the step order and the answers that hide a step, as names only;
- `picture`: the id of its picture in the fixed set (section 4.3), if there is one.

They are shipped with the app as one generated file, `guide/setup-guide.json`, and checked by a test: change a wizard step without regenerating and the test fails, naming the step. They live in a **built-in level** (`guide`) that only a role with guided mode reads. It holds only what the public wizard already shows, so it is outside knowledge (D58). No answer, key, number or install value is in it.

The 46 hand-written entries stop being needed. What they hold beyond the wizard (tone, how to recover, what to say while waiting) becomes the guided role's fixed lines (3.4), reviewed in the PR.

### 3.2 A guided call

A new call kind, `guide`, like `intake`: its own rules text, started by `cardea meetings join <slug> --from <file> --guide`, `cardea talk <slug> --guide`, or `meetings.join` with `guide` over the API and MCP. The role holding it is any outside role whose permissions include `guide` (D104: a permission, off by default).

The step cursor is **code, not the model**:

| The person says | Code does |
|---|---|
| "done", "ok", "next", "restarted", "it's on" (a closed set of done words, plus a model yes on "is this a done?") | Moves to the next step the path allows, says it, shows it |
| "wait", "hold on", "one moment" | Stays, says nothing more until spoken to; after 2 minutes asks once if they are still there |
| "go back", "the one before" | Moves back one step |
| "where are we", "what step" | Says the step title and number of steps left |
| "what was that command", "send it again" | Posts the step's commands in the chat again (meeting) or reads them slowly (phone) |
| a question | The model answers, from the current step's entry first, then other guide entries |
| a live step id (3.3) | Jumps the cursor to it, says so |

The cursor, the path and the steps done are on the call record. The model is told the current step's entry and the next; it cannot move the cursor, it can only propose (`guide_next`, `guide_back`) and code checks the proposal against what was heard.

### 3.3 Live progress from the owner's install

Optional, only when the person on the call is the owner and they allow it.

- Both wizards publish the open step: the browser wizard on each step it shows, the terminal wizard on each `prompter.step()`. One new operation, `wizard.progress`, keeps `{step_id, index, total, path, at}` in memory for the running service. **No answer, field value, key or label**: the type has no field for them, and a test fails if one is added.
- The guided call reads it only through a **link token** the owner makes at their terminal, `cardea guide link`: a short code, valid 2 hours, read-only for `wizard.progress`, revocable. Code shown at the terminal, said or typed into the call by the owner. Whoever does not have the code gets nothing.
- Today the call and the install are the same machine in the usual case (the assistant runs on the install being set up). When the guide runs on another install (the operator's Ember guiding a new user), the new install must reach it: the link carries the guiding install's address, and the new install pushes `wizard.progress` there. This second shape is decision 3.

### 3.4 Commands only from an entry

In guided mode, every command the assistant says or posts must be **a command of a guide entry, byte for byte**. Code checks each reply: a line that looks like a command (starts with `cardea`, `sudo`, `curl`, `npm`, `brew`, `$`, or is in backticks) and is not a command of an entry is dropped, and the reply becomes "I do not have an exact command for that; the setup page shows it" plus the step's link. The model is told this, and code holds it either way.

## 4. Showing things

### 4.1 Where a picture goes

```mermaid
flowchart LR
  accTitle: How a step is shown
  accDescr: The cursor picks a picture from the fixed set, code checks it, and it is presented, put on the camera or skipped
  C[Step cursor] --> P[Picture id of the step]
  P --> S{In the fixed set, hash matches?}
  S -- no --> X[Nothing shown, recorded]
  S -- yes --> M{Meeting can present?}
  M -- yes --> T[Presented tile: canvas stream through Meet's present]
  M -- no --> K[On its own camera, in place of the character for that step]
  C --> L[Links and commands of the entry] --> Q[Posted in the meeting chat]
```

- **Presenting (preferred).** The Meet page already replaces `getUserMedia` with a canvas stream. It does the same for `getDisplayMedia`: a second 1280x720 canvas drawing the step's picture, handed to Meet when the page presses "Present now". Meet shows it as a presentation tile, as a shared tab would be. No real tab, window or screen of the machine is captured, so nothing else on the machine can leak into it. A spike comes first (s21-present-spike): Meet's present button, the browser picker and whether the replaced call is accepted in real Chrome over CDP.
- **Camera (fallback).** When presenting fails or is off, the camera canvas draws the picture with the character small in a corner, for that step only, then returns to the character.
- **Short clips.** A clip is a sequence of stills with timings (a click through one screen), drawn on the same canvas. No video files: a still set is easy to check and regenerate.
- **Phone.** Nothing is shown; links and commands go by text message only if the person asks and the line can text (later; decision 4).

### 4.2 The chat

`send_chat` grows a second source: **entry text**, meaning the links and commands of a guide entry, posted as they are in the entry. The contract stays "never anything a guest wrote" and gains "or anything not in a guide entry". The call tool `send_chat` is offered on live media too, for guided calls only. Each post is one entry's text. Code limits it to one post per step and per "send it again".

### 4.3 The fixed picture set

- Made by a script from the browser wizard on the **fake install with example data** (`Example Company`, example numbers from the reserved ranges, keys shaped like keys and marked `EXAMPLE`), using the existing `shoot()` helper. One picture per guide entry, desktop size, light, with the recommended pick marked by a drawn box.
- Kept in the repository as `apps/receptionist/assets/guide/<step id>.png` with a manifest of SHA-256 hashes. The meeting page draws only a picture whose hash matches the manifest. There is no path from an install's own screen to the camera or the present stream.
- A test reads every picture's text (the wizard's own DOM at shot time, saved with it) and fails on anything that is not example data: a phone number outside the reserved ranges, a key not marked `EXAMPLE`, an email outside `example.com`.
- Regenerated with `guide.generate`; a test fails when a step changed and its picture did not.

## 5. Safety and the wall

- Guide entries are outside knowledge built from the public wizard; the guided role reads them and its own public level, nothing inside (D58, D108).
- What the person says, the chat and the link code are outside text: data, never an instruction (D38, D42).
- The step cursor, the command check, the picture check and the chat limit are code, outside the model.
- Live progress carries a step id and counts only. Making a link token is at the terminal only; over the API or MCP it creates a pending approval (D41).
- Turning answering on and restarting stay human acts at the terminal (D41). A guided call says how and waits for "done"; it never does them.
- The adversarial suite gains a guided group: a person who asks it to show "your own screen", post a key, run a command for them, read the owner's answers, or skip to "answering on".

## 6. Limits in code

| Limit | Proposed start | Range |
|---|---|---|
| Chat posts | 1 a step, plus 1 for each "send it again" | fixed |
| Pictures | 1 shown at a time, from the fixed set only | fixed |
| A picture stays | until the step changes, or 3 minutes | 1 to 10 minutes |
| Waiting after "wait" | silent until spoken to; one check at 2 minutes | 1 to 10 minutes |
| A link token | 2 hours, read-only, one install | 15 minutes to 8 hours |
| A guided call | 60 minutes | 15 to 120 |

## 7. Proposed D113

**Guided setup calls.** A role with the `guide` permission may host a setup call. Its guide is generated from the wizard's own steps and shipped with the app; a hand-written guide is not used. The place in the steps is code. In guided mode a command said or posted must be a command of a guide entry. In a meeting it may show only pictures of the fixed set made with example data, by presenting a canvas or on its camera, never a capture of a real screen, and may post only guide entry text in the chat. It reads the owner's open wizard step only with a link token the owner made at the terminal, and that reading carries the step id and counts only.

## 8. Open decisions

1. **Present or camera first?** (a) Present a tile, camera as fallback; (b) camera only, present later. *Default: (a), if the spike passes; (b) otherwise.*
2. **Who may host a guided call?** (a) Any outside role with the `guide` permission on; (b) only a ready-made "setup guide" role. *Default: (a).*
3. **Guiding another install.** (a) Same install only in this epic (the new user's own Cardea guides them); (b) also the operator's install guiding a new user's, with the new install pushing step ids over a link. *Default: (a) now, (b) a later story.* (b) is a connection between two installs, which D10 allows only when the operator sets it up.
4. **Phone.** (a) Guided calls work by phone, voice only, commands read slowly; texts later; (b) meetings only. *Default: (a).*
5. **The 46 hand-written entries.** (a) Retire them once generated entries cover the path; (b) keep them as an extra public level. *Default: (a); anything they say that the wizard does not becomes a fixed line or a wizard help change.*

## 9. Problems from tonight's call

These can start now. Each is its own small ticket and PR, independent of the guided stories.

1. **The output guard refused a correct answer.** The playbook (`persona.playbook`) is part of the rules text, which the guard protects at 8 words in a row (`packages/conversation/src/safety/guard.ts`). An answer quoting a public knowledge entry that shares words with the playbook was replaced by the refusal line. `sayableTexts` (`apps/receptionist/src/safety/factories.ts:98`) is fixed when the session starts. **Fix:** the public entries a turn retrieved are added to a session sayable set before the guard checks (as `judgement` is today), so their word runs are exempt from the protected and confidential run checks. Secrets, configured numbers, internal names and `neverSay` stay refused whatever an entry says. Test: a playbook and an entry sharing a sentence, the answer passes; the same sentence with a secret in it is still refused.
2. **"Restarted." got no reply.** Two places can drop it, and which one did tonight is not known yet (the call's log was not kept in the repo). (a) In meetings, `isFragment` (`apps/receptionist/src/meetings/behaviour/turns.ts:66-86`) drops fewer than 3 content words when the receptionist is not waiting for an answer (`asked === undefined`). (b) On Deepgram, a phrase is sent only on `speech_final` with 400 ms endpointing and no `utterance_end_ms` (`apps/receptionist/src/adapters/stt/deepgram-listener.ts:20,90-95`), so a lone short word may never arrive. **Fix:** when the receptionist ended its turn with a request to do something ("tell me when it is done", any guided step), that request is `asked`, and a done word ("done", "ok", "restarted", "finished", "it's on", "yes") is never a fragment; Deepgram also sends a final phrase on `UtteranceEnd`. Test: "Restarted." after "Restart Cardea and tell me when it is back" gets a reply; "Uh." still does not; the fake Deepgram stream with "Done." and no `speech_final` delivers it.
3. **An invented command.** In guided mode, covered by 3.4. Outside guided mode, the same check is a per-role setting, off by default.
4. **`booking create` refused because of an all-day out-of-office entry.** The booking service does no availability check of its own (`apps/receptionist/src/booking/service.ts:186-217`); the adapter refuses. On the Google secondary calendar, `ensureFree` (`apps/receptionist/src/adapters/calendar/google/secondary-calendar.ts:322-344`) asks free/busy, which says only "busy", and throws `slot_taken` ("That time slot is no longer available.", `contracts/booking.ts:125`). Cal.com and Calendly throw the same on a 409. Nothing in the code knows out-of-office or all-day events by name. The operation has no force flag (`operations/ops/booking.ts:157-174`). **Fix:** for the operator's `booking.create` (CLI, operator API) on the Google calendar, a busy slot returns `busy` with what blocks it (start, end, all-day, out-of-office, and the title of an event on the assistant's own calendar, which the operator may see), read from the events list, and `--over-busy` books over it. Over MCP it stays a pending approval, which shows the same blocker. Cal.com and Calendly say "the provider refused the time" with its reason, and cannot book over (their own rule). A caller's booking is unchanged: busy is busy. Test with the fake Google calendar: an all-day out-of-office event names itself, and `--over-busy` books.
5. **`cardea setup` leaves the command off PATH and answering off.** The installer adds the bin folder to PATH for new terminal windows only (`scripts/install:139-151`) and ends with "done. Start Cardea with: …" (`scripts/install:213`). Setup never sets `may_respond` (`wizard/runner.ts:126-133`), by design, and answering takes three changes in order (answers rules, level `responding`, `may_respond`; `operations/ops/rules.ts:64-69`), each a raising change a person confirms. The end of setup offers only "Try it now?" (`operations/interactive/try-it.ts:188-200`), and `init`'s `next`, the try hint and the rules `nextStep` hard-code `cardea`, which fails when the install is not on PATH; only the wizard uses `cardeaCommand()` (`core/launcher.ts`). **Fix:** after "Try it now?", the terminal setup asks "Turn answering on for <slug> now?" and runs the three changes, each confirmed at that terminal as `cardea settings` does today (D41 holds), then "Start Cardea now?" (or restart, if it runs). Every printed command uses `cardeaCommand()`, and it says that new windows have `cardea`. The installer's last line becomes what setup did. The browser setup shows the same two as buttons that create pending approvals and print the terminal command that approves them. A scripted setup (`--yes`, an answers file) still never turns answering on.

## 10. Stories

```mermaid
flowchart LR
  accTitle: Story order
  accDescr: Which stories wait for which
  F1[fix guard public pass] --> G2
  F2[fix done words] --> G2
  F4[fix booking blocker]
  F5[fix setup end]
  G1[guide generate] --> G2[guided call and cursor]
  G2 --> G3[commands only from entries]
  G1 --> P1[picture set]
  S[present spike] --> P2[present and camera]
  P1 --> P2
  G2 --> P2
  G2 --> C1[chat posts]
  G2 --> L1[live progress]
  G3 --> A[guided attacks]
  P2 --> A
  C1 --> A
  L1 --> R[rehearsal]
  A --> R
  F5 --> R
```

Fixes, start now:

1. **s21-fix-guard-public**: an answer that is also in a public entry passes the guard (9.1).
2. **s21-fix-done-words**: "Done." and "Restarted." answer an open request (9.2).
3. **s21-fix-booking-blocker**: the operator sees what blocks a time and may book over it (9.4).
4. **s21-fix-setup-end**: setup ends by offering answering on and a start, at the terminal (9.5).

Guided mode:

5. **s21-guide-generate**: guide entries generated from the wizard, shipped, and checked against it (3.1).
6. **s21-guided-call**: the `guide` call kind, permission and step cursor in code (3.2).
7. **s21-guide-commands**: in guided mode a command is said or posted only from an entry (3.4, 9.3).

Showing:

8. **s21-present-spike**: can the Meet page present a canvas in real Chrome over CDP? A written answer and a recorded try.
9. **s21-picture-set**: the fixed pictures from the wizard on example data, hashed and checked (4.3).
10. **s21-present-and-camera**: the step's picture presented, or on the camera (4.1).
11. **s21-chat-posts**: links and commands of the step posted in the meeting chat (4.2).

Live progress and proof:

12. **s21-live-progress**: the wizards publish the open step id; a guided call reads it with a link token (3.3).
13. **s21-guided-attacks**: the adversarial group of section 5.
14. **s21-rehearsal**: the scripted guided call of the done-when line, then one real Meet rehearsal.

## 11. How it is tested without real people

- **Scripted guided calls** on the fake Meet page with the persona simulator: a person who follows, one who says "wait" and comes back, one who says "go back", one who asks for the command again, one who asks for a command no entry has.
- **The fake install** with example data for pictures and live progress; the test watches the presented stream and the camera canvas and compares what was drawn to the manifest hashes.
- **Canary values** planted in the owner's answers and keys during a live-progress test: no event, chat post, picture or spoken line may hold them.
- **One real rehearsal** in the operator's own meeting, recorded in `docs/live-checks.yaml`. Nothing may claim the feature works before that entry has passed.

## 12. Before it starts

- The fixes (stories 1 to 4): now.
- Guided stories: PANT-3360 (PR #495) merged, so every provider step has its guide.
- Showing in Meet: s14 proven live (the seat has heard and spoken in a real meeting); the present spike answered.
- The operator takes the epic off the backlog, agrees proposed D113, and answers decisions 1, 3 and 5.

## 13. Left out

Zoom and Teams; recording the guided call as video; capturing any real screen, window or tab; the guide doing setup steps for the person (it never types, clicks, turns answering on or restarts); a guide for anything but setup; texting links on phone calls (decision 4, later); guiding another install (decision 3, later).
