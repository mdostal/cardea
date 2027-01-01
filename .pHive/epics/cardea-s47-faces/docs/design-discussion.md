# Design discussion: faces end to end

Epic `cardea-s47-faces`, ticket PANT-4434. 30 December 2026. Ordered by the operator that morning. The facts are in `research-brief.md`.

## 1. Goal

An assistant has a face on the page, on calls in the page and in meetings. There are three to choose from: a 2D face that is there at once, a 2D face the
operator made or brought, and a 3D face that is alive. A guest who sees it can tell what it is doing. It holds its frame rate on a desktop and on a Pi,
and where it cannot, it steps down and says so.

Not goals: prices and plans (D8, the wrapper product), generating art, a real person's likeness (PANT-2875 first), faces in Zoom and Teams (their ways in are not
decided), recorded animations.

## 2. What exists

- The 2D and 3D drawing, the driver for lips, blinks, gaze and head, the switch per assistant, the character format with its import and its consent for a real
  person's likeness (`sheet.likeness`), and the canvas camera in Meet.
- The website's Doorway: the logo's arch with eyes, brows and mouths, in 2D layers and as a 3D model built in code (`apps/operator-ui/src/site-face/`). It moves with the
  shared driver. The product itself does not have it.

This epic fills gaps in them. It does not start again.

**Words.** A *character* is name, manner, voice and files. A *drawing* is how a face is shown: picture, 2D or 3D. A *look* is the character whose files are drawn. Today the look is always the
worn character. From this epic on an assistant may have a look of its own per drawing, without taking that character's manner, name or voice.

## 3. First, a way to look (s47-look)

Stories 3428 to 3432 passed their tests and still looked nearly still to a person. So the first story builds the eye: the camera page is sent over a local
connection to a second page, which records what arrives. That is the picture as it leaves; Meet's own scaling is seen first in the proof. Out come a video, a sheet with a picture per state, the frame rate that arrived, the cores, and how
much moved in which part of the figure. It runs with a test figure in the repository and, by a path, with any character outside it.

"Named without a word" is judged by somebody who did not build it: a separate reviewer gets the pictures shuffled, without sign or ring, at 320 wide, and names each
state from the list. Short clips of three seconds, not single pictures, because some states are a movement.

## 4. The real rate, and stepping down (s47-rate)

- Counted are the frames the machine made: the sender's `media-source` count in a meeting, the frames drawn on the page. What Meet then sends on is Meet's business: a weak line, a small tile or
  nobody watching is no reason to step down. While nothing takes the camera, nothing is judged.
- Each step has its wish and its limit, four fifths of the wish: 15 needs 12, 10 needs 8. Below the limit for ten seconds is "cannot hold it".
- The order down: 3D at 15, 3D at 10, then the same look in 2D at 15 and at 10 where it has layers, then its still picture. It never turns into another character in the middle of a meeting.
- One step at a time, without a black frame, and not up again in that meeting.
- Speech goes first. The page counts gaps in the assistant's own sound; three in ten seconds are a step down too, whatever the frames say.
- The page keeps its present rule (lower resolution first, then the picture) with the same limits and the same words, because there the visitor's own machine draws.
- What was got is said in the live view, the doctor and on the assistant's face: "3D, drawn by the graphics chip, 15 frames a second", or "2D instead of 3D: this computer drew only 9".

## 5. The machine: measuring it, the chip, and what is installed

**Measured (s47-measure).** The doctor draws ten seconds of 3D and of 2D on the separate display, with a mouth that moves, and keeps frames, cores and the name of the graphics, for this display and this
program version. A meeting starts at the highest step that held there with a core to spare. A machine nobody measured shows the still picture in meetings, and the page offers to measure. The
installer measures at its end. The sizing page gets the numbers for a seat with a face, with and without a chip, and for two seats at once.

**The chip (s47-chip).** One more display adapter, `weston-headless`: weston with its GL drawing and Xwayland and a private runtime folder, as gamescope has. Chrome stays an ordinary window on X11. `auto` tries
gamescope, then weston, each only where there is a render device it may open, then Xvfb. The name that WebGL reports decides whether it is the chip; a display that draws in software is not reported
as one. A graphics switch on Chrome's command line is given only where the default does not find the chip. It says nothing about automation, and the list of allowed switches names it.

**What brings it (s47-packages).** One list in the repository of packages and groups per system. The server installer uses it for the service user. `cardea setup chrome` and the doctor name what is missing, with the
command. On an operator's own computer nothing is installed or joined without a yes. A card kit reads the same list; the kit itself is kept outside the repository, so its owner is told.

## 6. A body that is alive (s47-body)

- The motion script gives a pose for named parts: body, neck, head, left and right wing or arm, and a tail of one to four bones. The page and the meeting both ask it. A model without a part
  simply lacks it.
- The meeting's drawing gets true bone weights, four per point, and a list of bones. `aHead` goes.
- Breathing always, at rest slower than while speaking. A sway of the body behind the head by a moment. Wings settle, open a little at a greeting, and fold for "sorry". The tail follows
  the body. All small: this is somebody sitting at a desk, not a show.
- Parts are found by their names in the file, with a table in the character file for models that name them otherwise. In a VRM person the standard bones are used.
- The test figure in the repository gets body, neck, wings and tail bones. Tail bones are also added to the example dragon by its own build script, outside this repository. The code only reads bones.
- Limits per joint are in the script, so that no pose can fold a model into itself.
- With "reduce motion" on, the page shows expressions without sway. A meeting has no such wish to read; there a setting "calm" does the same.

## 7. States (s47-states)

- Two more, both optional in the format: `greeting` and `surprised`. Without them `speaking` and `confused` are shown.
- `greeting`: from the first sound the assistant makes in a session, an announcement included, until that turn ends.
- `surprised`: a new typed signal, `slot_gone`, when a time that was just agreed turns out taken. An interruption stays `listening`: whoever is interrupted should look attentive.
- `goodbye`: a new typed signal, `farewell`, when the closing line begins, in meetings and calls. Today the state comes only when the seat is already leaving, and nobody sees it.
- Each short expression has its own hold time in the driver's table, in place of the one for all.
- States come from typed events only. No rule looks for words of the other party to choose one.
- Expressions two to three times as strong, brows softer at rest, and each state has its own bearing: listening leans in and holds still, thinking looks away and up, sorry sinks, goodbye nods and lifts a wing.
- Accepted when the separate reviewer names at least 8 of 10 clips in 3D at 320 wide, and every one of greeting, listening, thinking, speaking and goodbye. The clips come from a played conversation with its real
  events, not from states set by hand.

## 8. The tile (s47-frame)

- Head and shoulders by default. The frame is found from the head bone and its points with their horns or hair, checked against every state so that nothing is cut in motion. A setting has
  head, half and whole; a character file may bring its own frame.
- The ring goes when the face itself moves. A small sign with the state stays in the name bar, together with the name and "(AI assistant)", which is never taken away.
- Still pictures keep the ring: they have nothing else.
- The background is a colour, a picture of the character's, or one of a few simple ones drawn by code. A still picture with a black square gets the background instead.
- The spoken mouth on a still picture is only drawn where the character says where its mouth is.

## 9. A 2D face from the start (s47-default-2d)

- It is the website's Doorway, from one source for both. Its shapes are ours. A script in the repository draws them as the pictures the layer format takes, and a test compares them, as with the icons.
- The arch keeps to the logo's rules: it does not turn, bend or change. Eyes, brows and the mouth move; the whole does not sway.
- It gets every state, the nine mouths, blink and gaze. Its 3D model comes with it, so a fresh install has all three drawings.
- New receptionists: 2D on the page at once, because the visitor's machine draws it; in meetings what the measurement allows (section 5). Receptionists from before keep what they show and are offered it.
- This changes "new assistants start with a picture" and the reading of D115 for the default face only; D193 says so. D66 stays: one plain default drawn from the logo, no character art.

## 10. An own one (s47-builder, s47-bring)

**Changed on 30 December (D212): s47-builder is dropped.** Characters are made in Flayr or elsewhere and brought in with s47-bring. What this document says about making one in Cardea no longer holds.

**Make (s47-builder).** A form on the page with a live picture: colours, eye and mouth style, brows, an accessory from a few, background. It starts from the Doorway's shapes. What is saved is an ordinary character,
not the logo. The page draws the layers as pictures, and the same choices make the 3D model from the same code. So who makes an own 2D face has its 3D version too. The form exists on the page only, with a written
exclusion from parity; what it makes goes in by the same operation as anything brought.

**Bring (s47-bring).** Files are dropped on the page: layered pictures or a 3D model. The page checks them on the visitor's side and shows them moving; nothing is sent until "Add". Then they go by a route of their own, as
bytes, within the limits the format already has, into a waiting folder outside the library. Adding needs the approval that a folder import needs; after a day without one the files are deleted. The approval shows a picture
from the files. Containers are checked as today, SVG and addresses inside are refused, picture metadata is dropped. Consent for a real person's likeness is asked for as it is for a folder.

A 3D version of somebody's other artwork is made elsewhere and brought (D66). Building bodies to choose from is PANT-3454.

## 11. One place (s47-choose)

- Under an assistant's "Face", first on the page: three large cards, "2D", "Your own 2D", "3D", each with its live picture in the shape of the meeting's tile. The one in use is marked.
- A press sets drawing and look. It changes no manner, name or voice, so it takes effect at once like today's switch, for the next session. Wearing another character stays where it is, with its approval.
- "Hear and see it": the assistant's voice says its opening line and the face speaks it, then a button per state. It runs the meeting's own drawing code in the page, with name bar, sign, frame and background. It does not
  imitate it.
- The Talk page keeps its present drawing. Poses, states and frame come from the shared script there; light and lens may differ.
- 3D says before the choice what this computer holds in a meeting, and offers to measure.
- 3D without a model says how to get one: the builder, a file, or a maker's link. No price is shown (D8).
- The Meetings page names the face that will go in.
- Drawing, look, frame, background and calm are operations on every surface (D27). None needs approval: they show files already let in.

## 12. The proof (s47-proof)

- A meeting of our own, two accounts of ours, each in a browser profile of its own. Nobody else.
- The guest records the assistant's tile, picture and sound, to a file on this computer, outside the repository. A script of ten minutes brings out every state: hello, a long question, silence, an interruption, something
  to refuse, a time that is gone, a booking that works, goodbye. First 3D, then 2D.
- Passes with 14 frames a second or more made by the assistant's machine, 12 or more received over the whole time, and no step down in either run; lips within 120 ms of the sound; the reviewer's names right on clips with
  the name bar cut away. A step down is a fail, however well explained.
- The guest and the recording run on another computer when the small device is tested. On the desktop they share it, and the numbers say so.
- This computer first, then the Pi, where heat and memory are noted too, run by whoever looks after it, at an hour with no calls.
- It books and joins a real meeting, so it runs only after the operator's go for that day.

## 13. Order

Rate, body, states and frame all change the camera's page script, so they are built one after another, not side by side.

1. `s47-look`, `s47-body`, `s47-states`, `s47-frame`: the 3D face is framed and alive.
2. `s47-rate`, `s47-measure`, `s47-chip`, `s47-packages`: it holds on small machines and says so. `s47-default-2d` can be built beside these; it touches the shapes and the library only.
3. `s47-bring`, `s47-builder`, `s47-choose`, then `s47-proof`. The chip on the small device is tried by hand after `s47-chip`, not first in the proof.

## 14. Risks

| Risk | What we do |
|---|---|
| Tests pass and it still looks dead | the recorder and a reviewer who sees no labels, in every story that changes the look |
| The face takes the machine from the voice | stepping down before speech; speech delay measured with and without a face |
| Bone weights make the payload larger | four small numbers per point; limit measured on the Pi |
| weston behaves differently per system | tried only where a device is; checked by the graphics name; Xvfb stays |
| Google changes its page | unchanged by this epic: the camera is handed over as before |
| Uploads | section 10 |

## 15. Open questions, with the default taken

1. May the core start with a moving 2D face and offer a builder (D66, D115)? Default: yes, as D193: the Doorway's own shapes only.
2. How long may a proof recording be kept? Default: on this computer until the operator has seen it, then deleted.
3. Does the ring go for moving faces? Default: yes.

## 16. Scale

Large in looks, medium in code: thirteen stories in an existing design. No structured outline; the grill takes its place, as in the last epics.

## 17. Coverage of the order

| Asked for | Story |
|---|---|
| a. chip, which one, fall back to 2D and say so | s47-rate, s47-measure, s47-chip |
| a. installer, setup, doctor, card kit | s47-packages, s47-measure; the kit by its owner, from the list |
| b. alive: lips, blink, gaze, brows, smile, thinking, sorry, surprised, head, breathing, wings, tail, body; five states different | s47-body, s47-states |
| c. head and shoulders with a background | s47-frame |
| d. default 2D at once | s47-default-2d |
| d. an own 2D, made or brought | s47-builder, s47-bring |
| d. its 3D version | s47-builder for a face made there; other artwork is brought as a model |
| d. switch and preview with voice | s47-choose |
| e. ten minutes in our own Meet, here and on the Pi | s47-look, s47-proof |

PANT-3454, PANT-3456 and PANT-3084 stay outside.

## 18. The grill, and what became of it

| Finding | Answer |
|---|---|
| G1 face or character | a look per drawing, apart from the character; the way down stays within one look |
| G2 steps at 10 under a limit of 12 | four fifths of each step's wish; a step down fails the proof |
| G3 Meet sends less by itself | the frames made are counted, not those sent on |
| G4 machines without a chip | still picture in meetings until measured; sizing gets numbers |
| G5 goodbye never seen | a typed signal when the closing line begins |
| G6 surprise | only the slot that is gone; interruption stays listening; hold times per state |
| G7 no vectors, no decoder | shapes are the source, pictures the result; the page draws; no re-encoding, metadata dropped |
| G8 two drawings | the preview runs the meeting's code; Talk shares poses only |
| G9 card kit, 3D version | one package list; the builder makes the 3D version of what it made |
| G10 order | measuring is a story before the chip; two large stories split; one after another in the page script |
| G11 speech first | gaps in its own sound; 50 ms judged in a test on limited cores |
| G12 upload | approval of a folder import, a waiting folder, a route of its own |
| G13 consent | exists, is used; PANT-2875 is a maker's side of it |
| G14 the website's Doorway | is the default, one source, the logo's rules kept |
| Notes | format document and its version belong to s47-states and s47-frame; an older Cardea refuses a file with the new fields and says so; recorder clips come from real events |

