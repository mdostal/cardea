# Design discussion: faces end to end

Epic `cardea-s47-faces`, ticket PANT-4434. 30 December 2026. Ordered by the operator that morning. The facts are in `research-brief.md`.

## 1. Goal

An assistant has a face on the page, on calls in the page and in meetings. There are three to choose from: a 2D face that is there at once, a 2D face the
operator made or brought, and a 3D face that is alive. A guest who sees it can tell what it is doing. It holds its frame rate on a desktop and on a Pi,
and where it cannot, it steps down and says so.

Not goals: prices and plans (D8, the wrapper product), generating art, a real person's likeness (PANT-2875 first), faces in Zoom and Teams (their ways in are not
decided), recorded animations.

## 2. What exists

The 2D and 3D drawing, the driver for lips, blinks, gaze and head, the switch per assistant, the character format and its import, and the canvas camera in Meet.
This epic fills gaps in them. It does not start again.

## 3. First, a way to look (s47-look)

Stories 3428 to 3432 passed their tests and still looked nearly still to a person. So the first story builds the eye: the camera page is sent over a local
connection to a second page, which records what arrives. Out come a video, a sheet with a picture per state, the frame rate that arrived, the cores, and how
much moved in which part of the figure. It runs with a test figure in the repository and, by a path, with any character outside it.

"Named without a word" is judged by somebody who did not build it: a separate reviewer gets the pictures shuffled, without sign or ring, at 320 wide, and names each
state from the list. Short clips of three seconds, not single pictures, because some states are a movement.

## 4. The real rate, and stepping down (s47-rate)

- Measured on frames that leave: the sender's statistics in a meeting, the canvas track's frame count elsewhere. Script time stays as a hint only.
- Below 12 frames a second of the wished 15, for ten seconds, is "cannot hold it". Ten good seconds at the start of a face do not count as proof.
- The order down: 3D at 15, 3D at 10, 2D at 15 where the character has a 2D face, 2D at 10, still picture. A step takes effect without a black frame.
- One step at a time, and never up again during the same meeting: going back and forth looks worse than the smaller face.
- A machine without a chip starts at the step that was measured there, not at the top. The measurement is made by the doctor and kept with the name of the graphics
  and of the display.
- What was got is said in three places: the live view, the doctor and the face's page. In plain words: "3D, drawn by the graphics chip, 15 frames a second", or "2D instead of
  3D: this computer drew only 9 frames a second".
- The sound goes first. When the machine is short, a face steps down before speech suffers.

## 5. The chip (s47-chip)

- One more display adapter, `weston-headless`: weston with its GL drawing and Xwayland, a private runtime folder, as gamescope has. Chrome stays an ordinary window on X11.
- `auto` tries gamescope, then weston, each only where there is a render device it may open, then Xvfb. A display that starts but gives only software drawing is not taken for one with
  the chip: the name that WebGL reports decides, and the next one is tried.
- Which Chrome switch is needed is found out per device and only given where the default does not find the chip.
- The installers and `cardea setup chrome` name the missing packages, and the server installer installs them; the service user joins the groups that own the
  render device. On a computer of the operator's own nothing is installed or added to a group without a yes.
- The doctor says: display, graphics name, frames for 3D and 2D, what is missing, and the command that brings it.

## 6. A body that is alive (s47-body)

- The motion script gives a pose for named parts: body, neck, head, left and right wing or arm, and a tail of one to four bones. The page and the meeting both ask it. A model without a part
  simply lacks it.
- The meeting's drawing gets true bone weights, four per point, and a list of bones. `aHead` goes.
- Breathing always, at rest slower than while speaking. A sway of the body behind the head by a moment. Wings settle, open a little at a greeting, and fold for "sorry". The tail follows
  the body. All small: this is somebody sitting at a desk, not a show.
- Parts are found by their names in the file, with a table in the character file for models that name them otherwise. In a VRM person the standard bones are used.
- Tail bones are added to the example dragon by its own build script, outside this repository. The code only reads bones.
- Limits per joint are in the script, so that no pose can fold a model into itself.
- With "reduce motion" on, the page shows expressions without sway. A meeting has no such wish to read; there a setting "calm" does the same.

## 7. States (s47-states)

- Two more: `greeting` and `surprised`. Both optional in the character format: a character without them shows `speaking` for a greeting and `confused`'s raised brows for a surprise, and is
  still valid. A character file of today stays valid.
- `greeting` is the first thing the assistant says in a session, held until that turn ends. `surprised` is a short reaction, for a second and a half, to something typed as a surprise by code, not guessed from
  words. The events that lead there: the other side interrupts, or the calendar slot just agreed is gone. Nothing a caller says can set a state.
- Expressions two to three times as strong, brows softer at rest, and each state has its own bearing: listening leans in and holds still, thinking looks away and up, sorry sinks, goodbye
  nods and lifts a wing.
- Accepted when the separate reviewer names at least 8 of 10 clips in 3D at 320 wide, and every one of greeting, listening, thinking, speaking and goodbye.

## 8. The tile (s47-frame)

- Head and shoulders by default. The frame is found from the head bone and its points with their horns or hair, checked against every state so that nothing is cut in motion. A setting has
  head, half and whole; a character file may bring its own frame.
- The ring goes when the face itself moves. A small sign with the state stays in the name bar, together with the name and "(AI assistant)", which is never taken away.
- Still pictures keep the ring: they have nothing else.
- The background is a colour, a picture of the character's, or one of a few simple ones drawn by code. A still picture with a black square gets the background instead.
- The spoken mouth on a still picture is only drawn where the character says where its mouth is.

## 9. A 2D face from the start (s47-default-2d)

- D66 says the core ships one plain default drawn from the logo and makes no art. Proposed D193 keeps that and gives the default a face: the doorway with two eyes, brows and a mouth, made of our own few
  shapes as vectors in the layer format that exists. Rights are clear, since we draw it.
- It has every state, the nine mouths, blink, gaze and a small sway, and is on for new receptionists. Receptionists from before keep what they show and are offered it.
- It is recognisably the product, not a person, and not somebody's mascot.

## 10. An own one (s47-own-2d)

- The builder changes the same shapes: colours, eye and mouth style, brows, a few accessories, background. It is a form with a live picture. What it makes is an ordinary character in the library.
- Bringing one: files dropped on the page, a layered 2D face as pictures or a 3D model, with a checker that says per part what is there and what is missing in plain words, and shows it moving. The
  typed folder path stays for the command line.
- Uploaded files are data from outside: size and count limits, pictures decoded and written anew, no SVG taken from outside, a model read only by our own reader. The upload is an operation like any other, on the operator
  listener only.
- "This shows a real person" asks for the consent that PANT-2875 describes, and until that exists the page says that such a face cannot be added yet.
- Links to makers stay as they are. Cardea calls nothing that costs money.

## 11. One place (s47-choose)

- Under an assistant's "Face": three large cards, "2D, ready now", "Your own 2D", "3D". Each shows its live picture in the shape of the meeting's tile. The one in use is marked; one press changes it.
- Below, "Hear and see it": the chosen voice says the assistant's own opening line and the face speaks it, then a button per state. It uses the drawing, frame and background that a meeting gets.
- 3D says before it is chosen what this computer can hold, from the doctor's measurement, and offers to measure when there is none.
- 3D without a model says how to get one: bring a file, or a maker's link. No price is shown (D8).
- The Meetings page names the face that will go in. Changes take effect for the next session, not in the middle of one.
- Every setting is an operation in the command line, the API and MCP too (D27).

## 12. The proof (s47-proof)

- A meeting of our own. The assistant from its seat, a second account of ours as guest, in a browser profile of its own. Nobody else.
- The guest records the assistant's tile, picture and sound, to a file on this computer, outside the repository. A script of ten minutes brings out every state: hello, a long question, silence,
  an interruption, something to refuse, a booking that fails and one that works, goodbye. First 3D, then 2D.
- Passes with 14 frames a second or more as the guest receives them over the whole time, no unexplained step down, lips within 120 ms of the sound, and the reviewer's names right.
- This computer first, then the Pi, where heat and memory are noted too. On the Pi it is run by whoever looks after it, at an hour with no calls.
- It books and joins a real meeting, so it runs only after the operator's go for that day.

## 13. Order

1. `s47-look`, then side by side `s47-rate` with `s47-chip`, and `s47-body` with `s47-states`: they touch different files, except the driver, which belongs to `s47-body`.
2. `s47-frame` and `s47-default-2d`.
3. `s47-own-2d`, `s47-choose`, `s47-proof`.

After each step something works that did not before. The dragon in 3D, framed and alive, is there after `s47-frame`, before the page is new.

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

1. May the core draw a default 2D face and offer a builder (D66)? Default: yes, as D193, made of simple shapes only.
2. How long may a proof recording be kept? Default: on this computer until the operator has seen it, then deleted.
3. Does the ring go for moving faces? Default: yes.

## 16. Scale

Large in looks, medium in code: ten stories in an existing design. No structured outline; the grill takes its place, as in the last epics.

## 17. Coverage of the order

| Asked for | Story |
|---|---|
| a. chip, which one, fall back to 2D and say so; installer, setup, doctor, card kit | s47-rate, s47-chip |
| b. alive: lips, blink, gaze, brows, smile, thinking, sorry, surprised, head, breathing, wings, tail, body; five states different | s47-body, s47-states |
| c. head and shoulders with a background | s47-frame |
| d. default 2D, own 2D, its 3D version, switch and preview with voice | s47-default-2d, s47-own-2d, s47-choose |
| e. ten minutes in our own Meet, here and on the Pi | s47-look, s47-proof |

PANT-3454, PANT-3456 and PANT-3084 stay outside.
