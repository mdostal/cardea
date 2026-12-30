# Cast picker: design brief

For `s49-choose-cast` and the background stories of epic s49; it stands on the page of `s47-choose` and is not a page of its own. Skill: hive design, `--from-plan --include-constraints`. The run was unattended, so its two questions were answered with the defaults marked **(default)**. Text wireframe only. Limits: `accessibility-constraints.md`, `animations-constraints.md`.

## The job
An operator picks who the assistant looks like, in under a minute, and knows what changes. Eleven looks come with Cardea: the Doorway and a cast of ten: Abeni, Sorrel, Lowell, Kazue, Farol, Teo, Samar, Tegel, Raghav, Corin (fixed order, people and others mixed, never sorted by age, gender or skin).

## Where it goes
- The three cards of `s47-choose` answer **how it is drawn** (2D, Your own 2D, 3D). This part sits under them and answers **who it looks like**. "Hear and see it" and its state buttons stay as planned and act on both.
- Same component in two places: the assistant's Face page (reached from Faces) and "Face" under Customize in setup. On the Face page a press takes effect for the next session. In setup it goes into the draft and is kept with the page's one save.
- The Doorway stays the look of a new assistant (D193) **(default)**. Characters already in the library follow under their own heading; bringing one in and wearing one keep their approval.
- Pressing a look while "Your own 2D" is on switches the drawing to "2D", and the status line says so.

## 1280 wide
```
Face of Front desk
[ 2D  * In use ]   [ Your own 2D ]   [ 3D ]                  <- s47-choose, unchanged

+--------------------------------------+   Teo
| large tile 16:9, 608x342             |   Man with dark curls, a short beard,
| moving, in the chosen drawing        |   a hearing aid and a rust overshirt.
| (o) Teo (AI assistant)  Listening    |   [ Hear and see it ]
+--------------------------------------+   [Listening] [Thinking] [Speaking] [Pleased] [Goodbye]

Who it looks like
This changes the face only. Name, voice and manner stay as they are.
+-----------+ +-----------+ +-----------+ +-----------+
| Doorway   | | Abeni     | | Sorrel    | | Lowell    |      4 columns, tile 16:9,
+-----------+ +-----------+ +-----------+ +-----------+      gap 16, still pictures,
| Kazue     | | Farol     | | Teo       | | Samar     |      name under each at 16 px
+-----------+ +-----------+ |  * In use | +-----------+
| Tegel     | | Raghav    | +-----------+ | (empty)   |
+-----------+ +-----------+ | Corin     | +-----------+
From your library  (only when there is something in it)
Teo is the face from the next call or meeting.  [ Undo ]
```

## 390 wide
```
Face of Front desk
[2D *] [Your own 2D] [3D]      wraps, each 44 high or more
+------------------------------+
| large tile, full width 16:9  |   scrolls with the page, not fixed
+------------------------------+
Teo. Man with dark curls, ...
[ Hear and see it ]
[Listening] [Thinking] ...         wraps
Who it looks like
This changes the face only. ...
+-------------+ +-------------+    2 columns, gap 12
| Doorway     | | Abeni       |
+-------------+ +-------------+    1 column at 200 % text
Teo is the face from ...  [Undo]
```

## Parts
- **Look tile**: a real button holding a still 16:9 picture, the name, and "In use" when chosen. Chosen = 3 px primary border + tick + the words, never colour alone. Radius 14, surface and border tokens. No age, origin, badge or "new" on it.
- **Large tile**: the meeting's own drawing, name bar and frame. The name in the bar is the assistant's name, not the cast name. It alone moves.
- **Status line**: one line under the grid, always in the page, empty at first.

## States and words
| State | What is there | Words |
|---|---|---|
| Empty | Pictures missing from this install; Doorway still works | "The other faces are not on this computer. The Doorway is in use." [Get the faces] |
| Loading | 11 quiet boxes in final size, names at once | "Loading faces" (screen reader only) |
| Chosen, Face page | Border, tick, large tile changes | "Teo is the face from the next call or meeting." [Undo] |
| Chosen, setup | The same | "Teo is chosen. Save to keep it." |
| From "Your own 2D" | Drawing goes to 2D | "Teo is the face, drawn in 2D. Your own 2D face is kept." |
| Not saved | Old choice stays marked | "That was not saved. Teo is still the face." [Try again] |
| 3D needs fetching | 2D shown and used until the file is there | "The 3D version of Teo is not on this computer yet. It is {size}. 2D is used until then." [Get 3D] |
| Fetching | Bar with a figure; leaving the page is fine | "Getting Teo in 3D: {done} of {size}." [Stop] |
| Fetched | Large tile turns 3D, focus does not move | "Teo is ready in 3D." |
| Fetch failed | 2D stays | "The 3D version did not arrive. 2D is still used. Check the internet connection and try again." [Try again] |
| File did not match | File removed, 2D stays | "The 3D file was damaged and was removed. 2D is still used." [Try again] |
| 3D too heavy here | From `s47-measure`; the choice is allowed | "In meetings this computer shows Teo in 2D. On this page 3D works." |

Other words: heading "Who it looks like"; help "This changes the face only. Name, voice and manner stay as they are."; link "Change the voice". No price, plan or "free" anywhere (D8). Fetching starts only on a press, never on a tile press, and the address comes from the signed release, not the page.
## Tile descriptions (alternative text; what is seen, no guess at origin)
Doorway: arch with a face. Abeni: woman with short coils and an ochre blazer. Sorrel: capybara in a moss-green waistcoat. Lowell: bald man with a white beard and a navy cardigan. Kazue: woman with a grey-streaked black bob and a burgundy jacket. Farol: small lighthouse with a face. Teo: man with dark curls, a short beard, a hearing aid and a rust overshirt. Samar: woman in a plum headscarf and a cream blouse. Tegel: robot with a head of cream and green tiles. Raghav: man with black hair, grey at the sides, and a green knit. Corin: person with short teal hair, freckles and round glasses.

## Open question to flag
**Does choosing one of the ten change more than the face?** Default: **no, only the look, in 2D and 3D together.** Voice, name and manner stay, as `s47-choose` says, so it needs no approval and can be undone. Risk: a face and a voice that do not fit; hence "Hear and see it" and "Change the voice" next to it. The other way, "take Teo as a whole" with name, voice and manner, would be wearing the character and need its approval; not drawn here.
## Settled in the plan of epic s49 (proposed)
- The ten are made in Flayr and ship as finished files (D212); 2D comes with the install, 3D is fetched on a press (D214). Without published 3D files there is no "Get 3D" button.
- One operation sets the look on every surface; "Get 3D" is a second one with its own scope (D27).
- Fewer than ten may be there at first: the grid shows those that are, without a gap or a word about it.
- Layers with room around the tile (so a tilt shows no cut edge) are asked of the maker and of `s47-frame`.

## Background (PANT-4582)
Under the looks, the same way: heading "Background", help "Only for this assistant. People in a meeting see it.", a row of small 16:9 tiles, each with the chosen face on it: Dusk (standard), Slate, Teal, Night, Fog, Dark room, then own pictures, then "Add a picture". 6 columns at 1280, 2 at 390. Chosen = border, tick, words. A press applies from the next session; "Dusk is the background from the next call or meeting." [Undo]. "Add a picture" shows the face on it first, with a point to move for the cut, then asks for the approval: "This picture waits for your approval." With a linked Flayr there is also "From Flayr". A picture that is gone: "That picture is missing. The standard background is used."

## Accepted when
Chosen and undone by keyboard alone; each tile named once by a screen reader; no sideways scroll at 390 or at 320; both themes pass; with reduced motion nothing moves by itself; with no network the page still offers all eleven in 2D.
