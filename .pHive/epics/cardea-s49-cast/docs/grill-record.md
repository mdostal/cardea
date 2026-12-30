# Grill Record — cardea-s49-cast

**Source draft:** `.pHive/epics/cardea-s49-cast/docs/design-discussion.md` (uncommitted, on a11e14cf8, with epic.yaml, the nine stories, the cast-picker brief and D212 to D215)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 1
**unresolved_count:** 0  (14 when written; answered in section 15 of design-discussion.md)
**Generated:** 2026-12-30T13:42:18-06:00

Read in the code only; nothing was run. "Draft" is the design discussion. Code paths are below `apps/receptionist/src/` unless they begin with `docs/`, `scripts/` or `.pHive/`; `s47:` is `.pHive/epics/cardea-s47-faces/`, `s49:` this epic.

## Summary

The number is the rank, most serious first; the letter is the category.

| Rank | ID | Finding |
|---|---|---|
| 1 | H1 | A look without approval opens a way for outside pictures onto the camera that no person approved |
| 2 | H2 | The new standard background never reaches the Doorway, and "had none" cannot be read from the data |
| 3 | U1 | s47 already plans the background setting, and still builds the builder |
| 4 | H3 | Nobody says where the ten live, so removal, rollback and restore are open |
| 5 | H4 | The release grows twice as much as stated, and the copy step leaves WebP out |
| 6 | H5 | The format change has a third partner, and there is a way that breaks no older install |
| 7 | U2 | "Existing assistants keep what they have" against a light drawn behind every head |
| 8 | H6 | 2.5:1 all the way round one head may have no solution |
| 9 | H7 | A receptionist's backup carries neither look nor background |
| 10 | H8 | Cutting and cleaning an own picture has no code on three of the four surfaces |
| 11 | V1 | "Look" is one choice here and one per drawing in s47 |
| 12 | U3 | The order of the stories does not let s49-ship pass |
| 13 | H9 | The 3D file has no address, and the existing download follows no redirect |
| 14 | P1 | The plan still directs and prices the art |

By category: vocabulary 1, hidden assumptions 9, tensions 3, conventions clean, posture 1.

## Vocabulary mismatches

- **V1 (rank 11)** — "Look" means two things.
  - Draft location: line 61; `.pHive/design/cast-picker/brief.md:82` ("only the look, in 2D and 3D together").
  - Reference: D196, `docs/deep-dive/02-decisions-and-open-questions.md:276` ("Per drawing, from the install's own library"); s47-choose has a card "Your own 2D" with its own look.
  - Why this matters: an assistant with an own 2D and another 3D look presses Teo. Does that overwrite one stored look or both, and what does Undo bring back?
  - Question for planner: is a look stored per drawing or once, and which of D196 and the brief changes?

## Hidden assumptions

- **H1 (rank 1)** — Draft assumes that everything a look can show was approved when it came in.
  - Draft location: line 61 ("It needs no approval"); s49:stories/s49-choose-cast.yaml:12, :16.
  - Code: an import from Flayr or the catalogue into the library is only *confirmed*, explicitly because "wearing it asks" (`operations/ops/character.ts:357-361`, `:369`). Over the API and MCP a confirmation is a text the caller sends back (`control/confirm.ts:43-51`). Wearing is `approval_required` (`operations/ops/assistants.ts:244`).
  - Why this matters: a write token could import an outside picture and set it as a look; guests see it and no person said yes. s47 has the same hole ("they show files already let in", s47:docs/design-discussion.md:122). The brief says library characters keep their approval (`brief.md:11`), but the story and the "same operation" do not.
  - Question for planner: is the approval-free look limited in code to the shipped ones and those a person approved, and which criterion proves the refusal for the rest?

- **H2 (rank 2)** — Draft assumes the Doorway and older assistants have no background, so the standard applies.
  - Draft location: lines 64, 65, 69; s49:stories/s49-bg-assistant.yaml:12-13; s49:stories/s49-bg-defaults.yaml:11.
  - Code: the bundled Doorway names its own, `#1e242b` (`character/default/character.yaml:6`, `:8`). By the order "own, character's, standard", a new install shows that and never Dusk. Flayr's third palette colour becomes the character's background too (`adapters/character/flayr.ts:303`, `character/format.ts:364-370`). The reader always returns a colour, so "none" is lost. Placing any state picture stores a background nobody chose (`character/store.ts:100`, `:114`).
  - Question for planner: which stored states count as "chosen", does the Doorway file lose its colour, and what then happens to installs that already hold a copy of it?

- **H3 (rank 4)** — Draft assumes shipped characters can be chosen without saying what they are in an install.
  - Draft location: lines 57, 60, 120; s49:stories/s49-ship.yaml:12.
  - Code: an assistant can only use a character in the install's library (`assistants/store.ts:327-333`); library ids are `default` or random (`character/library.ts:47-48`); only `default` is protected from removal (`operations/ops/character.ts:505`).
  - Why this matters: copied into the library, an update does not correct them and "the next release leaves it out" removes nothing. Read from the program, an assistant whose figure is withdrawn has no face, as after a rollback or a restore on an older version. No story has a criterion for it.
  - Question for planner: library copy or program file, under which fixed ids, and what does an assistant show when its figure is not in this version?

- **H4 (rank 5)** — Draft assumes 5 MB of pictures adds 5 MB to the download.
  - Draft location: lines 57, 121; s49:docs/research-brief.md:30; s49:stories/s49-ship.yaml:16.
  - Code: a release holds the source of the tag *and* the compiled program (`docs/updates.md:79`), and assets are copied from `src` to `dist` (`scripts/copy-assets.mjs:2-3`). Pictures in `src` therefore ship twice: about 10 MB expected and 16 MB at the limit, on 13.5. The copy takes `.sql`, `.yaml`, `.png`, `.wav` and NOTICE only (`copy-assets.mjs:17`); WebP, on which the small figure rests, would be missing from the installed program.
  - Question for planner: is the limit measured on the finished archive, where are the files kept once, and which test starts from an installed release?

- **H5 (rank 6)** — Draft assumes two format changes and that breaking older versions is unavoidable.
  - Draft location: line 51; s49:stories/s49-format.yaml:17.
  - Reference: s47-frame changes the file as well: "the character file" may set the frame (s47:stories/s47-frame.yaml:12), a still says where its mouth is (:15), and its notes give the format to both stories (s47:docs/design-discussion.md:198). `manner.json` was made a file of its own for exactly this reason (`docs/character-format.md:104`). Name and address of a licence are already kept in `source.json` (`character/library.ts:115-124`) and shown as `taken_under`, so "missing today" is only half true.
  - Question for planner: why not a separate file that an older version ignores? If not, which one release holds all three stories?

- **H6 (rank 8)** — Draft assumes one soft light, or one shade, separates a whole head.
  - Draft location: line 66; s49:stories/s49-bg-defaults.yaml:12-13.
  - Why this matters: a rough calculation with assumed luminances. Black hair (0.01) needs 0.10 or more behind it. Raghav's grey temples (0.3) need at most 0.09 or at least 0.83, skin at 0.2 at most 0.05 or at least 0.58. What is left is nearly white: a glaring halo, not a soft light, on a dark standard. The light also "does not move" (:15 of the story) while the head does.
  - Question for planner: was this measured on one mixed head, and what is the rule when it cannot be met: a share of the outline, an edge line, or another number?

- **H7 (rank 9)** — Draft assumes the backup covers the new settings.
  - Draft location: line 67; s49:stories/s49-bg-own.yaml:16. s49-bg-assistant says nothing.
  - Code: there are two ways. The move of a whole install takes the registry's tables, the library and the room sounds (`lifecycle/install-pack.ts:153-155`); a new folder has to be added. The backup of one receptionist takes only the character its own assistant wears (`lifecycle/backup-restore.ts:233-235`, `:497-505`); choices such as `assistant_faces` lie in the registry and are not in it.
  - Question for planner: which of the two is "a backup", and do look, background and picture come back from a receptionist's own?

- **H8 (rank 10)** — Draft assumes Cardea can cut a picture and remove its hidden details.
  - Draft location: line 67; s49:stories/s49-bg-own.yaml:11, :13, :19.
  - Code: pictures are only inspected, not decoded (`character/format.ts:378-401`), and `apps/receptionist/package.json` has no image library. A browser can redraw a file; the command line, API and MCP cannot. An operation takes 64 KiB unless it says otherwise (s47:docs/grill-record.md:149).
  - Question for planner: does the server strip the containers itself, is the cut stored as a point and not as a new picture, and does s47-bring deliver this or does s49?

- **H9 (rank 13)** — Draft assumes a list with size and SHA-256 is enough to fetch.
  - Draft location: line 58; s49:stories/s49-get-3d.yaml:16, :18.
  - Code: the present download takes one address and follows no redirect (`adapters/character/catalogue.ts:183-189`); a file attached to a GitHub release is normally served through one. No document names the host. A model placed in a library character also changes its content hash (`character/library.ts:209-229`), which decides "identical".
  - Question for planner: which address, who keeps it alive, and where is the fetched file kept so that an update and a restore find it?

## Unresolved tensions

- **U1 (rank 3)** — Two epics own the same setting, and the correction of s47 is only a remark.
  - Draft location: lines 77-79, 84; s49:epic.yaml:50-54.
  - Tension: s47-choose already makes "drawing, look, frame, background and calm" operations without approval (s47:docs/design-discussion.md:122), and s47-frame has "a background is chosen" as a criterion (s47:stories/s47-frame.yaml:14). Whoever builds it first either extends `character.place` for the character, with approval, or makes the assistant's setting. The s47 stories still name the builder, and s47-choose still depends on it (s47:stories/s47-choose.yaml:8). Whoever works from those stories builds what the operator dropped.
  - Question for planner: do the s47 files change with this plan, and which one story creates the operation and its storage? What becomes of `character.place background`, and may a token that reaches only some receptionists set it (`operations/ops/assistants.ts:328-334`)?

- **U2 (rank 7)** — The light "is there with every background", yet nothing changes for existing assistants.
  - Draft location: lines 66, 69; s49:stories/s49-bg-assistant.yaml:13 ("what each assistant showed before is what it shows after").
  - Tension: an existing assistant on its own office picture gets a light or a shade behind its head after the update. A still that fills the tile with its own backdrop shows no light at all, and there 2.5:1 cannot be promised.
  - Question for planner: is the light new-only, a setting, or an accepted exception, and are opaque stills outside the measure?

- **U3 (rank 12)** — The declared order does not support the criteria.
  - Draft location: lines 92, 99.
  - Tension: s49-ship must be looked at "on the standard background and on the lightest and darkest one" (s49:stories/s49-ship.yaml:17), which s49-bg-defaults makes and s49-ship does not depend on. "Slice (1) backgrounds" waits for s47-frame, fourth in a chain, and its row on the page for s47-choose, which comes nearly last.
  - Question for planner: which dependencies are added, and what can really ship before s47-choose?

## Convention violations

Clean. One colour to look at is in the notes.

## Posture mismatches

- **P1 (rank 14)** — The operator's order: characters are made in Flayr; Cardea keeps format, import, the shipped files, showing, choosing and backgrounds. The draft goes on to direct the making.
  - Draft location: lines 40-42 (order of work, how to cut, shared skeletons, an image service), 103 (up to $5 or 1,000 credits); line 9 widens "Flayr" to "or another maker".
  - Posture reference: D66, D212; s49:docs/research-brief.md:8.
  - Question for planner: do section 4 and question 1 move to the note for Flayr, so that this epic asks for no money at all?

## Notes

- **Dusk is not very dark.** `#48656C` has a luminance of about 0.12, seven times that of today's `#1e242b` (0.017). "Dark neutral" is the order; the operator should see both side by side. The six have no cream or yellow; three of the ten wear or are cream or ochre (lines 24, 30, 31), if that rule is meant to reach the figures.
- Nothing found that makes Cardea draw characters or call a paid service. The private set stays outside the repository in every file read.
