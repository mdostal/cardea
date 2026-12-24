---
epic: cardea-s20-live-picture-and-characters
ticket: PANT-3361
round_number: 1
source_draft: docs/plan.md, first draft (commit d6ba5568)
base: origin/dev e8d38f83
generated: 2026-12-23
reviewer: the author, grilling their own draft; no independent reviewer has read it
unresolved_count: 5
---

# Grill record: the live picture and characters in the UI, round 1

The first draft was checked against `CLAUDE.md`, the locked decisions (D8, D27, D41, D47, D53, D65 to D67, D93, D108), the Flayr plan of PANT-3362 (firefly-events/flayr PR 6292) and the code on `dev`. 14 findings: 9 changed the plan or a story, and 5 can only be settled by the operator.

| # | Finding | Severity | Answer |
|---|---|---|---|
| G1 | A guest who renames themselves to an allowed person's name would get their own tile shown, or allow for someone else. | blocker | An allow is kept against Meet's participant id for the tile, not the name; two tiles with one name are both unknown and not drawn (plan 4.3, S20.24). |
| G2 | Captions mishear. "Show my video" heard from a line that was not it would show someone who never agreed. | blocker | Phrases are matched by fixed code, never the model; a spoken allow is confirmed aloud and in the chat; allowing is strict, stopping is loose (plan 4.3, S20.31). |
| G3 | A screenshot of the Chrome window would contain every tile before any check, and a bug in the crop would leak. | blocker | The page composes the picture from the tiles it is allowed to draw; it never takes a window screenshot. Unknown tiles are grey cards (plan 4.3, S20.21). |
| G4 | Pictures on the typed event stream would be stored with the call (D47 stores events) and returned over the API and MCP. | should fix | Pictures and sound go on their own media routes on the operator listener, latest frame only, in memory; only a `media.available` event goes on the stream. A written parity exclusion says why they are not operations (plan 4.1, rule 7.1). |
| G5 | A frame type reachable from the engine or a model adapter would make "not read by a model" a promise rather than a rule. | should fix | The frame type lives in a live-media module that `packages/conversation` and the model adapters do not import; an import test fails otherwise (S20.05). |
| G6 | "With its voice" could mean the room's sound too. That is other people's voices on another device, which the ticket's consent rule does not cover. | tension | This epic plays only the character's own voice. Hearing the room is decision 3. **Open.** |
| G7 | A speech-to-speech runtime (Gemini Live) makes its audio itself; there is no Cardea TTS step to tee on a phone call. | should fix | In the Meet seat the voice is taken from the page's own outgoing track; elsewhere only where the runtime hands audio to Cardea, and the UI says when it cannot (plan 4.2, S20.12). |
| G8 | Characters live under a receptionist and assistants wear "the character of receptionist X". Giving a new character to an assistant would mean installing it on a role first. | blocker | An install-wide character library; assistants point at a character id; a migration moves installed characters in and de-duplicates identical ones by content hash (plan 5.1, s20-character-library). |
| G9 | A `return_to` allowlist cannot list self-hosted installs at unknown addresses; a wildcard reopens the open redirect the Flayr plan found. | blocker | A device-code link (RFC 8628) with no return address; loopback redirect only as a fallback that just tells the UI to check (plan 6.2, 6.4). Flayr ticket PANT-3385. |
| G10 | D41: entering a secret needs a person at the terminal. A key handed over by Flayr after a browser approval skips that. | tension | (a) hold it for `cardea approve`, or (b) proposed D112: a read-only key from a maker's device-code link counts as entered by the operator. **Open (decision 1).** |
| G11 | Device-code links can be phished: someone sends the operator a code and gets the key. | tension | Read-only character scope, the Flayr page names "Cardea on *machine*", the code lives 10 minutes, and the key can be revoked from either side. Accepted risk, recorded. |
| G12 | Flayr gives free accounts no API quota; polling and export from a free account that bought a base character would 429. | should fix | Part of the Flayr ticket: link endpoints and export for a link-made character work on such an account; Cardea polls only while the screen is open, every 30 s, at most 2 h (plan 6.4). |
| G13 | `character.import` is approval-required today; making the library import a confirmed operation changes the pinned approval list. | tension | Importing changes no call until an assistant wears it, and wearing stays approval-required. **Open (decision 6).** |
| G14 | Showing a guest's video may need more than their word in some places, and "they allowed" must be provable later. | tension | Off by default; turning it on is approval-required; who allowed and when is an event on the call (no picture). Legal fit is the operator's; decisions 2 and 4 set how it is asked. **Open.** |
