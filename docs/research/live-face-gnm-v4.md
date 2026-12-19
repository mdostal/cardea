# Live faces on the Meet camera: GNM-v4 spike (PANT-3002)

Facts checked on 19 December 2026 from the model cards, the paper abstracts and the code repositories linked below. Nothing here was run on a machine yet: there are no measured numbers of our own, and the recorded Meet clip is still to be made (see [What is still open](#what-is-still-open)).

## What GNM-v4 is

"GNM-v4" is **Google's GNM (Generative aNthropometric Model) Head, version 4.0**. It is a parametric 3D model of the human head: a mesh whose identity, expression, head pose and eye pose are set by numbers. It covers skin, eyeballs, teeth, gums and tongue. It is the same kind of thing as FLAME, not a video generator.

| | |
|---|---|
| Maker | Google (paper by Ploumpis, …, Zafeiriou; 29 authors) |
| Paper | [GNM Head: A Generative aNthropometric Model of the human head](https://arxiv.org/abs/2607.23687) (v1 26 Jul 2026, v3 11 Sep 2026) |
| Code | [github.com/google/GNM](https://github.com/google/GNM), Python 3.12+, NumPy / JAX / PyTorch / TensorFlow; Mitsuba renderer for offline images |
| Weights | [huggingface.co/google/gnm-v4](https://huggingface.co/google/gnm-v4): `gnm_head.npz` and `gnm_openxr_head.npz` |
| Expression mapper | [huggingface.co/google/gnm-expression-mapper-v4](https://huggingface.co/google/gnm-expression-mapper-v4): a 2.58 MiB TFLite MLP from the 383 GNM expression coefficients to 68 OpenXR face-tracking blendshapes (63 face, 5 tongue); 0.046 ms per frame on CPU (Google's figure, AMD EPYC, 4 threads) |
| Licence | Apache 2.0 for code and weights; the cards allow academic and commercial use and add no use restrictions |
| Self-hosted | Yes, fully. No service, account or key |
| Cost | Free |

The public release on Hugging Face is very recent (posts about it date from 17 December 2026), which explains why a search for the name on 17 December found nothing.

### What it does not do

- **It takes no audio and makes no decisions.** Something else must produce the expression numbers every frame: from the conversation state (pleased, sorry, confused …) and from the speech (mouth shapes).
- **It has no look.** It is geometry plus UV coordinates; there is no skin texture, hair or clothing. Rendered as is, it is a grey or clay human head.
- **It is a human head only.** It cannot animate the dragon mascot from the first roster (D70) or any stylised 2D art.
- **The mapper goes one way.** It converts GNM expressions into OpenXR blendshapes, not the reverse. For our use the OpenXR head (`gnm_openxr_head.npz`, already rigged with the 68 OpenXR blendshapes and 4 joints) is the part that matters; the mapper is not needed.

### Evidence it runs in a browser

[gnm-face-studio](https://github.com/dawsonja/gnm-face-studio) (Apache 2.0, a community project) loads the GNM-v4 OpenXR head (17,821 vertices, 57 identity modes, 68 expressions, 4 joints) into Three.js and drives it from a webcam through MediaPipe in pure JavaScript, and claims 60 fps. The hardware for that claim is not given, and we have not run it.

## How it would fit Cardea

The Meet camera today (`apps/receptionist/src/adapters/channel/meet-browser/meet-page.ts`, s9-meeting-camera) draws a 1280×720 2D canvas at 15 fps inside the real-Chrome Meet page, switches still images on `character.state` events, and picks a mouth layer (A–H, X) from the loudness of the TTS audio. It needs no GPU.

A live face would be a second renderer in the same page:

1. **Load** a rigged 3D head into Three.js and draw it to the same canvas that `captureStream(15)` already sends to Meet.
2. **States to expressions:** each `character.state` maps to a fixed blendshape preset (for example pleased = smile + cheek raise, confused = brow raise + head tilt), eased over about 200 ms. Blinks and small idle head motion are added on top.
3. **Speech to mouth:** the in-page TTS audio drives the jaw and lip blendshapes. A first version uses the existing loudness meter (jaw open plus a few mouth shapes); a later one can use phoneme-level visemes.
4. **No delay on the voice path:** the renderer only reads the audio that is already playing, and audio is sent to Meet unchanged. If a frame takes longer than its budget (66 ms at 15 fps), or WebGL is missing, the page switches back to the still images for the rest of the meeting.

The character format already accepts 3D models (`CHARACTER_MODEL_FORMATS = gltf, glb, vrm` in `apps/receptionist/src/character/format.ts`, D70). That points to a better boundary than GNM itself:

- **The capability is "render the character's own rigged 3D model"**, for example `character.live-face`, chosen in settings and offered by the wizard only once it works. It works for any glTF or VRM model with blendshapes, so it also covers a dragon, as long as that model is rigged. VRM already names the standard expressions (happy, angry, sad, relaxed, surprised) and visemes (aa, ih, ou, ee, oh).
- **GNM-v4 is one way to make such a model**, done elsewhere (D66): the OpenXR head exported to GLB with its 68 morph targets, plus a skin texture painted onto its UVs. Cardea should not fit a GNM identity to the imported hero picture or generate a texture, because that is making character art (D66).

## Compared with 2026 talking-head video models

| | Kind | Speed (paper's figure) | Code and licence | Fit for Cardea |
|---|---|---|---|---|
| GNM-v4 (Google) | 3D head rig, driven by numbers | Mapper 0.05 ms per frame on CPU; the mesh is light enough for a browser (17.8k vertices) | Apache 2.0, code and weights public | Good for a rigged 3D human; needs a driver and a textured model |
| [Avatar Forcing](https://arxiv.org/abs/2601.00664) | Video from a portrait, reacts to the user's audio and motion | About 500 ms latency | Paper CC BY 4.0; no code release stated | Photoreal, but a GPU model with half a second of lag |
| [Mio](https://arxiv.org/abs/2512.13674) | Full digital-human stack (thinker, talker, face, body, renderer) | Not stated | No code linked; paper CC BY-NC-SA | Replaces our conversation engine, not a camera adapter |
| [FlowAct-R1](https://arxiv.org/abs/2601.10103) | Streaming diffusion video, full body | 25 fps at 480p, about 1.5 s to the first frame | No code linked; paper CC BY-NC-SA | Needs a large GPU; no usable licence |
| [Beyond Monologue](https://arxiv.org/abs/2604.10367) | Talking and listening video from two audio streams | Not stated | No code stated | Research only |

None of the video models has code we could run under a licence we could ship, and all of them need a GPU that the operator's machine does not have for this job (s9-meeting-camera chose "no GPU" on purpose). They would also turn one picture into a realistic moving face, which edges into making character art (D66).

## Summary against the ticket's questions

| Question | Answer | Status |
|---|---|---|
| What is it | Google GNM Head v4.0, a parametric 3D head model | Checked: model cards, paper, repo |
| Licence | Apache 2.0, code and weights | Checked: model cards |
| Self-hosted | Yes, no service | Checked |
| Cost | Free | Checked |
| Latency | Rendering a 17.8k-vertex blendshape mesh in Three.js should take a few ms per frame; it adds nothing to the voice path because it only reads audio already playing | **Not measured yet** |
| GPU | Browser WebGL; whether Chrome's software WebGL holds 15 fps on the operator's machine is unknown | **Not measured yet** |
| Quality | Untextured: a clay human head. Lifelike only with a texture made elsewhere | Checked from the repo and community viewer; no render of our own yet |

## Recommendation

**Conditional go, scoped smaller than "GNM-v4 for the characters":**

- **Go** for a build story that renders a character's own rigged 3D model (glTF / VRM with blendshapes) on the Meet camera, driven by `character.state` and the TTS loudness, with the still images as the fallback. GNM-v4's OpenXR head is the first test model for the human persona because it is free, Apache 2.0 and already rigged with 68 named blendshapes.
- **No-go** for animating the existing 2D art or the dragon with GNM, and for any of the 2026 video-diffusion models.
- The first step of that story is a measurement, not a feature: render the GNM OpenXR head in the Meet page at 15 fps on the operator's machine, record a clip with the operator's consent, and write the frame time into this note.

## Operator decision (19 Dec 2026)

- **Go** on the prototype story, filed as its own ticket.
- **Ember goes first.**
- **The model comes from a character maker, not Cardea** (D66): a textured, rigged model arrives through an adapter, `character.flayr` first. Until one is supplied, the prototype uses GNM's OpenXR head as its test model.
- **Recording the Meet clip** needs the operator present on their own desktop Chrome (never a container or headless browser), with the recording announced.

## What is still open

These move to the prototype story:

- **The recorded Meet clip**, made under the conditions above. It was not made in this spike.
- **Measured latency and frame time.** None yet.
