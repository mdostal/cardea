# Research

Committed research studies that back the decisions in `docs/deep-dive/02-decisions-and-open-questions.md`. Each study states the date its facts were checked; prices and versions change.

| Study | Topic | Related decisions |
|---|---|---|
| [voice-runtime-comparison.md](voice-runtime-comparison.md) | Voice runtime options (LiveKit Agents, Pipecat, OpenAI realtime, carrier-run speech, hosted platforms, home-built), costs, adapter order, meeting reuse, and how to A/B test runtimes | D31, D34, D35 |
| [conversation-safety-test-catalogue.md](conversation-safety-test-catalogue.md) | The 37-case adversarial test catalogue, the monitor requirements, the three-layer defence and how the catalogue is run against every runtime and model pair | D38, D41, D42 |
| [email-presentation-study.md](email-presentation-study.md) | How an assistant should present itself in email: disclosure, signature wording and mailbox, from published sources and a simulated panel; the operator's decision is pending | D36 |
| [memory-study.md](memory-study.md) | What a receptionist should remember with: mem0, Graphiti, Hindsight, a card per caller and Mnemosyne with layers, tried on invented callers; the operator's decision is pending | D53 |
| [linkedin-gmail-channels.md](linkedin-gmail-channels.md) | LinkedIn and Gmail as channels: the ways in, what each costs and risks, staying out of another tool's conversations; the operator's decision is pending | D54, D55 |
| [carriers.md](carriers.md) | US phone carriers: number and minute prices, streaming or SIP, verification, attestation and ownership; independents first, SignalWire recommended after Plivo | D40, D71 |
| [company-assistant.md](company-assistant.md) | The company assistant: what the company profile holds, capture paths, values in the secrets store and references in knowledge, access rules, threats, open questions and later stories | D58, D73, D74 |
| [ariadne-judge.md](ariadne-judge.md) | The operator UI mapped and measured by Ariadne at desktop and phone sizes: the five main flows before and after, dead ends, contrast in light and dark, the fixes, Ariadne's gaps; the map in `ariadne/` | D46, D76 |
| [keyboard-walk.md](keyboard-walk.md) | The five main paths of the operator UI with the keyboard only and what a screen reader is given: what was found, what was repaired and what was not tested | D46, D76 |
| [persona-sim.md](persona-sim.md) | Thirty simulated operators run the install and the setup wizard: findings ranked by how many hit them, the order they expected, what was fixed and confirmed by a rerun, and what remains to be filed | D75, D76 |
| [site-personas.md](site-personas.md) | The website measured by Ariadne at phone and desktop sizes in light and dark and read by thirty simulated visitors, four passes: findings, group scores, fixes between passes and what remains | D150 |
| [layered-talk.md](layered-talk.md) | A quick front model with a deep thinker behind it, before and after on six callers with real models: scores, time to the first word, cost, which deep model, and what Gemini Live still needs | D38, D134 |
| [model-study/](model-study/README.md) | The receptionist model study: language models, transcribers, voices and realtime models on the same screening calls, rerun with `npm run model-study` under a spend cap; the wizard's model step reads `latest/` ranked by profile | D16, D29, D45 |
| [live-face-gnm-v4.md](live-face-gnm-v4.md) | Live facial expressions on the Meet camera: what Google's GNM-v4 head model is, how a rigged 3D character would be driven from the conversation states and the TTS audio, and 2026 talking-head video models compared; conditional go, clip and measurements still open | D65, D66, D67, D70 |
| [live-face.md](live-face.md) | The live face on the Meet camera: the character's rigged model drawn by state and voice, the stand-in GNM test head, frame times idle and on a busy host, and when the camera falls back to the stills | D65, D66, D67 |
| [base-bodies.md](base-bodies.md) | Base bodies as the default talking 3D character: suppliers shortlisted with licence terms (Seed-san, VRoid Studio, MPFB2, MetaPerson, Avaturn and the ruled-out ones), what a body must carry, how a library fits D65/D66; the operator's choice of partner is pending | D65, D66, D70 |
| [starter-gallery.md](starter-gallery.md) | Sources of ready 2D and 3D characters for the starter gallery (Seed-san, Open Source Avatars, Kenney, Quaternius, Open Peeps, Humaaans, DiceBear, VRoid Hub, Sketchfab, Fab, OpenGameArt, LPC): licence for commercial use, change, redistribution and credit, read on each source's page, referral programmes, the ones left out and what the bundled catalogue lists | D66, D67 |
| [windows-install.md](windows-install.md) | Cardea on Windows without Ubuntu or a terminal: what breaks natively (file and line), a simulated win32 test run, a per-user installer, the desktop app and a packaged WSL compared on effort, size, first-open warning and signing cost, and ten ordered tickets | D9, D77, D135 |

Further studies will be added here: meeting bots.
