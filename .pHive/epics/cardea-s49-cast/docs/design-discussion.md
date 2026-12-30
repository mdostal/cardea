# Design discussion: a cast of characters, and a background for each assistant

PANT-4580 and PANT-4582. **A plan; nothing is built, nothing was made or bought.** Facts: `research-brief.md`. Objections: `grill-record.md`. Screen: `.pHive/design/cast-picker/brief.md`.

## 1. Goal
After installing, an operator sees eleven faces, presses one, hears and sees it, and gives it a background. Nothing has to be made, bought or signed up for. Whoever wants a character of their own makes it in Flayr or anywhere else and brings it in.

## 2. Who does what
| | Flayr or another maker | Cardea |
|---|---|---|
| Inventing, drawing, layers, 3D model | yes | **no** |
| Pricing | yes | **no** (D8) |
| The ten | makes them | ships the finished files with licence and record |
| Format, import, checks | delivers in the format | yes |
| Showing, moving, choosing, background | | yes |

An operator's own set goes the same way as anybody's own characters: made elsewhere, brought in, private.

## 3. The ten
Fixed order, people and others mixed. Seven people, three others. All adults. "Voice" is a suggestion; choosing a face does not change the voice.

| Name | Who | Manner | Fitting voice |
|---|---|---|---|
| Abeni | woman, 38, short natural coils, ochre blazer | Warm and organised; sums up in one sentence what happens next | Sulafat (warm) |
| Sorrel | a grown capybara in a moss-green waistcoat | Calm; lets everybody finish | Achernar (soft) |
| Lowell | man, 63, bald, white beard, navy cardigan | Unhurried and dry; asks the one question that was missing | Algenib (gravelly) |
| Kazue | woman, 54, black bob with two grey locks, burgundy jacket | Precise and courteous; repeats times and names back | Gacrux (mature) |
| Farol | a small stout lighthouse with a face | Clear and steady; says where things stand | Iapetus (clear) |
| Teo | man, 31, dark curls, hearing aid, rust overshirt | Friendly and direct; happy to say it again | Achird (friendly) |
| Samar | woman, 36, plum headscarf, cream blouse | Gentle and attentive; notices when somebody hesitates | Vindemiatrix (gentle) |
| Tegel | a robot with a head of cream and green tiles | Plain and lively; short sentences, no jargon | Sadachbia (lively) |
| Raghav | man, 45, grey at the temples, moss-green knit | Knows the facts; explains without showing off | Sadaltager (knowledgeable) |
| Corin | nonbinary (they), 34, short teal hair, round glasses | Easy-going; makes a stiff call lighter | Umbriel (easy-going) |

**Names.** A web search found no well-known figure under Abeni, Kazue, Teo, Samar, Lowell, Sorrel, Farol, Raghav. Three first ideas were dropped because something known has them. Corin and Tegel have not been searched. The real check is in section 5.
**To watch.** Samar's scarf and Kazue's hair must read as everyday, not as costume. Sorrel, Farol and Lowell are the likeliest to resemble something known. Hard to move: glasses, beards, a muzzle, the stiff mouths of Farol and Tegel.

## 4. How they are made
In Flayr, so there is no story here for it and this epic asks for no money. The order of work, the parts, the cost and what Flayr has to deliver are in notes handed over outside the repository. What concerns Cardea is only how they arrive: in the format, with every look, checked by s49-check, a few at a time if need be.

## 5. Licence and likeness
- **CC0 1.0** for the ten, in all forms that are published; code stays MIT; Cardea's name and logo stay reserved. With machine-made pictures nobody can be sure there is a copyright to license. CC0 is the honest answer to that: whatever right there may be is given up.
- The credits say plainly that the pictures were made with image software, with which, and that this is no promise about the rights of others.
- **The check for likeness**, per character, before it enters the repository: a picture search with the front view, the face and the outline; a search of the name in the US and EU trademark registers; and one person who had no part in making it answers "How old? Whom does this remind you of?". Written down: date, tools, what came up, who looked (role, not name), the decision. A strong match means it is made anew. Kept beside the character as `RECORD.md`.
- A search finds what is indexed. It does not prove that nothing resembles it. For a figure used in advertising, a trademark lawyer is worth the money.

## 6. In the format
A published character has to say its licence and how it was made. That goes into **a file of its own, `origin.json`**, beside `character.yaml`, as `manner.json` does it already. An older Cardea ignores the file, so nothing breaks and it is tied to no other release. Characters from the gallery already carry a licence in `source.json`; both are shown in one place.

## 7. Getting characters from Flayr
Today Cardea writes "adult" whatever Flayr says, and leaves things out without a word. s49-export reads Flayr's open export instead, refuses `minor`, asks about `ageless`, and lists what it left out and why. Flayr's present way stays as the fallback until its export carries everything.

## 8. Shipping and choosing
- **The ten are part of the program**, under fixed ids beside the Doorway's `default`. They are not copied into the library, so an update corrects them and a withdrawal removes them. If a version does not hold a chosen one, the Doorway is shown and the page says why.
- **2D of all ten comes with the install**: about 5 MB expected on top of today's 13.5 MB, at most 8 MB, measured on the finished archive. The files lie once in it, outside `src`, because what lies there ships twice.
- **3D is fetched on a press**, about 3 MB each, from Cardea's own release page, checked by size and SHA-256 against a list inside the signed release. No press, no request. It is kept in a folder of its own, stays out of backups, and is fetched again after a restore; until then 2D is used.
- Whether the ten 3D files are published at all is the operator's decision (section 12). Until then the button is not there.
- The Doorway stays the first face of a new assistant. The ten stand right beside it.
- **A press on a look sets it for 2D and 3D together**; name, voice and manner stay. Undo brings back what each drawing had. A face under "Your own 2D" is kept.
- **Without approval: only shipped looks, and looks a person has already approved with the same files.** Importing from Flayr or the gallery is only confirmed today, on the ground that wearing it asks. A look must not become the way around that. This holds for s47-choose as well.

## 9. Backgrounds (PANT-4582)
- A background becomes a setting **of the assistant**. Today it hangs on the character, so two assistants with one face share it. A new assistant gets the standard. What a character brings is offered as a choice.
- **Six ship**: Dusk `#48656C` (the standard), Slate `#2B3A4A`, Teal `#14595C`, Night `#101619`, Fog `#B9C6C9`, and one quiet dark room. All drawn by code, a few KB, CC0. No cream, no yellow.
- **Why Dusk.** It is a middle dark, clearly lighter than today's near-black `#1e242b`. Computed: only a ground of about this brightness keeps both black hair and a white beard at 2.5:1; on the darker ones black hair disappears. Slate is the next best for whoever wants it darker.
- **Readable**: a soft light behind the head. No light separates black hair, grey temples and skin all at once, so the promise is a share of the outline: 2:1 on three quarters of it, to be measured before it is built. It can be switched off, and a still with its own backdrop has none.
- **An own picture**: dropped on the page or picked from a linked Flayr. The server removes its hidden details (place, camera) from the file itself, whichever way it came. The cut is a stored point. It lies in the install's own storage, comes along in the backup, and is given out on the operator's listener only. The page says: people in a meeting see it. Bringing it in needs one approval; choosing one that is there needs none.
- Page, Talk and meeting draw the same background with the same code. A phone call has none.
- **Existing assistants keep what they have**: at the update each one's present background is written down as its own, and the light stays off.

## 10. What happens to s47
| Story | Effect |
|---|---|
| s47-default-2d | Stays. The Doorway is code, not a made character |
| s47-states | Stays, independent of this epic |
| s47-bring | Stays; it gets its checker from s49-check if that is built first, else s49-check takes it from there. One module |
| **s47-builder** | **Falls away.** Making is Flayr's. "Make your own" becomes a sentence with a link to how a character is made elsewhere |
| s47-choose | Stays. Depends on s47-bring instead of s47-builder. The looks and the background row are added by this epic |
| s47-frame | Stays and draws the background. *Which* one it draws comes from s49-bg-assistant. Its "few simple ones drawn by code" are the six here |
| s47-proof | Stays |
| D193 | Loses "with a small builder" |
| PANT-3454 (library of base bodies) | Goes to Flayr's side |

Whoever works from the s47 files as they are would build the dropped builder and a second background setting. **These edits belong in before s47-frame, s47-choose or s47-builder is started**; they are not made here, because another branch works on those files:
1. `s47-builder.yaml`: `status: dropped`, reason "characters are made in Flayr (D212)".
2. `s47-choose.yaml`: `depends_on: ["s47-bring", "s47-measure"]`; background is not one of its operations; a look no person approved asks for approval.
3. `s47-frame.yaml`: it draws the background it is given and makes no setting for it.
4. D193: without "with a small builder".

## 11. Stories
| Story | Size | Needs |
|---|---|---|
| s49-bg-assistant: a background per assistant | medium | s47-frame |
| s49-bg-defaults: six backgrounds and a readable face | medium | s49-bg-assistant |
| s49-bg-own: an own picture | high | s49-bg-assistant, s47-bring |
| s49-format: say the licence and how it was made | medium | |
| s49-check: one check that says what is missing | medium | s49-format |
| s49-export: read Flayr's export whole | high | s49-check, the export's exact shape |
| s49-ship: the ten in the box | medium | s49-check, s49-bg-defaults, the files, the operator's yes |
| s49-choose-cast: pick a look | medium | s49-ship, s47-choose |
| s49-get-3d: fetch a 3D version | medium | s49-choose-cast, the operator's yes to publishing |

Scale: medium. s49-format and s49-check can start at any time. The backgrounds follow s47-frame. Shipping waits for the files, choosing for s47-choose. Nothing here holds up s47, the night test or s48.

## 12. For the operator to decide
Each has a default. Only publishing has to wait for a yes.
1. **Publish the ten's 3D files for everybody, forever?** Under CC0 they cannot be taken back, and anybody may sell them. Default: 2D yes, 3D not until said.
2. **CC0 for the ten?** Default: yes.
3. **The list of ten.** Default: as in section 3.
4. **Does choosing a face change only the face?** Default: yes.
5. **Does the Doorway stay the first face?** Default: yes.
6. **Drop the small builder in Cardea?** Default: yes, following the operator's own decision on Flayr.
7. **Dusk, a middle dark blue-green, as the standard background?** Default: yes; to be seen beside today's near-black.

## 13. Proposed decisions
- **D212**: D66 changes in one point: beside the Doorway the core ships ten finished characters, made in Flayr. The rest of D66 stands: Cardea makes no characters, calls nothing that spends, has no paid step.
- **D213**: the ten are CC0, adults, of no real person and no known character, each with a dated record of the check; the files say how they were made.
- **D214**: 3D files are never part of the install; one is fetched on a press. The ten's are published only after the operator's yes, because that cannot be taken back.
- **D215**: a background belongs to the assistant; the standard is dark and neutral; own pictures stay in the install's own storage.

## 14. Risks
- **The ten arrive late or not good enough.** Everything else is useful without them, and they can come in a few at a time: the page shows those that are there.
- **A figure resembles something known.** The check comes before publishing. If it shows later, the next release leaves it out; copies out there remain.
- **The download grows** by over a third. The limit is a test, not a hope.
- **Two changes to the same code** with s47. Order and owner are in section 10.
- **3D depends on the release page being there.** Without it 2D stays; nothing else is affected.

## 15. Answers to the grill
| Finding | Answer |
|---|---|
| H1 outside pictures without a yes | Taken. Only shipped or approved looks go without approval; first criterion of s49-choose-cast |
| H2 the standard never reaches the Doorway | Taken. The character's background is no longer a layer, only an offer. The present one is written down at the update |
| U1 two owners of one setting | Taken. s49-bg-assistant owns it. The four edits to s47 are in section 10, to be made by whoever holds those files |
| H3 where the ten live | In the program, fixed ids; the Doorway steps in |
| H4 twice the size, WebP left out | Taken. Kept once, outside `src`; measured on the archive; tested from an install |
| H5 third format change | Taken. A file of its own, tied to no release |
| U2 light behind existing faces | Off for them; a setting; none behind a still that fills the tile |
| H6 2.5:1 all round | Taken. A share of the outline, measured first |
| H7 backup | Both kinds are named in the criteria |
| H8 cutting and cleaning | The server drops the blocks from the file without decoding; the cut is a point. The story is now high |
| V1 "look" | One press sets both drawings, Undo restores each. D196's storage per drawing stays |
| U3 order | s49-ship depends on s49-bg-defaults; the slices are corrected |
| H9 no address | The release page, one step onward to listed hosts, a folder of its own |
| P1 directs and prices the art | Taken. Moved out; the epic asks for no money. "Or another maker" stays in the text because the import takes any maker's files in the format |
