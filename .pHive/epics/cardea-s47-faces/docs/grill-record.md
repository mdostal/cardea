# Grill Record — cardea-s47-faces

**Source draft:** `.pHive/epics/cardea-s47-faces/docs/design-discussion.md`, with `research-brief.md`, `epic.yaml` and `stories/*.yaml`
**CONTEXT.md substrate:** not read in this pass (reduced fidelity)
**inconsistency_risk_signals:** present in `research-brief.md` (three; all touched below)
**round_number:** 1
**unresolved_count:** 0  (14 when written; answered in section 18 of design-discussion.md)
**Generated:** 2026-12-30

Read from code and documents only; nothing was run, built or measured. Code paths are below `apps/receptionist/src/` unless they begin with
another folder. `MB/` is `adapters/channel/meet-browser/`, `LF/` is `character/live-face/`. "Draft N" is a line of the design discussion.

## Summary

- Vocabulary mismatches: 1 finding (G1)
- Hidden assumptions: 6 findings (G3, G4, G5, G6, G7, G13)
- Unresolved tensions: 5 findings (G2, G8, G9, G10, G11)
- Convention violations: 2 findings (G12, G14)
- Posture mismatches: clean

IDs run from most to least serious across the categories.

## Vocabulary mismatches

- **G1 — "Face" is a way of drawing in the code, and a character on the three cards.**
  - Draft location: line 100 (section 11), "2D, ready now", "Your own 2D", "3D", "one press changes it"; line 32, "2D at 15 where the character has a 2D face".
  - Code: an assistant wears one character. Its face is `picture`, `2d` or `3d`, drawn from the files of that same character
    (`assistants/face.ts:10`, `faceOptions`). `assistants.face` changes the drawing at once. Changing the character is `assistants.set`, which is
    approval-required (`operations/ops/assistants.ts:244`; a browser can only ask, `control/ui/browser-operations.ts`, `assistants.set`).
  - The default 2D face is one character, an own 2D face is another, and a brought 3D model is a third (draft 90: "an ordinary character in the library"). So a
    card can change the character, and with it the persona and the voice where the assistant has none of its own. That is not one press today.
  - The same mix reaches the way down. 3D steps to 2D only when one character holds both the model and the layers. No story puts them in one character, so a
    brought model goes from 3D straight to the still picture.
  - Question for planner: does a card choose a character or a drawing of the worn character, and where does the 2D face under a 3D one come from?

## Hidden assumptions

- **G3 — The frames that leave a meeting are decided by Meet as well as by the machine, and the step down is final.**
  - Draft location: lines 30-33; s47-rate, first and second criteria; D192.
  - Code: the canvas asks for 15 frames (`MB/meet-page.ts:248`) and Meet gets a clone of that track (`own(cameraStream.clone())`, same file). The peer connection is
    wrapped only to hear incoming audio (`MB/meet-page.ts:814`, `MB/remote-audio.ts:196`). Reading the sender is possible there, but nothing does it yet.
  - Meet's own sender may send fewer frames for reasons that are not the machine: a weak uplink, a small or unseen tile, a camera switched off, nobody else in the
    room. This was not measured. The brief's fact 11 already shows Meet changing the size by itself.
  - Outside a meeting there is no such count. The page's 3D face draws straight to a visible canvas, with no captured track, and has its own rule: 12 frames over
    2 seconds, first a lower resolution, then the picture (`apps/operator-ui/src/live/LiveFace.tsx:15-16`). The brief and the draft do not mention it.
  - Why this matters: ten seconds of bad network would take the 3D face away for the whole meeting and be reported as "this computer drew only 9 frames".
  - Question for planner: how is "this machine cannot draw it" told apart from "Meet chose not to send it", and which rule holds on the page?

- **G4 — A moving face for every new receptionist lands on machines with no graphics chip.**
  - Draft location: line 85 (section 9), "on for new receptionists"; s47-default-2d, first criterion.
  - The brief measures 2D in software at 2.6 to 3.5 cores (fact 6). The advised server has 2 cores, the rented one 4 (`docs/deploy.md:20-21`). The sizing page counts a
    meeting seat at 5% of one core and says "CPU is rarely the limit" (`docs/install-server.md:183`, `:213`).
  - `scripts/install-server` installs no display and no graphics packages today, and a plain rented server has no render device for s47-chip to use.
  - A server nobody measured starts at the top step (line 34 covers only a measured one). It is then short from the first word, for ten seconds per step.
  - Why this matters: the usual hosted install would get worse speech by default, and the sizing promise becomes untrue. No story touches the sizing.
  - Question for planner: what does a new receptionist show on a machine without a chip that nobody has measured, and what does a meeting seat then cost?

- **G5 — The goodbye state comes when the assistant is already leaving, so no guest can name it.**
  - Draft location: lines 68-70 (goodbye must always be named); line 111 (goodbye is in the proof's script).
  - Code: `goodbye` is set by `session.ended` or the runtime's `ended` (`character/states.ts:10`). In a meeting the leaving line is spoken first, then the conversation is
    finished, then the seat leaves (`meetings/runner.ts:16-18`, `:1220-1233`). On closing, the state feed is cut and the page left at once (`MB/google-meet.ts:506-517`).
  - So the last words are shown as `speaking`. The nod and the lifted wing would show for a moment, or not at all.
  - The recorder of s47-look sets each state itself, so clips of goodbye will pass there although a meeting never shows it.
  - Question for planner: which typed event marks the start of the farewell, and which story adds it?

- **G6 — The two events behind `surprised` are not there in the form the draft needs.**
  - Draft location: line 67; s47-states, third criterion.
  - Code: `conversation.signal` knows `booked`, `ask_again` and `refused` only (`events/types.ts:179`). A slot that is gone is handled inside the booking and offers other times,
    with no signal (`booking/session.ts:731`). `barge_in` exists, but means `listening` today (`character/states.ts:19-20`), and the caller's speech keeps that state going.
  - Every interruption, also a short "yes" or a cough, would then look like a surprise. The draft wants an attentive listener in that moment.
  - One hold time covers all short expressions, 1200 ms (`core/main.ts:829`). A second and a half for one state, and "until that turn ends" for `greeting`, do not fit it.
  - "Nothing a caller says can set a state" does not hold as written: an interruption is the caller's speech, and `refused` follows from what they asked.
  - Question for planner: should an interruption show surprise or listening, and which story adds the missing event and the separate hold times?

- **G7 — The layer format takes no vectors, and the receptionist has nothing that decodes or draws pictures.**
  - Draft location: lines 83-84, "vectors in the layer format that exists"; line 90 (the builder); line 93, "pictures decoded and written anew".
  - Code: a layer is a file path, and only PNG, JPEG and WebP are accepted; SVG is refused (`character/format.ts:407`). The camera takes the same three as data
    addresses (`MB/camera.ts:48`). The check reads headers and does not decode (`inspectImageBytes`). No image library is among the receptionist's
    dependencies; the only SVG renderer in the repository belongs to `apps/operator-ui/package.json`.
  - The parts are body, eyes, brows and mouth. An accessory has no layer, nor has a brow or eye that must move by itself.
  - Why this matters: the builder has to make a full set of pictures somewhere, also when it is used from the command line, the API or MCP (D27).
  - Question for planner: are shapes a new part of the format or a source for pictures, and which process turns them into pixels and rewrites uploaded ones?

- **G13 — Consent for a real person's likeness is already built, and the plan treats it as missing.**
  - Draft location: line 11; line 95, "until that exists the page says that such a face cannot be added yet"; s47-own-2d, fifth criterion (PANT-2875).
  - Code: PANT-2894 is done (`.pHive/epics/cardea-s9-character/stories/s9-likeness-consent.yaml`). The format has `sheet.likeness.real_person` and `consent_ref`, and
    import refuses such a character without the reference (`character/format.ts`, `placementRefusals`; `character/library.ts`, `importIntoLibrary`). The Characters page
    shows it (`apps/operator-ui/src/screens/Characters.tsx:492`), and `docs/character-format.md:247-270` explains it.
  - Only the files of this epic name PANT-2875 in the repository. What it adds to the above is not said.
  - Why this matters: the page would refuse what the folder path accepts today with a consent reference.
  - Question for planner: what does PANT-2875 require beyond `consent_ref`, and should an upload be stricter than an import from a folder?

## Unresolved tensions

- **G2 — The ladder has steps at 10 frames, and the rule says under 12 is a failure.**
  - Draft location: lines 31-32; s47-rate, first criterion ("less than 12 frames a second leave for ten seconds, then the face goes one step down").
  - Read as written, "3D at 10" always sends fewer than 12, so ten seconds later the next step follows. "2D at 10" ends on the still picture the same way. Two of the
    five steps can never hold, whatever the machine does.
  - The proof asks for 14 frames "over the whole time" and at the same time allows explained steps down (line 112; s47-proof, second criterion). A step to 10 cannot be explained and
    pass. A still picture has no sensible rate at all.
  - The measured start ("the step that held there") uses the same unclear limit.
  - Question for planner: what is the limit on each step, and does a run that stepped down pass or fail the proof?

- **G8 — "The same tile" is promised for two separate drawings.**
  - Draft location: line 101 ("the drawing, frame and background that a meeting gets"); s47-choose, third criterion ("both draw the same tile; a test compares them"); D194.
  - Code: the page uses three.js and three-vrm, with a 20 degree lens, its own lights, its own framing and hanging arms for a VRM
    (`apps/operator-ui/src/live/face-scene.ts`, `FIELD_OF_VIEW`, `vrmRig`, `morphRig`). The meeting has its own small renderer with a 24 degree lens (`LF/renderer.ts:355`) and another
    framing rule (`LF/payload.ts:38`).
  - The page adds things the meeting lacks, such as a listening nod (`apps/operator-ui/src/live/face-motion.ts:10`). The name bar, sign and background exist only in the meeting's
    canvas code (`MB/meet-page.ts`). 2D is likewise page elements here and canvas there.
  - The draft shares the pose only. s47-body checks "the same pose", not the same picture.
  - Question for planner: does the preview run the meeting's drawing, or how different may the two pictures be for the comparing test to pass?

- **G9 — Two things in the order are ticked off in section 17 and stand in no story.**
  - Draft location: lines 149 and 152.
  - The card kit: named for s47-rate and s47-chip, but neither story's criteria mention it, and section 5 speaks only of installers, `cardea setup chrome` and the doctor.
  - "Its 3D version", that is, the operator's own face in 3D: named for s47-own-2d and s47-choose. What they give is a file brought from elsewhere or a maker's link
    (line 103). Nothing turns the own 2D face into 3D. "Take me to a maker for a new one" is a story of another epic that is still pending
    (`.pHive/epics/cardea-s20-live-picture-and-characters/stories/s20-flayr-new-character.yaml`). PANT-3454, the library of bodies, is put outside (line 155).
  - Why this matters: the epic can finish while the operator still misses two things they asked for, and the table says they have them.
  - Question for planner: which story delivers the card kit, and what does the operator get for "its 3D version": a story, or a plain "not in this epic"?

- **G10 — The order in section 13 and the dependencies disagree, and the measurement is used before it is made.**
  - Draft location: line 118 against `epic.yaml`.
  - Side by side in the text: `s47-rate` with `s47-chip`, `s47-body` with `s47-states`. In `epic.yaml` each second one waits for the first.
  - "They touch different files, except the driver" does not hold. The present rate rule lives in the driver file (`LF/driver.ts`, `createFrameBudget`), and rate, body, states and frame all
    change `MB/meet-page.ts`, most of it one function.
  - s47-rate starts at the step measured on this machine. The doctor's measurement of 3D and 2D is a criterion of s47-chip, which comes later. s47-choose shows and starts that
    measurement, and does not depend on s47-chip.
  - Today's doctor only starts Chrome and closes it (`core/meeting-doctor.ts`, `seatChecks`; `MB/attach.ts`, `proveDisplay`). It draws nothing and names no graphics.
  - Two stories are each several pieces of work. s47-chip: a display adapter, a check that proves the chip, a measuring doctor, two installers, setup. s47-own-2d: a builder, an upload on every
    surface, a checker, and re-encoding of pictures and models.
  - Question for planner: which story owns the measurement, and in which pieces are s47-chip and s47-own-2d reviewed?

- **G11 — "The sound goes first" has no signal behind it, and its criterion compares with something not there.**
  - Draft location: line 38; s47-rate, sixth criterion ("speech is not later with a face than without one by more than 50 ms at the median, or the face steps down").
  - The only trigger described is the frame rate. A face can hold 15 frames and still take the cores that listening and speaking need.
  - In a live meeting there is no "without a face" to compare with. In a test there is, but then "or the face steps down" lets a late voice pass whenever the frames drop too.
  - The draft does not say which moment of speech counts: first sound of the answer, gaps inside it, or hearing the caller. It does not say on which machine 50 ms is judged.
  - Question for planner: what does the running assistant watch to see that speech suffers, and on which machine is the 50 ms tested?

## Convention violations

- **G12 — An upload of face files does not fit the approval and size rules as they are.**
  - Draft location: lines 91-94; s47-own-2d, fourth criterion ("the approval that adding a character needs today").
  - There is no single approval today. Into the library from the linked maker, the catalogue or the default needs a confirmation. From a folder, or onto a receptionist, needs approval
    (`operations/ops/character.ts:369`). An upload is neither.
  - The page must show the face moving before it is added. So the files are held somewhere before anyone approves, and a person approving elsewhere sees only words.
  - An operation takes 64 KiB unless it says otherwise (`control/api/plugin.ts:141`), and the largest limit in use is 8 MiB (`operations/ops/knowledge-facts.ts:408`). A model may be 50 MiB, an image
    10 MiB (`character/format.ts`), and a third more as text in JSON.
  - "A model read only by our own reader" is not how the page works. The listener checks the file's container and outside addresses, then sends the original bytes
    (`http/character-model.ts:85-97`), which three.js reads (`face-scene.ts`, `rigOf`). Pictures inside a model are not rewritten by "pictures are written anew".
  - Question for planner: which approval class is an upload, where do the files wait until then, and does "our own reader" cover the page's preview?

- **G14 — A default face with eyes, brows and mouths already exists on the website, and the draft's version meets rules it does not name.**
  - Draft location: line 16 ("what exists"); lines 83-86; s47-default-2d.
  - Code: the website has the doorway with four eye pictures, three brows and six mouths, moved by the shared driver, and a 3D view of it (`site/index.html:56`,
    `apps/operator-ui/src/site-face/face.ts`, `doorway-model.ts`). It was made in `s31-site-face`. The draft does not mention it, so the product could end with two different Doorways.
  - The logo rules say "Do not redraw it" and "no ... rotation or animation of the arch" (`.pHive/brand/logo/README.md`). The site face keeps the arch still for that reason. The draft gives the
    default "a small sway", and the builder offers other colours and accessories.
  - D115 calls moving faces extra features that are measured side by side before either is recommended. `s20-assistant-face` fixed "New assistants start with a picture", and `DEFAULT_FACE`
    is `picture` (`assistants/face.ts:13`). `epic.yaml` proposes D192 to D195, and none of them says that this changes.
  - Question for planner: is the site's Doorway the default face, which logo rules apply to it, and which decision changes the starting picture?

## Notes

Small things, no answer needed one by one.

- The reviewer names states "without a sign" in the proof, but s47-frame keeps the sign in the name bar of every meeting, so the recorded tile shows it.
- New fields (`greeting`, `surprised`, a frame, bone names, the mouth's place) come from three stories. The format is strict and has version 1 only (`character/format.ts:235-236`), so an older
  Cardea refuses a file that uses them. No story names `docs/character-format.md`.
- The camera script and the face kit do nothing on a page that is not Meet's (`MB/meet-page.ts:203`, `LF/index.ts:82`). s47-look and the measuring doctor both have to get past that.
- s47-look sends over a local connection. It shows neither Meet's scaling nor its tile, so "as the other guest does" is closer to "as it leaves".
- In the proof, guest, recorder and assistant share one computer. The recording takes from the same cores the face is judged on.
- The attach rules allow no test switch on Chrome's command line (`MB/attach.ts:5-7`). Whether a graphics switch counts as one is not said.
- s47-chip is merged with only software proof on Arm; the chip itself is proven in the last story.
- "Calm", the frame, the background and the 2D frame are settings, but no story names the operation or says whether a change needs approval.
- The one display is shared by every receptionist (`MB/display.ts`, `holdDisplay`). Two meetings at once are measured nowhere.
- The meeting's own opening announcement is fixed text said by code. Whether that is "the first thing the assistant says" for `greeting` is not said.
- `goodbye`'s lifted wing and the tail need bones that the repository's test figure must also have. Only the outside example dragon is said to get a tail.
