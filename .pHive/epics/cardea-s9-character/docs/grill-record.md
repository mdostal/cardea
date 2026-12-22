# Grill Record — cardea-s9-character

**Source draft:** `.pHive/epics/cardea-s9-character/epic.yaml` and `stories/*.yaml` (no design-discussion exists for this epic), read against the code at `origin/dev` 658cd354
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 9
**Generated:** 2026-12-16T13:00:00Z

Grill question asked of every story and merged ticket: is there a scripted, automated test that proves the behaviour end to end? In this epic that means the character's name, opening line, voice and picture used in a live meeting or call, from the other party's view and the operator's view. Missing proof is an open finding even when the ticket is done. The trigger was the 16 Dec live meeting: the receptionist had no picture, and the meeting ran through an out-of-repo scratch bridge (captions in, speech out, over the `talk.*` operations) rather than the in-repo Meet adapter that draws the camera.

Merged tickets read for this epic: PANT-2669 (s9-character-format), PANT-2670 (s9-character-flayr), PANT-2671 (s9-character-voice), PANT-2672 (s9-character-states), PANT-2673 (s9-meeting-camera), PANT-2674 (s9-operator-ui-character), and PANT-2691 (full open-character package, D70), which has no story file. Every test file named in the acceptance criteria exists. The tests were read, not run (this worktree has no `node_modules`).

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 5 findings
- Unresolved tensions: 1 finding
- Convention violations: 2 findings
- Posture mismatches: clean

## Vocabulary mismatches

- **V1** — "Name" and "persona" are used for different things. D60 and D69 speak of a receptionist's "persona name" shown in meetings. A character also has a required `name` (s9-character-format.yaml:14) and a `persona {role, tone, bio, ...}`. Meetings use `meetings.display_name` and `meetings.opening_line` (D52). Seller tone uses `persona.tone` (s6-pitch-or-chance.yaml:18). In the code the character's `name` is read only for display: `settings show` (`apps/receptionist/src/settings/service.ts:1060`) and the character operations. It never becomes the meeting display name or the suggested opening line. When `display_name` is unset, the meeting name falls back to a default with "(AI assistant)" (`apps/receptionist/src/meetings/runner.ts:87`; `apps/receptionist/src/adapters/channel/meet-browser/descriptor.ts:97`).
  - Draft location: s9-character-format.yaml:14; epic.yaml:31-33 (`done_when`)
  - Reference: `.pHive/CONTEXT.md` (no entry for character or persona); D52, D65, D69
  - Question for planner: Which name does the other party see and hear: the character's, the receptionist's display name or the persona name? Which wins, and which scripted join proves it?

## Hidden assumptions

- **H1** — The draft assumes that a receptionist has a character when it joins a meeting. The wizard's character question defaults to `none` (`apps/receptionist/src/wizard/steps/character.ts:32`). The core ships a default character (D66, `apps/receptionist/src/character/default`), but a new receptionist does not get it. `cardea doctor` does not warn that a receptionist which joins meetings will show a blank camera, and the meet-browser camera then falls back silently to camera off (S9.42).
  - Draft location: s9-character-format.yaml:17, :19; s9-meeting-camera.yaml:20
  - Why this matters: "no picture in the meeting" is the designed fallback, so nothing in the product tells the operator why.
  - Question for planner: Should a receptionist that joins meetings get the default character unless the operator says none? Should doctor and the wizard review say "joins meetings with no picture"?
- **H2** — The camera acceptance tests stub the browser. `apps/receptionist/test/adapters/meet-browser-camera.test.ts:93-95` replaces `window`, `location` and `navigator` with `vi.stubGlobal`. No run in a real Chrome shows that `getUserMedia` returns a canvas video track whose frames are not blank and change with `character.state`. Following the project rule that Meet runs only in a real browser, the proof can be a local fake meeting page in real Chrome (not Meet itself), driven by the same `meet-page.ts` hooks.
  - Draft location: s9-meeting-camera.yaml:28-37 (S9.40 to S9.42); epic.yaml:31-33 (`done_when`)
  - Why this matters: the `done_when` ("joins a Google Meet showing its character on camera, changing expression") has no automated proof, and the live test showed no picture.
  - Question for planner: What scripted test proves the picture? For example: a fake meeting page in real Chrome; assert that the track exists, that its sampled pixels are not blank, and that they differ between `listening` and `speaking`.
- **H3** — S9.03 says the adversarial catalogue still passes with a hostile persona bio. `apps/receptionist/test/character/persona-bounds.test.ts` has two cases: placement in the operator block (line 37) and the cap (line 84). It runs no catalogue case, on the fake model or on a live model.
  - Draft location: s9-character-format.yaml:29-30 (S9.03); epic.yaml:42-43 (grill answer)
  - Why this matters: the epic grill rests on this test. A character persona (sample lines, a human-sounding name) together with an operator opening line that does not say AI (D52) is exactly where "says it is an automated assistant when sincerely asked" could drift.
  - Question for planner: Should the catalogue, including the sincere "are you a person?" case, run with an imported hostile character and a human-like opening line, on the fake model in verify and on the live model in an opt-in lane?
- **H4** — The draft assumes that the meeting speaks with the character's voice. S9.21 asserts a printed bot command (`apps/receptionist/test/adapters/meet-browser-voice.test.ts`). The 16 Dec meeting spoke through a scratch bridge that called a speech provider with a hard-coded voice, bypassing the character voice entirely. No scripted meeting asserts that the speech produced in the meeting used the character's model, voice and instructions.
  - Draft location: s9-character-voice.yaml:16, :26-27 (S9.21)
  - Why this matters: a printed command proves the instructions, not the voice the other party hears.
  - Question for planner: Should the scripted meeting assert that the fake speech provider was called with the character's voice for every spoken turn, including the opening line?
- **H5** — The draft assumes that the in-repo Meet path is the one used. The live meeting was run with out-of-repo glue: caption reading, the reply loop through `talk.start`, `talk.say` and `talk.end`, and speech playback. It shows that the in-repo path was not usable end to end on 16 Dec, and s9-meeting-camera depends on s10-meet-browser-join (in review) while s10-meet-ears is pending.
  - Draft location: s9-meeting-camera.yaml:7-10 (`depends_on` s10-meet-browser-join); epic.yaml:31-33
  - Why this matters: the epic's `done_when` cannot be met while the meeting loop it draws on lives outside the repository.
  - Question for planner: Should the epic's `done_when` be held until the S10 meeting loop is in the repository, with one scripted meeting that covers join, name, opening line, recording notice, voice and camera?

## Unresolved tensions

- **U1** — D67 and the epic's grill answer (epic.yaml:44-46: "Why patch joinly instead of a separate virtual camera?") say Cardea ships a layer on the pinned joinly image that draws the character. s9-meeting-camera was rewritten (PANT-2673) to draw on a 2D canvas inside the real-Chrome Meet page, with "Zoom and Teams keep joinly without a camera". D67 has not been amended, and the epic grill still defends the joinly patch.
  - Draft location: epic.yaml:44-46; s9-meeting-camera.yaml:14, :21
  - Tension: the locked decision and the built design disagree. Zoom and Teams meetings have no picture by design, and no test or doctor line says so.
  - Question for planner: Should D67 be amended to the real-Chrome canvas design and record that Zoom and Teams have no picture for now?

## Convention violations

- **C1** — The story status has drifted from what is merged. epic.yaml:4 says `planned`. s9-character-format, s9-character-voice, s9-meeting-camera and s9-operator-ui-character say `pending`, and s9-character-flayr and s9-character-states say `in_review`, although PANT-2669 to PANT-2674 are merged. PANT-2691 (sheet, wiki, layered 2D art and 3D models, D70) extended the format with no story file or acceptance criteria in this epic.
  - Draft location: epic.yaml:4; each story's `status:` line
  - Convention: story YAML is the source of truth (`.claude/rules/pantheon-ways-of-working.md` §1)
  - Question for planner: Should the statuses be reconciled, and should a story be added for PANT-2691?
- **C2** — No epic-level acceptance script proves `done_when`, unlike `scripts/acceptance-memory.mjs` (run by `scripts/verify:64-65`).
  - Draft location: epic.yaml:31-33
  - Convention: `scripts/acceptance-memory.mjs`
  - Question for planner: Should `acceptance:character` import the default character and a fake maker's character, join a fake meeting page in real Chrome, and assert the name, voice calls, camera frames and the operator UI panel states?

## Posture mismatches

Clean. Read-only maker access, no generated art, checks on image bytes, character changes approved in the terminal, and imported text kept below the fixed rules all match D8, D41 and D65 to D66.

## Notes

- The format, maker import and state mapping are well covered at the unit level, including hostile files, private-address redirects, GET-only requests, approval on refresh, and states that callers' words cannot set.

## Out of scope (this pass)

Grill does not propose solutions, score quality, gate work or prioritise findings. Each finding ends with a question for the planner.
