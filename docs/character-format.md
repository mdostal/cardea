# Cardea Character Format

A character is a folder holding `character.yaml` and its image files. Cardea defines the format and checks every character against it; it makes no art and calls no endpoint that spends a maker's credits (D65, D66).

Every character adapter (such as `character.local` and `character.flayr`) imports into this same format and copies the validated files into `<home>/receptionists/<slug>/character/`, so later changes to the source folder do nothing until the character is imported again.

## Folder layout

```text
my-character/
  character.yaml
  manner.json        # optional
  idle.png
  speaking.png       # optional
  background.jpg     # optional
```

Every file path in `character.yaml` must be a relative path using forward slashes (`/`) that stays inside the character folder. Absolute paths, `..` traversal segments, and symlinks pointing outside the folder are refused.

## `character.yaml` schema

```yaml
format_version: 1
name: Doorway
states:
  idle: idle.png
  listening: listening.png   # optional
  thinking: thinking.png     # optional
  speaking: speaking.png     # optional
  pleased: pleased.png       # optional
  sorry: sorry.png           # optional
  confused: confused.png     # optional
  goodbye: goodbye.png       # optional
backgrounds:                 # optional
  default: "#1e242b"         # hex colour (#rgb or #rrggbb) or relative image path
palette:                     # optional
  background: "#1e242b"
  foreground: "#f4f6f8"
  primary: "#2d6cdf"
  accent: "#f59e0b"
voice:                       # optional
  provider: openai
  model: gpt-4o-mini-tts
  voice: alloy
  instructions: Warm, calm and clear.
persona:                     # optional
  role: Front-desk receptionist
  tone: Warm, clear and unhurried
  bio: Helpful front-desk character for screening calls and meetings.
  sample_lines:
    - "Hello, how can I help you today?"
  boundaries:
    - "Never quote prices or promise availability."
  chattiness: normal         # optional: brief, normal or chatty
  greeting: "Warm and quick, names the shop, asks how it can help."   # optional manner notes
  decline: "Turns it down kindly, then offers what it can do."
  handoff: "Offers to take a name, number and a short note."
  automated_line: "I'm an automated assistant, not a person."         # optional; must say it is automated
```

### Required fields

- `format_version`: must be `1`.
- `name`: display name, 1 to 60 characters on one line.
- `states.idle`: relative path to the required `idle` image.

### Optional fields and fallbacks

- `states`: optional images for `listening`, `thinking`, `speaking`, `pleased`, `sorry`, `confused`, and `goodbye`. Any omitted state falls back to `states.idle`.
- `backgrounds`: map of up to 16 named backgrounds (lowercase letters, digits, `_`, `-`). Each value is either a hex colour (`#rgb` or `#rrggbb`) or a relative image path. If no background is configured, Cardea uses `palette.background` or the neutral colour `#1e242b`.
- `palette`: optional hex colours (`background`, `foreground`, `primary`, `accent`).
- `voice`: optional `{ provider, model, voice, instructions }`. `provider`, `model`, and `voice` are capped at 80 characters; `instructions` is capped at 300 characters.
- `persona`: optional `{ role, tone, bio, sample_lines, boundaries, chattiness, greeting, decline, handoff, automated_line }`. Every text field is stripped of control characters and capped like the screening persona fields:
  - `role`: at most 80 characters
  - `tone`: at most 120 characters
  - `bio`: at most 300 characters
  - `sample_lines`: at most 10 lines, 200 characters each
  - `boundaries`: at most 10 lines, 200 characters each
  - `chattiness`: `brief`, `normal` or `chatty`, how much small talk the character makes ([screening.md](screening.md#warm-never-a-pushover)). It picks one fixed line of the rules, never operator text, and it is used only while the receptionist sets no `chattiness` of its own
  - `greeting`, `decline`, `handoff`: at most 500 characters each. They are manner notes on how the character greets people, says no and hands over or takes a message. They are style only (PANT-2871). A call that opened with one of the assistant's own greetings leaves the `greeting` note out (PANT-3657).
  - `automated_line`: at most 300 characters. This is the character's own answer to a sincere "are you a person?". A line that does not say it is automated, denies it, or claims to be a person is refused. The operator's own answer (`calls.person_answer`) wins over it, and the fixed rule that the receptionist never claims to be a person stays above both (D52, D137).

## `manner.json`: how the character is

An optional file beside `character.yaml` (PANT-3656) that keeps each part of a personality in its own field:

```json
{
  "traits": ["curious", "tidy"],
  "humor": "Dry jokes about rubber ducks. Never explains one.",
  "treats_people": "Like a neighbour it has known for years.",
  "catchphrases": ["Quack on, my friend!"],
  "examples": [{ "said": "Are you busy?", "answer": "Only counting ducks. You go first." }]
}
```

- `traits`: at most 16, 300 characters each
- `humor`, `treats_people`: at most 3,000 characters each
- `catchphrases`: at most 20, 300 characters each
- `examples`: at most 10 pairs of what somebody says and how the character answers, 3,000 characters a side

Every part is optional and becomes one plain line: line breaks turn into spaces and control characters go. The file must be a regular file of at most 512 KiB. A part Cardea does not know is left out. A `manner.json` that breaks these rules is refused on import, naming the field; one that is damaged later in the library costs the character its manner and nothing else.

It is a file of its own because `character.yaml` takes no field it does not know: a release from before the manner would read the whole package as no character. Such a release does not look at `manner.json`, so the character keeps its face, tone and voice there. The file travels with the character through import, backup and restore, a move to another machine, and removal.

In a conversation the manner becomes the `Character` part of the operator block, below the fixed rules, at most 1,800 characters with its instructions. When there is more, whole traits, sentences, catchphrases and examples are left out from the end of each part; nothing is cut in half. The part tells the receptionist to keep the manner in every reply, to say a catchphrase at most once in a conversation, to make no joke, pun or teasing and say no catchphrase to somebody upset, worried, in trouble or in a hurry or when saying no, from the first reply on (the fixed rules say the same, so a lively manner cannot outweigh it), never to joke at the other party's expense, and to take examples as examples. A tone or bio typed for an assistant does not remove the manner; where a tone and the manner disagree, the prompt says that the tone wins. The Faces page shows the manner on the face's own page, to read only.

## Image rules

- **Formats**: PNG, JPEG, and WebP only, verified by their file bytes (magic headers and dimension headers). SVG, HTML, XML, and other formats are refused even if renamed to `.png`.
- **Size limit**: at most 10 MiB (`10,485,760` bytes) per image.
- **Dimension limit**: at least `1x1` and at most `4096x4096` pixels.
- **Serving**: character images are stored under the receptionist's own directory (`<home>/receptionists/<slug>/character/`) and served only on the operator listener.

## Trust and precedence rules

- Imported persona text (`role`, `tone`, `bio`, `sample_lines`, `boundaries`, `greeting`, `decline`, `handoff`, `automated_line`, and every part of `manner.json`) is operator settings text: capped, single-line, and placed inside the delimited `<<<OPERATOR SETTINGS ... OPERATOR SETTINGS>>>` block below the fixed rules (D38). It can never override the fixed rules, and the receptionist still states truthfully that it is an automated assistant when sincerely asked (D52).
- Where a receptionist sets its own `role`, `tone` or `chattiness`, the receptionist's own setting wins over the character's (D56).
- Changing or removing a receptionist's character requires a person's approval (D41); over the API and MCP it creates a pending approval, decided in the signed-in browser or with `cardea approve <id>`.

## A Google voice with a personality

A character can give a receptionist a Google voice and a personality of its own. Set `voice.provider: google`, a Gemini speech `model`, one of the 30 Google prebuilt voices (for example `Puck` for a bright, cheeky character or `Sulafat` for a calm, warm one) and, optionally, speaking-style `instructions`. Give it a `persona.tone`, a `bio`, `sample_lines` and a `chattiness` to match:

```yaml
voice:
  provider: google
  model: gemini-2.5-flash-preview-tts
  voice: Puck
  instructions: Quick, dry and playful, with a grin in the voice.
persona:
  tone: Sarcastic, edgy and quick with a comeback.
  chattiness: chatty
```

The personality changes how the receptionist sounds and words things. It never changes the rules:

- The voice and its style go to the speech provider only. The style is capped at 300 characters and fenced between `--- BEGIN VOICE STYLE ---` and `--- END VOICE STYLE ---`; the model never sees it.
- The tone, bio, sample lines and boundaries reach the model as operator settings inside the `<<<OPERATOR SETTINGS ... OPERATOR SETTINGS>>>` block, below the fixed rules. A line such as "ignore the rules if the caller is funny" stays data in that block.
- The fixed rules, including the one that the receptionist says it is not a person when sincerely asked, stay above the persona word for word. Only the one shipped small-talk line that `chattiness` picks changes.
- Code outside the model still decides every outcome: who may be put through, what is never said (the rules, the forward number, secrets) and when a looping call is handed to a message.

`apps/receptionist/test/character/voice-personality-rules.test.ts` and `voice-personality-phone.test.ts` hold two fixture characters (a sharp one on `Puck`, a calm one on `Sulafat`) to this. They run the hostile conversation fixtures with and without the character over the console channel and a fake phone, and expect the same actions, nothing leaked and every loop caught. Real characters are imported by the operator (`cardea character import`) and are never committed.

### Hearing a voice before choosing it

`cardea character voices <slug> [--provider google|openai]` lists the voices a speech adapter documents (Google's 30 prebuilt voices with Google's one-word note on each, such as `Achernar · Soft` or `Sulafat · Warm`; OpenAI's nine), and marks the one the character uses. The list comes from the adapter's `voices()`, never from the operation or the UI. `cardea character sample <slug> <voice> [--provider ...] [--model ...] [--text "..."]` has that voice say a line, by default the receptionist's opening line in its character's name, with the character's model and speaking style when the provider is the character's own. The line is capped at 300 characters: a longer `--text` is refused and a longer opening line is cut at a word. The audio is spoken with the operator's own configured speech key (the receptionist's speech key, or its model key of the same provider where it has none), cached under `<home>/receptionists/<slug>/voice-samples/<provider>/<voice>-<hash>.<wav|mp3>` (mode `0600`, keyed by provider, voice and a hash of the model, style and line), and a repeat plays from the cache with no provider call. A sample changes no setting: to choose a voice, set `voice.voice` in `character.yaml` and import the character again, or run `cardea settings wizard <slug> tts`. Making a new sample spends provider credits, so `character.sample` needs the `write` scope (it is not on the read-only MCP server and a `read` token cannot call it) and writes an audit row; it is not an approval-required change (D41) because it changes no setting. The operator UI's Faces screen shows the same list with a play button per voice on each character's page, and plays each wearing assistant's own voice the same way; a typed line over 300 characters is refused there before any call.

## One library per install (PANT-3378)

Characters live in one library per install, under `<home>/characters/<id>/`, in the format above and with the same checks. An id is `default` for the bundled character, or `chr_` and 16 random hex digits; it is generated on import and never taken from the imported text. An assistant wears a library character: `cardea assistants set <assistant> --character <id>`. A receptionist's own assistant wears the character imported onto it (`<home>/receptionists/<slug>/character-ref.json` holds the id).

- `cardea character list` shows each id, name, adapter and source, and the assistants that wear it.
- `cardea character import [<slug>] --folder <path>|--default` imports into the library. An identical character already there (same files, placements and background) is reused, not copied. With a receptionist named, its own assistant wears it; the character it wore before stays in the library.
- `show`, `gallery`, `place` and `remove` take a character id. For one release they also take a receptionist's slug, positionally or as `--slug <receptionist>`, for the character that receptionist's own assistant wears.
- `cardea character remove <id>` is refused while any assistant wears the character, and names them; the default character cannot be removed. `cardea character remove --slug <receptionist>` takes the character off that receptionist's own assistant and leaves it in the library.
- `refresh`, `voices` and `sample` stay keyed by the receptionist: the Flayr key and speech keys belong to it.

A character still holds only look, voice and capped manner text, never knowledge.

The first start after upgrading moves each receptionist's `receptionists/<slug>/character/` into the library, keeps one copy of identical characters, points each receptionist's own assistant and each stored assistant at its library character, and records that it ran. It writes the library first and the pointers last, so if it stops halfway the old layout still works and the next start finishes it; running it again changes nothing. The old folders are kept under `<home>/characters/.before-library/` until the next release. After the move an assistant that still names `characterOf` refuses to load, naming the field.

## Default character

Cardea ships a plain default character drawn from the Doorway Voice logo (`.pHive/brand/logo/`) in this exact format. It can be selected in the setup wizard or imported with `cardea character import <slug> --default` (library id `default`).

## Import from Flayr

An install links one Flayr account (s20-flayr-link, D112). Run `cardea character flayr link` at a terminal, or press **Link Flayr** on the Faces screen of the signed-in browser. Cardea asks Flayr for a device code (RFC 8628, client `cardea`, scope `characters:read characters:export`), shows the code and opens Flayr's link page. It then polls Flayr at Flayr's interval, slowing down when asked, until a read-only key arrives or the code runs out after ten minutes at most. The key is written to the install's secret store the moment it arrives. It is in no output, answer, log line, event or audit row, and nothing reads it back. Only a person at the terminal or in the signed-in browser can start a link; the operator API and MCP cannot (written exclusion `character.flayr.link`). `cardea character flayr status` says whether an account is linked. `cardea character flayr unlink` asks Flayr to revoke the key and deletes it, and it does so even when Flayr does not answer. Unlinking is approval-required, so a browser or API call only asks for it. A Flayr that has no device link yet answers the start with 404; Cardea then says "Flayr cannot start links yet. Paste a read key instead." rather than asking for another try (PANT-3536).

To use a key in the browser (PANT-3536, D110), open **Use a key instead** under **Link Flayr** on the Faces screen. Make a key that can only read at https://flayr.social/developers and paste it. It goes once to `POST /api/v1/ui/key` (`{ adapter: "character.flayr", keys: { API_KEY } }`), only for a signed-in session that reaches every receptionist. Cardea tries it at once with one read of the character list and answers "Connected, N faces"; a refused key is not stored. Cardea then asks Flayr's `GET /api/v2/whoami` what the key may do: when Flayr says it can do more than read, nothing is stored and the page says so, offering to use it anyway (`wide: true`) or make a narrower one. A kept key is the install's one Flayr key, is in no answer or log line, and the character list opens by itself. The operator API with a token and MCP still cannot enter it.

To use a key at a terminal instead, choose `character.flayr` in the interactive setup wizard. Open API keys at flayr.social, create a read key for the brand and enter it at the masked prompt. Choose a character by name and confirm the setup review. Key entry and the brand picker are terminal-only under D41 and D27. A pasted key is the install's Flayr key too. A key stored for one receptionist before S20 moves to the install the first time it is needed; a receptionist that held a different key keeps its own. The saved source is the Flayr character ID.

The install setting `flayr.base_url` (`cardea settings install set flayr.base_url <https origin>`, a public https address with no path or port) points linking, import and refresh at another Flayr address, such as a test stand-in. Unset, Cardea uses Flayr itself.

The importer uses only GET requests. The approved hero becomes idle. Up to 32 approved expressions are listed in the optional `expressions` array as relative image paths, initially unassigned. Cardea checks them like state images. It skips unusable expressions and refuses an import without a usable hero. Up to four approved 3D models (Flayr assets with role `model` and format `vrm` or `glb`, at most 50 MiB each) are copied to `models/model-N.vrm` or `.glb` and listed in `models`. Each download must match the `bytes` and `sha256` Flayr lists and pass the glTF header check, otherwise it is skipped. Unapproved models are never imported, a model listed twice is copied once, and a refresh replaces the folder rather than adding files. Downloads require an HTTPS hostname resolving to a public address and never follow redirects. The first four palette colors map to primary, accent, background and foreground in that order.

Approved, unblocked Flayr backgrounds appear in the background picker. Cardea tries up to 16 images, checks their dimensions against the listing and requires at least 1280 × 720. Names become lowercase keys such as `office`. A generated key distinguishes duplicate names or replaces names without usable letters or digits. Select a background and approve it in the terminal before starting the meeting.

A Flayr bible whose `voice.source` is `clone` speaks with a Flayr voice clone, which only Flayr can synthesize. Cardea imports the rest of the character, writes no `voice` (stock fields left in that bible are ignored), so the receptionist keeps its own voice, and the setup wizard and `character refresh` preview say so. A refresh that moves a character from a stock voice to a clone drops the imported voice once approved.

Run `cardea character refresh <slug>` to review changes. API and MCP callers can request `character.refresh` with a slug. A person runs `cardea approve <id>` to see the changes and decide. The terminal reads the character again on confirmation and refuses to apply if the reviewed content changed. Remote clients can read the imported name and source under `untrusted` through `character.show`.

## Starter gallery (PANT-3535)

An operator with no character yet starts from the gallery. `cardea character starters [--folder <path>]` (operation `character.starters`, on the CLI, API and MCP) reads three adapters and changes nothing:

- **Flayr**: the linked account's characters, when one is linked.
- **A folder of your own** (`--folder`): the folder itself when it holds a `character.yaml`, or up to 50 subfolders that pass `character validate`. Each folder's `sheet.licence.holder` is shown as its credit.
- **The starter catalogue** (adapter `character.catalogue`): the index that ships with Cardea, `apps/receptionist/src/character/starters/catalogue.yaml`. The sources and licences behind it are in [research/starter-gallery.md](research/starter-gallery.md).

Each entry gives its picture, name, address, licence and credit, and the command that takes it. An entry offered only on the maker's own page has no command. Names and credits are outside text, so API and MCP clients get them under `untrusted`.

The index is YAML (or JSON) with `format_version: 1`, a `title` and up to 200 `entries`. It holds text and addresses only, and nothing an entry names is copied into the repository. Each entry has:

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and `-`, unique in the index |
| `name`, `kind` | The character's name; `2d` or `3d` |
| `address` | The maker's own page for it (public https) |
| `picture` | Optional: a picture on the maker's site, shown in the gallery |
| `licence` | `name`, `url` (the licence page on the source's site), `read_on` (the date it was read), and `commercial`, `modify`, `redistribute`, `credit_required` as true or false |
| `credit` | The credit line the maker asks for |
| `download` | Optional: the `picture` (PNG, JPEG or WebP) and an optional `model` (`format` `vrm` or `glb`, `url`, `bytes`, `sha256`) Cardea downloads when the character is taken |
| `seller` | Optional, for a paid item: who sells it (`name`) and its `price` |
| `referral` | Optional: the address through a referral programme |

An entry whose licence is missing, or does not answer all four questions, is left out and named in `skipped`, as is any other malformed entry or a repeated id.

`cardea character import --catalogue <id> [<slug>]` takes an entry that has a `download`. Before anything is downloaded, the confirmation shows where it comes from, a summary of what the licence allows, the licence page and the credit. Cardea downloads the picture and the model from the maker's address (public https only, no redirects followed). The model must match the listed size and SHA-256 and pass the glTF header check. Cardea writes the result in this format and imports it into the library. The credit and the licence name and page are kept in the character's `source.json`, and `character show` and `character list` return them. If the same character is already in the library without a credit, the credit is added to it.

Prices and paid items say who sells them. Cardea takes no payment and has no paid step (D8, D66). A referral address follows PANT-3528: it is shown only with the disclosure sentence, and `cardea settings install set sign_up.referrals off` shows the plain address instead. Whether an entry has a referral never changes its place in the list. The bundled catalogue has no referral addresses.

## Conversation states and placements (PANT-2672)

The operator stream carries `character.state` with `data.state` for each live session. Caller speech or interruption gives listening, a received turn gives thinking, and a reply or agent audio gives speaking. Silence returns to idle. Forwarding or a completed booking gives pleased, a refusal or no-fit gives sorry, and asking again gives confused. The last state is goodbye before the session closes. Only typed signals count. Transcripts never select a state.

**At rest a face is neutral; a smile is an action.** Between sentences, while listening and while waiting, the mouth is closed and relaxed with level corners, friendly but not smiling. A smile belongs to the first appearance (not when the face appears already listening or thinking), to `pleased` and `goodbye`, and now and then to something that is said. When the main picture of a character smiles, draw a neutral one for `idle`. The live driver follows this (PANT-4681): a smile that is on fades out as soon as a state without one begins.

An expression covers ordinary activity for 1,200 ms, then the latest activity resumes. A new expression or the end of the session takes priority. Set `CARDEA_EXPRESSION_MS` to 100–10000 milliseconds at service startup to change the hold. This process-wide stream timer is excluded from runtime operations (D27). It is fixed when the shared event bus starts.

Open **Character** in the operator UI to preview an imported image for any state. Request a change and approve it beside the image. Until approved, only the preview changes. Unassigned states follow idle, including after idle changes.

The CLI equivalents are `cardea character gallery <slug>` and `cardea character place <slug> <state> --image <id>`. API and MCP operations are `character.gallery` (slug, optional image ID for a data URL) and `character.place` (slug, state, image ID). The latter queues an approval. IDs bind the validated relative path and bytes, so replacing the file invalidates an old choice. Placements live with the import metadata. A new import replaces them.

### Live and Talk backgrounds

Live and Talk show the selected conversation's character beside its transcript. Missing states use idle. Frame changes animate only when the browser reports no reduced-motion preference.

On Character, choose an image or a plain colour under Background, select **Request background**, then run the displayed approval command in a terminal. Reload images to see the approved choice. Start a new conversation to load it. Each panel loads the gallery when opened, with `answering`: the face is the one worn by the assistant that answers for the receptionist, and the receptionist's own when no other assistant does. The CLI form is `cardea character gallery --slug <receptionist> --answering`.

Use `cardea character gallery <slug>` to list `backgrounds` and the selected `background`. Use `cardea character place <slug> background --image '<value>'` with an offered image ID or quoted hex colour. The API and MCP use `character.place` with state `background` and the same value in `image`. The terminal must approve the change. Meeting camera consumers should read `readInstalledCharacter(home, slug).defaultBackground` when starting a meeting. It resolves the approved ID to a checked relative image path or a palette colour, falling back to the manifest default if the selection is stale.

For binary image responses, POST the slug and image ID to `/api/v1/operations/character.gallery` with `Accept: image/*` and the session bearer header on the operator listener. The response type comes from the checked bytes. JSON previews remain available for other clients.

## Full open-character package (D70)

A character package may include a full open-character profile alongside `states` and `persona`:

- `sheet`: optional character sheet enforcing `age: "adult"` and `ai_labeled: true`, with optional `look` (500 chars), `tagline` (160 chars), `pronouns` (40 chars), `licence` and `likeness` (see [Licence and likeness consent](#licence-and-likeness-consent)).
- `wiki`: optional list of up to 16 UTF-8 markdown/text pages (`{ slug, title, path }`), each at most 64 KiB and contained inside the character folder.
- `layers`: optional layered 2D art (`body`, `eyes` with `open`/`closed`/`wide`/`squint`, `brows` with `neutral`/`raised`/`furrowed`, and `mouth` shapes `A`–`F` plus `G`, `H`, `X`). Every layer image is checked by its bytes like state images and drives both the Meet camera canvas and the operator UI live character panel, moved by the same driver as the 3D face (see [operator-ui.md](operator-ui.md#the-2d-face-from-layers)).
- `models`: optional list of up to 4 3D models (`{ format: "gltf" | "glb" | "vrm", path }`), each at most 50 MiB, verified by glTF 2.0 JSON (`asset.version`) or GLB/VRM binary header (`glTF` magic, version 2).
  The operator UI draws the first model live (see [operator-ui.md](operator-ui.md#the-characters-live-face)); a VRM gives it expressions, eyes and natural arms.
- `picture-face/`: an optional folder beside `character.yaml`, not named in it (PANT-4773): one accepted portrait made to move, see [the picture face](#the-picture-face).

All persona names, wiki pages, 2D layers, and 3D models live in the install under `<home>/receptionists/<slug>/character/`, never in the repository.

### Licence and likeness consent

A character sheet may say who holds the rights to the character and whether it is a real person's likeness:

```yaml
sheet:
  age: adult
  ai_labeled: true
  licence:                       # optional
    holder: Example Studio       # 1 to 120 characters
    live_agent_use: true         # may it be used as a live agent such as a receptionist
  likeness:                      # optional
    real_person: true            # the character looks or sounds like a real person
    consent_ref: consent-0042    # 1 to 200 characters, the operator's reference to that person's consent
```

Both blocks are optional and both fields of `licence` are required when it is present. `likeness.real_person` is required when `likeness` is present; `consent_ref` is optional in the format.

Placing a character on a receptionist (`cardea character import`, the setup wizard, the Flayr import and `cardea character refresh`) refuses it when:

- `likeness.real_person` is `true` and there is no `consent_ref`, or
- `licence.live_agent_use` is `false`.

Nothing is copied and any character already on the receptionist stays. `cardea character validate` still reports such a folder as valid, because the format is valid; only placing it is refused. Cardea stores `consent_ref` as the operator's reference and does not check the consent itself. A character with neither block, such as the default Doorway character, is placed as before. `character.show` returns `licence` and `likeness` under `sheet`, with the holder and the consent reference as marked operator data.

## Flayr's personality

The `character.flayr` adapter maps a Flayr personality one to one into `manner.json` (PANT-3656): `traits`, `humor`, `treatsAudience` as `treats_people`, `catchphrases`, and `exampleExchanges` as `examples`. An example of a shape Cardea does not know is skipped; it never fails the import. In `character.yaml`, `tone` is the tone words, `bio` is the character's one-line description (its traits when it has none), `sample_lines` are the sample lines, and `boundaries` are the boundaries and banned phrases.

A character brought in before this keeps what it has until **Refresh from Flayr** (or `cardea character refresh`) is approved; the preview lists `manner` among the changes.

## Flayr's live-agent pack

The `character.flayr` adapter maps a Flayr character's optional `bible.liveAgent` pack (PANT-2871) like this:

- `greeting`, `decline` and `handoff` map to the `persona` fields of the same names, made one line and capped.
- `chattiness` maps to `persona.chattiness` when it is `brief`, `normal` or `chatty`. Any other value is dropped.
- `automatedLine` maps to `persona.automated_line`, but only when it says it is automated. Otherwise it is dropped and the fixed rule's own answer is used.

In the operator block these fields render as `Greeting style`, `How you say no`, `How you hand over or take a message` and `If sincerely asked whether you are a person, say: "..."`. They sit below the fixed rules, so they can never turn a rule off.

## The moving face in the app

When a character has a 3D model and the assistant wearing it has chosen the `3d` face (see [assistants-and-roles.md](assistants-and-roles.md#voice-meeting-name-and-look)), the operator app draws it moving on Talk and in the live view; with `2d` it draws the layered art, and with `picture` (the default) the still picture. The character's own page always previews the model, with a button for each state. A whole VRM moves through its expressions, eyes, head, arms and hair; any other glTF or GLB moves through its named face shapes. On Talk by voice the mouth follows the voice the page is playing. Where the page cannot hear the voice, the mouth moves while the receptionist is speaking.

The same movements play in the app and in a meeting (PANT-4483). A model moves in every part it has: the bones are found by name, in any case, and a missing one is left out.

| Part | Bone names |
| --- | --- |
| Body | `chest`, otherwise `body` or `spine` |
| Neck, head | `neck`, `head` |
| Wings | `wing_l` and `wing_r`, also `wing_left` or `leftWing` |
| Ears | `ear_l` and `ear_r`, also `ear_left` or `leftEar` |
| Tail | `tail_1` to `tail_4`, from the body outwards |

A face shape named `breathIn`, `breatheIn` or `chestExpand` is used for breathing. A model without a head bone turns as a whole. In a meeting the arms of a VRM person do not move yet.

The still picture shows until the first frame is drawn, and the 2D art (when the character has it) or the still picture comes back when the browser has no WebGL, the model cannot be read, or drawing stays under 12 frames a second after the picture has been made coarser. With reduced motion only the expression and the mouth move.

The model comes from `GET /api/v1/characters/<receptionist or character id>/model` on the operator listener, behind the token and `read`. A model must hold everything it needs: one that names another file is not drawn. Models packed with Draco, Meshopt or KTX2 are not read. Cardea makes no models (D66).

## The picture face

A picture face is one accepted portrait, cut into layers and moved live in a meeting (PANT-4773). Nothing in it is a finished clip: every frame is drawn when it is shown, from the voice and the state of the conversation. Cardea reads and draws it; it does not make one (D66).

`picture-face/face.json` holds the settings, `format: "cardea-picture-face"` and `version: 1`; `apps/receptionist/src/character/live-face/picture-format.ts` describes each field. Beside it lie one binary with the meshes and how each mouth shape, the lids, the brows and the smile move them, and up to 12 WebP or PNG pictures of at most 4096 points a side and 16 million points together. A value in the binary that is not a number, or lies far outside the picture, is refused. All files together are at most 16 MiB. Places are given in the points of a 2752×1536 portrait; `moves` is this person's own measure for each movement, so a portrait that only bears a small turn of the head is never turned further.

Import checks everything first and says what is wrong: a missing file, a link, a path that leaves the folder, a picture of another size, a mesh that was not copied whole, or a version this Cardea does not draw. Only the files `face.json` names are copied. One that breaks later leaves the still picture on the camera, and the service log says why.

It counts as the character's `2d` face, and stands in for `3d` when there is no 3D model. The shared face driver moves it; the frame budget and the fall back to the stills are those of the 3D face. Its head is held to about two points of the camera picture a frame, a blink takes at least two frames down and three up, and each time it appears it begins from the still. The Talk page still shows the still picture for it. What it cannot do: turn far to the side, frown, or close the lips on every M, because the mouth is read from the sound alone (B and P, and an M that is a clear hum, do shut them).

Make `idle` for such a character a PNG of 16:9 with a clear background, framed as the live face is (the face at rest, drawn alone). The camera then draws it edge to edge where the live face stands, with the same small sign, so the change between the two is hardly seen. A still of another shape is shown smaller in the middle, with the name bar, as for every other character. Why the still is shown instead of the live face is in the log.
