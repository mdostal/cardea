---
epic: cardea-s20-live-picture-and-characters
ticket: PANT-3361
status: backlog (one author; grilled once, see grill-record.md; the operator has not reviewed it)
starts_after: cardea-s17-assistants-and-roles (PANT-3333, PANT-3338 merged); the Flayr half also waits for PANT-3362 in the Flayr repo
decisions: D8, D10, D27, D38, D41, D45, D47, D52, D53, D65, D66, D67, D93, D108, proposed D112
generated: 2026-12-23
base: origin/dev e8d38f83
---

# The meeting picture and the character in the live view, and characters managed in the UI

## 1. What the operator asked for

Right after the first setup (PANT-3336), three things:

1. **Live view.** While Cardea is in a meeting, the operator sees the meeting picture and the character as it is on camera at that moment, and hears its voice, beside the running text. Reuse the event stream and `CharacterPanel`.
2. **Characters in the UI.** See each assistant's character, change it, preview its voice and expressions, and give it to an assistant (PANT-3338 gave an assistant its own voice, meeting name and look).
3. **Flayr.** Link an account in one step, pick a character, import, refresh; and "make a new one", which opens Flayr's new-character page and brings the result back. The one-time purchase is PANT-3362 in the Flayr repo; Cardea never charges (D66).

And one rule: what other people show on camera reaches the operator only when they allow it, and is not stored by default. Reading guests' video with a model is not part of this epic (its own backlog item).

## 2. What is there today (origin/dev e8d38f83)

| Piece | Where | What it does now |
|---|---|---|
| Event stream (D47) | `apps/receptionist/src/events/types.ts`, `control/events-stream/plugin.ts` (`GET /api/v1/events/stream`, op `calls.events`), `apps/operator-ui/src/api/events.ts` | Server-sent events on the operator listener, bearer header, `read_sensitive` scope; typed text events only (turns, actions, `character.state` with one of eight states, recording, takeover, `meeting.state`). No pictures, no sound, no media URLs. |
| Live view | `screens/LivePanel.tsx`, `live/CharacterPanel.tsx` | Transcript, takeover bar, meeting bar, and a character panel that redraws the character's still for each `character.state` event, with a state badge. It draws its own copy; it never sees the real camera. |
| Meet seat | `adapters/channel/meet-browser/` (`meet-page.ts`, `camera.ts`, `remote-audio.ts`, `ears.ts`) | Real Chrome on a separate display. The page draws the character on a 1280x720 canvas at 15 fps and hands it to Meet as the camera; it reads the room's sound for listening. It takes no picture of the room. |
| Hosted bot | `adapters/channel/meet-hosted/` | Recall.ai; Cardea asks it to record no video and keep nothing (`retention: null`, `video_mixed_mp4: null`). No picture comes back. joinly is still the Zoom and Teams path (D67). |
| Character screen | `screens/Character.tsx`, `CharacterVoices.tsx` | Per receptionist: the gallery, placing images on states (a pending approval), background, and voice samples (`character.sample`, PANT-2918). With no character it says "Import a character from the terminal". No import, no refresh, no Flayr, no assistants. |
| Browser allowlist | `control/ui/browser-operations.ts` | A paired browser may call `character.gallery`, `character.voices`, `character.sample` and request `character.place`. No `assistants.*` and no `character.import` or `refresh`. |
| Characters on disk | `character/store.ts` (`characterDirOf(home, slug)`) | One installed character per receptionist, under that receptionist's directory. |
| Assistants | `assistants/model.ts` (`characterOf`, `voice`, `meetingName`), op `assistants.set` | An assistant wears the character *installed on some receptionist* (`characterOf: <receptionist slug>`). There is no list of characters of its own. `assistants.set` is approval-required. |
| Flayr | `adapters/character/flayr.ts`, `flayr-http.ts`, `wizard/apply.ts` | Reads `/api/v2/characters/{id}`, `/bible` and `/assets` (endpoint hardcoded) with a key typed in the terminal wizard, stored as a secret of one receptionist; the character id is typed as text. No list, no picker, no link flow, no way back from Flayr. `character.refresh` re-imports the stored Flayr id and runs only at a terminal prompt. |
| Character operations | `operations/ops/character*.ts`, `assistants.ts` | `character.gallery`, `show`, `validate`, `voices`, `sample`, and the approval-required `import` (folder or `--default` only), `place`, `refresh`, `remove`; `assistants.list`, `assistants.set` (approval-required), `assistants.remove`. The approval list is pinned in `test/control/approval-surfaces.test.ts`. |

## 3. Shape of the epic

Four tracks. The live view and the character tracks do not depend on each other; the Flayr track sits on the character library.

```mermaid
flowchart LR
  accTitle: s20 tracks
  accDescr: Live view, characters and Flayr tracks, and the rehearsal that closes the epic
  subgraph V[Live view]
    V1[s20-camera-mirror] --> V3[s20-live-layout]
    V2[s20-voice-listen] --> V3
    V4[s20-room-picture] --> V5[s20-guest-allow]
    V5 --> V3
  end
  subgraph C[Characters]
    C1[s20-character-library] --> C2[s20-characters-screen]
    C2 --> C3[s20-give-to-assistant]
  end
  subgraph F[Flayr]
    F1[s20-flayr-link] --> F2[s20-flayr-pick-import]
    F2 --> F3[s20-flayr-new-character]
  end
  C1 --> F2
  V3 --> R[s20-rehearsal]
  C3 --> R
  F3 --> R
```

## 4. Live view

### 4.1 The character as it is on camera

`CharacterPanel` today guesses: it draws the still for the latest state. The ask is "as it is on camera now", which includes the live face (PANT-3170), the mouth, the fall-back to stills and the camera-off fall-back.

- The Meet page already owns the canvas. It also sends a small copy of that canvas (at most 2 frames a second, 320x180 JPEG, about 10 KB each) over the existing page bridge to the receptionist process.
- The receptionist keeps only the latest frame per conversation, in memory, and serves it on the **operator listener only**, as its own authenticated media route (`/api/live/<session>/camera`), never on the public listener. It is not written to disk and not put on the event stream (the event stream stays typed text and is stored with the call; a picture is neither).
- The event stream gets one new typed event, `media.available` (`{camera: bool, room: bool, voice: bool}`), so the UI knows what it may ask for. Stored with the call like any event; it holds no picture.
- `CharacterPanel` shows the live frame when there is one and falls back to its own drawing when there is none (phone calls, joinly, the hosted bot, an older seat), with a label saying which ("On camera now" or "Drawn from its state").

This is Cardea's own output; no one else's consent is involved.

### 4.2 Its voice

"With its voice" is read as: the operator can hear what the character says, as it says it.

- In the Meet seat the page already holds the outgoing voice as a WebAudio track. A `MediaRecorder` on that track (Opus, 500 ms chunks) sends it over the page bridge, and the receptionist relays it on a per-session audio route on the operator listener (`/api/live/<session>/voice`), live only, not stored (a call recording, where on, is its own setting and is unchanged). For phone calls and the other seats, the same route is fed from the runtime's outgoing audio where the runtime hands it to Cardea; a speech-to-speech runtime that keeps its audio to itself shows "Not available for this call".
- The UI plays it only after the operator presses "Listen" (browsers block sound that starts by itself, and an open phone in a pocket should not start talking).
- Hearing **the room** (the other people) is a different thing: it is other people's voices sent to another device. It is not part of this story; decision 3 in section 9.

### 4.3 The meeting picture

The Meet page takes a picture of the meeting it is in and sends it like the camera copy: at most 1 frame a second, at most 640x360, latest frame only, in memory only.

**What other people show is shown only when they allow it, and the code enforces that inside the page, before any pixel leaves the browser:**

1. The page composes the picture itself from Meet's participant tiles (`video` elements and their name labels), never from a screenshot of the window. A tile is drawn only when its participant is on the allowed list for this meeting; every other tile is drawn as a grey card with the name Meet shows. Cardea's own tile (the character) is always drawn.
2. A screen share is drawn only when the person sharing it is allowed (decision 2).
3. If the page cannot tell whose tile it is (layout changed, label missing, two people with one name), that tile is not drawn. Unknown means not allowed.
4. An allow is kept against Meet's participant id for the tile, not the display name, so renaming yourself to someone else's name allows nothing. A rename of an allowed participant keeps the allow; a second participant with the same name makes both unknown until one leaves.
5. The allowed list lives in memory for the meeting and dies with it. It is not stored with the call, apart from an event saying who allowed and when.

**How people allow it** (`s20-guest-allow`):

- Off by default, per role, as a setting: `meetings.room_picture` = `off` (default) | `ask`. Turning it to `ask` is approval-required (D41): it changes what leaves the meeting.
- With `ask`, after its opening line the seat says one sentence and posts the same in the chat: "*Robin Desk* can show the operator who is on camera here. Say or type 'show my video' to allow it, and 'stop showing me' at any time." The wording is fixed text, reviewed like the other meeting lines; it is not written by the model.
- A person allows only for themselves. "Show my video" counts for the participant whose caption or chat line it is; nobody can allow for someone else ("show everyone"). Saying "stop" removes them at once, mid-frame.
- The phrases are matched by fixed code on the chat line or the caption, never by the model. Captions mishear, so a spoken allow is confirmed aloud and in the chat ("Showing *Ana*'s video to the operator; say 'stop showing me' to end it"), and a spoken "stop" is acted on even when the match is loose. Allowing is strict, stopping is easy.
- The operator cannot allow on someone's behalf. The operator's own tile counts as allowed only when the operator's own Meet name is set in settings (the s19 operator names, PANT-3364), since the operator is the one asking.
- A guest who joins later is not allowed until they say so.
- Someone who allowed and then leaves and rejoins must allow again.

**Not stored by default.** No frame is written to disk. A later setting to keep pictures with the call record would be approval-required, announced in the opening line like recording (D53), and is not part of this epic.

**Not read by a model.** No frame goes to any model in this epic; reading guests' video stays its own backlog item. The code makes this structural: the frame type lives in the live-media module, which the conversation engine (`packages/conversation`) and the model adapters do not import, and a test fails if they do.

Proposed **D112** records sections 4.3 and 7.1 once the operator agrees.

### 4.4 The live layout

`LivePanel` gets a media column beside the transcript: the meeting picture on top, the character under it, the "Listen" button with a level meter, and a line saying what is not shown and why ("2 people have not allowed their video"). Narrow screens (the phone app) stack it above the transcript, collapsed by default. Reduced motion shows the latest frame every 5 seconds. Pictures are `img` elements fed from fetched blobs (the bearer header cannot go on an `img` URL), revoked when replaced. Text over pictures (names) is text, never HTML.

### 4.5 Which seats

| Seat | Camera copy | Voice | Room picture |
|---|---|---|---|
| Meet browser seat (Chrome) | Yes | Yes | Yes, with allow |
| Hosted bot (`meet-hosted`) | No (it has no Cardea canvas) | Yes, the speech is Cardea's | No; later only if the bot service can give tiles with names |
| joinly (Zoom, Teams) | No | Yes | No |
| Phone, browser talk page | No | Yes | Not a meeting |

The UI says "Not available for this kind of call" rather than leaving an empty box.

## 5. Characters in the UI

### 5.1 One library of characters per install

Today a character is installed on a receptionist, and an assistant wears "the character of receptionist X". With assistants (D108: one list per install, the assistant carries the look), that is backwards: to give an assistant a new character the operator would have to install it on some role first.

`s20-character-library` makes characters an install-wide library: `<home>/characters/<id>/`, the same format and checks (D65). An assistant points at a character id (`character`), not a receptionist (`characterOf`). A migration moves each installed character into the library and points the derived and stored assistants at it; a receptionist's own character keeps working through its derived assistant. The old `characterOf` is read once by the migration and then refused, so no two ways stay alive. Walls are unchanged: a character is look, voice and capped manner text; it holds no knowledge (D10, D58).

Every character operation takes a character id instead of a receptionist slug; the old slug form keeps working for one release as an alias that names the derived assistant's character, and the parity test (D27) covers both.

### 5.2 The Characters screen

A new screen replaces the per-receptionist Character screen (its editor moves inside):

- **Assistants** at the top: each assistant with its character's idle still, its name, its meeting name and which roles it holds.
- **Library** below: every character, with where it came from (Flayr, folder, default), when it was imported or refreshed, which assistants wear it, and its licence and likeness consent (PANT-2894).
- **Open a character**: the expressions per state (idle, listening, thinking, speaking and the rest) as a strip that can play through the states in order, the background, the 3D model if it has one (a still render; the live face stays on the camera), the personality text shown as text, and the voice.
- **Hear the voice**: the existing `character.sample` (PANT-2918) says the assistant's opening line, or a line the operator types (capped, never stored), in the character's voice; an assistant's own voice (PANT-3338) is previewed the same way.
- **Placing images and backgrounds** stays the existing `character.place`, with a pending approval and the `cardea approve` line as today.

### 5.3 Give a character to an assistant

"Wear this" on a character, or "Change" on an assistant, opens a chooser: the library, with a side-by-side preview of the current and the new character in the assistant's own meeting name and opening line. Confirming calls `assistants.set` with the new character id. That is approval-required today and stays so (look and voice change what callers hear): the UI shows the pending approval and the `cardea approve` line, as the Character screen does now. The change takes effect for calls that start after approval; a call in progress keeps its character (the pair is fixed per call, D108).

Removing a character that an assistant wears is refused with the names of the assistants; the default character cannot be removed.

## 6. Flayr

### 6.1 What PANT-3362 is building on the Flayr side

The Flayr plan (firefly-events/flayr PR 6292, `docs/billing/base-character-starter-pack-plan.md`) proposes a base character bought with the Starter Ember pack, a link `/character/new/base?client=cardea&state=…&return_to=…` with a sealed, expiring state and a `return_to` checked against an allowlist per client, and, when the character is approved, a redirect to `return_to?state=…&character_id=…`; Cardea then imports it over `/api/v2/characters/<id>/export` with the user's key. It also found: free accounts have no API quota and no key UI, and Flayr calls the speaking state `talking`.

### 6.2 Linking in one step

Today the operator makes a key in Flayr and types it into the wizard. One step means: press "Link Flayr", approve on Flayr, done.

**The problem with redirects for a self-hosted product.** The operator UI is on the operator's machine (`127.0.0.1`), or on a paired phone over the operator's own tunnel, at an address Flayr cannot know in advance. An allowlist of `return_to` addresses cannot list every install, and a wildcard would make Flayr an open redirect again (the same bug the Flayr plan found in checkout).

**Proposed: a device-code link (the OAuth 2.0 device grant, RFC 8628), with no return address at all.**

1. The operator presses "Link Flayr" (UI) or runs `cardea character flayr link` (CLI). Cardea asks Flayr for a link code (`POST /api/v2/link/device`), naming client `cardea` and a read scope (`characters:read`, `characters:export`; nothing that spends Embers).
2. Cardea shows the short code and opens `https://flayr.social/link?code=ABCD-EFGH` in a new tab. The operator signs in to Flayr (or makes an account) and approves "Cardea on *this machine name* may read your characters".
3. Cardea polls `POST /api/v2/link/token` until Flayr returns a key scoped to that read access, or the code expires (10 minutes).
4. The key goes straight into the secret store. It never passes through the browser, the event stream, a log or an API response.

This works the same for a desktop, a server and a phone, needs no inbound address and no allowlist, and the key is never in a URL. Flayr needs two endpoints and a link page for this (a Flayr ticket, see section 8); until they exist, the paste-a-key path stays as it is, behind a "Use a key instead" link.

**D41 says entering a secret needs a person at the terminal.** A key that Flayr hands over after the operator approved on Flayr's own page, started from a signed-in operator UI, is a secret entered without the terminal. Two ways to keep D41 (decision 1):

- (a) **Strict**: the key is held as a pending approval; `cardea approve <id>` at the terminal stores it. Two steps, but the second is the one D41 asks for.
- (b) **Proposed D112 exception**: a read-only key from a maker's device-code link, started by the operator on the operator listener or the CLI, is stored at once, because the person approving on the maker's page is the operator and the key can do nothing but read characters. Over MCP the link cannot be started at all (written exclusion, D27). Recommended, since "one step" is the ask and the key cannot change what the receptionist does.

Unlinking deletes the key and asks Flayr to revoke it.

### 6.3 Pick, import, refresh

In the Characters screen, "Add from Flayr" lists the linked account's characters with their hero stills (`GET /api/v2/characters`, thumbnails fetched by the receptionist and served on the operator listener with the same byte checks as now). Picking one imports it into the library (`character.import` gains a Flayr source next to folder and `--default`). Importing is approval-required today because it replaced a receptionist's character; adding to a library that no assistant wears from changes no call, so it becomes a confirmed operation, and the change to the pinned approval list is stated in the pull request (decision 6). "Refresh" shows what changed (the existing preview) in the UI too: today it runs only at a terminal prompt, so it gains the usual pending-approval path for the API, MCP and the browser, and a refreshed character that an assistant wears still needs the terminal, because it changes what callers see and hear. The Flayr key moves from one receptionist's secrets to the install (one linked Flayr account per install).

The state names are mapped in the adapter: Flayr `talking` → Cardea `speaking`; unknown state tags are imported unassigned, as now. A character from a free account that the API refuses (402, 429) gets a plain message ("Flayr says this account cannot export characters yet") and no retry loop.

### 6.4 Make a new one

"Make a new one on Flayr" in the Characters screen:

1. Cardea creates a pending "new character" request with a random id and opens Flayr's new-character page in a new tab: `https://flayr.social/character/new/base?client=cardea&link=<request id>`. No `return_to`.
2. Whatever happens on Flayr (sign-up, checkout for the one-time pack, the studio) is Flayr's. Cardea shows no price and takes no payment; the screen says "Flayr may charge for this; Cardea does not" (D8, D66).
3. When the character is approved on Flayr, Flayr records it against the link id. Cardea's Characters screen, while the request is open, polls the linked account (`GET /api/v2/link/requests/<id>`) every 30 seconds for at most 2 hours, only while the screen is open; the operator can also press "I'm done" to check at once. The Flayr plan gives free accounts no API quota (every call 429); the link endpoints and the export of a character made through a link must work for such an account, which is part of the Flayr ticket.
4. When a character id comes back, Cardea imports it into the library exactly as in 6.3 and opens it. The operator then gives it to an assistant (5.3).

If the account is not linked yet, step 1 runs the link of 6.2 first. If Flayr only supports the `return_to` redirect of the PANT-3362 plan, the loopback form (`http://127.0.0.1:<port>/ui/characters/flayr-done`, allowed by Flayr for client `cardea` on loopback only, RFC 8252) is the fallback, and it only tells the UI to check; the character id is still taken from the API with the key, never trusted from the URL.

## 7. Rules that hold across the epic

1. **Pictures and sound.** Live only, in memory, latest frame only, operator listener only, behind the session's sign-in. Never on the public listener, never in the event store, never in a log, never to a model, never to the API or MCP as data (a written exclusion in the parity list: these are media routes, not operations). Other people's video only after they allow it, enforced in the page (4.3).
2. **Text from outside** (names on tiles, chat lines that allow or stop, Flayr character text) is data: text in the UI, `untrusted` to API and MCP, never an instruction (D38, D47). "Show my video" is matched by fixed code, not by the model.
3. **Approvals (D41).** Turning `meetings.room_picture` to `ask`, giving a character to an assistant, refreshing a worn character, and (unless D112 b) storing a Flayr key need a person at the terminal. Importing into the library, previewing a voice and watching the live view do not.
4. **No paid step in Cardea (D8, D66).** Cardea calls nothing on Flayr that spends Embers; the purchase is on Flayr's pages only.
5. **Character rules (D65-D67)** unchanged: format checks, byte checks on images, capped personality below the fixed rules, likeness consent (PANT-2894).
6. **Engine stays clean (D22).** `packages/conversation` gets no picture, Flayr or meeting code.
7. **What a paired browser may call** (`control/ui/browser-operations.ts`) grows only by what the screens need: `assistants.list`, `assistants.set` (request), `character.import` (Flayr source), `character.refresh` (request), the Flayr link operations, and reading the live media routes. Each addition is pinned in `apps/operator-ui/test/contract/browser-access.test.ts`.

## 8. Outside Cardea

- **Flayr, PANT-3385** (backlog): the device-code link (6.2: `link/device`, `link/token`, link page, read-only scope, revoke) and link requests for "make a new one" (6.4). Filed in the Flayr project next to PANT-3362. Until it ships, Cardea keeps paste-a-key and the s20 Flayr stories wait.
- **PANT-3362** (Flayr): the base character and the pack. The plan's open points that touch Cardea: the `talking`/`speaking` name (handled in the adapter here), the API quota and key for free-plan buyers (Flayr side), and the allowlist (not needed with the device-code link).

## 9. Decisions for the operator

1. **Flayr key and D41**: (a) strict, held for `cardea approve`; or (b) the D112 exception for a read-only key from a maker's device-code link. Recommended: (b).
2. **Screen shares**: drawn when the sharer has allowed their video (recommended), or never.
3. **Hearing the room**: not at all (recommended for this epic), or the room's sound under the same allow as video, or under its own setting announced like recording.
4. **The allow sentence**: said once after the opening line and posted in chat (recommended), or chat only, or only when the operator presses "Ask to see the room" in the live view.
5. **Old Character screen and `characterOf`**: replaced in one release with an alias for one release (recommended), or kept side by side longer.
6. **Importing into the library without the terminal**: a confirmed operation (recommended: it changes no call until an assistant wears it, and wearing stays approval-required), or approval-required as `character.import` is today.

## 10. Done when

A scripted Meet room on a fake page with three participants, one of whom says "show my video", one who types it and then "stop showing me", and one who says nothing, gives the operator UI: the character's live camera frame, its voice after "Listen", the first participant's tile, the second's tile only until "stop", and a grey card for the third, and nothing is on disk after the meeting. In the UI, a Flayr character is linked with a fake device-code Flayr, imported, given to an assistant with an approval, and a call after approval shows that character on camera. "Make a new one" against the fake Flayr brings the new character into the library. One real Google Meet check is recorded in `docs/live-checks.yaml`.
