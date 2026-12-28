# Your first receptionist

This page takes you from a fresh clone to a receptionist you can talk to: first by typing, then on a real phone number. Everything is set up by one command, `cardea init`, the setup wizard. You do not arrange a provider account, a key or a number beforehand: where the wizard needs one it tells you where to get it and asks for it.

After the wizard, `cardea start` and `cardea talk` read the receptionist from what the wizard stored: its settings in the instance home and its keys in the home's secrets file. There is no config file to write and no environment variable to set.

## 1. Install

Not a developer? The one-line install in the README ("Install in five minutes") needs no Node and no git, builds Cardea and starts the wizard for you; go on at step 2 once it asks its first question.

From a clone: Node 24.15 or newer.

```sh
npm ci && npm run build
cardea() { npm run -s cardea -- "$@"; }
cardea version
```

The instance home is `cardea` under your XDG data directory (on Windows, `Cardea` in your `%LOCALAPPDATA%` folder, usually `C:\Users\<you>\AppData\Local\Cardea`; not proven on a real Windows computer yet), or wherever `CARDEA_HOME` or `--home` points. Once Cardea runs as a user service, commands use the home of that service. It must be outside any git checkout.

## 2. Run the wizard

```sh
cardea init
```

Rather set up in your browser? Run `cardea setup browser`. It is one command for both cases: when Cardea already runs in the background, as it does after a normal install, it starts nothing and prints the address of the start page, which opens signed in on this computer, and a one-time code for another device (what `cardea ui pair` does); when it does not run, it starts Cardea in that window first and keeps its log in `setup-browser.log` in the instance home. Only a port held by another program stops it, with the reason.

Setup starts with who answers and what they do: name one or more assistants, tick their roles, give your business name, tick what each role may know, and choose who does what ([assistants-and-roles.md](assistants-and-roles.md#in-the-setup-wizard)).

Next comes **The AI model**, one question. Cardea itself runs on this computer either way; this only picks which AI it uses to think. The recommended model online comes first, then the other models online, each with what it typically costs (for example "about $4.50 for 100 conversations"), and "A model on your own computer" last, for people who already run one such as Ollama (`llm.openai-compatible`). The wizard shows where to create a key and masks it as you type. A model on your own computer usually needs no key.

Then **Talk to it first?** Say yes to make everything now and have a test talk; right after it, on the next page, you connect your phone and your calendar ("Connect your phone", "Connect your calendar"), and the other parts keep their defaults and can be set up later. Say no to go through them. For each one, choose **Set up now** or **Skip for now**. Review lists each skipped part with a command to get started later.

1. **Phone.** Choose browser voice, phone calls or both. For calls, choose Plivo (the default) or Twilio. The wizard masks credentials. Plivo uses a Deepgram key for speech. Choose an owned number, buy one or skip the number. A carrier key you do not have yet can be given later: press Enter at its masked prompt and answer yes to **Give it later?**. The wizard shows the exact command that gives it (`cardea settings wizard <slug> numbers` for the account, `cardea settings wizard <slug> stt` for the speech key), and setup goes on. Until every carrier key is given, the receptionist answers no phone calls: no number is listed, bought or bound. A number left empty is then chosen after the key is given. Leave the number empty to pick from a list after review. For the public address, choose a quick tunnel (`cloudflared`) or an HTTPS address already forwarding to this machine (`own_url`). See [Plivo setup and shared lines](phone.md#plivo-setup-and-acceptance).
2. **Where it runs.** Choose the computer, whether Cardea starts by itself, and memory. Skipping keeps this computer and built-in memory.
3. **Calendar and other tools.** Tick what to connect on one checklist: a calendar, a booking service, and under “More tools” the rarer ones (translation, meeting notes, sales outreach, contact book). Only a ticked box asks which service. With a calendar it asks once whether the receptionist also joins online meetings from it; Enter says no on the phone path, and the meeting questions follow a yes only. For messaging accounts see [channels](channels.md). In the operator UI a calendar waits for your approval: the receptionist is created, and the calendar (with its link, which the browser keeps secret) takes effect only after `cardea approve <id>` at a terminal ([calendar.md](calendar.md#setting-it-up)).
4. **Character.** Use the default, import a character or leave the receptionist without one.
5. **How it is built.** The technical pieces under the receptionist, in four groups: voice (voice runtime, speech to text, text to speech), thinking (the conversation model), remembering (memory, embeddings) and storing (storage). The screen lists each piece with what it is set to, marks the recommended ones and notes what each costs and how fast it is. Press Enter, or **Use the recommended set** in the operator UI, to keep the recommended set. Choose **Choose each piece** to pick each one with the same questions and checks as `cardea settings wizard`. A piece that cannot run beside an earlier choice is refused with the reason, and the earlier choice is kept. For example, LiveKit voice runs only on the browser voice page in this version, so it is refused beside a phone number. Pieces a section already chose (the voice runtime under **Phone**, the model under **The AI model**, memory under **Where it runs**) are listed as chosen there. The pieces of a skipped section stay unset under the recommended set. [adapters.md](adapters.md#recommended-stack) lists the recommended set.

Choose where backups and exports are stored (this machine by default; ask for it with **Choose each piece**), then enter screening criteria separated by `;` and a forwarding number in international form. Leave the criteria or number empty to take messages only. Then the wizard asks **How should <brand> sound?** Press Enter for **Casual and human**, which talks like a person at a front desk and says a small "uh" or "so" now and then on calls (`persona.fillers` on). **Polished** drops the fillers; **Brief** drops them and keeps answers short (`chattiness: brief`). The same step takes an optional list of what it offers when a caller asks "what can you do?", separated by `;` (for example `message: take your details and pass on a message; booking: find a time for a short call`); left empty, it offers what is switched on ([screening.md](screening.md#what-can-you-do)). Choose whether to record audio. The terminal preselects record and explains the announcement and how to stop recording. Meeting recording is asked separately when supported.

Review the settings and confirm to create the receptionist. Keys appear only as set or unset. Review also lists the stack, one line per piece, and how to change one piece later: `cardea settings wizard <slug> <piece>` (for example `llm` or `tts`), or `cardea settings install set storage_adapter <adapter>` for storage. `cardea wizard stack --slug <slug>` shows the pieces, what each is set to and the recommended adapter. Skipping all of them, the model too, creates a console-only receptionist. Add a model with `cardea settings wizard <slug> llm` before trying a conversation.

### Try it now

Once review is confirmed at a terminal, the wizard asks **Try it now?**: `t` to type, `v` to speak (when browser voice was chosen), Enter to skip. `cardea try <slug>` holds the same conversation at any time, and `cardea try <slug> --voice` speaks it. You are the caller, and the receptionist answers with its stored rules, model, offers and knowledge, through the same conversation engine as a call. Nothing is remembered or stored: it reads and writes no caller's memory, records nothing and books nothing. Start with "what can you do?".

A short line about how it sounds changes it for the rest of the try, and it starts again with the change: "fewer fillers", "no fillers", "more fillers", "more casual", "more polished", "shorter answers", "longer answers". When you finish (an empty line), it asks whether to keep the change in the receptionist's settings; yes applies it here, at the terminal, and no prints the `cardea settings set` command to keep it later. A line that tries to change anything else from the conversation, such as the fixed rules, whether it may respond, recording, forwarding, memory, the model or its keys, is refused and names the command that does it. A spoken try runs with the stored settings and takes no tuning lines; tune it typed.

Every other key can wait the same way: the model key, and the Cal.com keys under calendar and booking. Press Enter at its masked prompt and answer yes to **Give it later?**; the wizard says what the receptionist does without it and shows the command that gives it, for example `cardea setup model`, which gives the model key once for every receptionist of the install. Review lists each key given later with its command. Once you have given them, finish the phone with `cardea settings wizard <slug> phone`. Until then `cardea doctor` reports each missing key as a failure, naming the key and the command that gives it.

When the phone path was chosen and no number was named, the wizard then checks the carrier account with the key you just typed (held in memory, not stored yet), lists the numbers on offer with the monthly price exactly as the carrier reports it, and buys the one you pick only after you type it back. A number typed back wrongly buys nothing and creates nothing.

Setup does not change `response_rules.may_respond`: it stays `false`, and no flag, `--yes` or answers file can set it. For a type that may respond, setup also asks whether it may answer callers' questions; that stays off until you turn `may_respond` on as well ([response-rules.md](response-rules.md)).

Then check it:

```sh
cardea doctor
cardea settings show <slug>
```

`doctor` exits non-zero when something would stop the receptionist from working, and each failure names the command that fixes it.

### Without a terminal

Existing flat answers files need no migration. Omitted skip flags keep the existing questions and defaults. With `cardea setup --answers <file>`, leave out the answers for a skipped group and keep the explicit recording choice. For example, these lines can follow the identity fields in your file.

```yaml
phone:
  skip: true
where.skip: true
integrations.skip: true
character.skip: true
recording.audio_default: false
```

`stack: recommended` keeps the recommended set. To choose pieces, name them in a `stack:` block, with each adapter's own answers beside it as usual. Pieces you leave out stay recommended:

```yaml
stack:
  llm: llm.openai-compatible
  tts: none
llm.openai-compatible.baseUrl: http://127.0.0.1:11434/v1
```

A piece key is the same answer as `adapters.<piece>` (`storage.adapter` for storage). Keys that contradict each other are refused, naming them: `stack: recommended` beside a piece, or `stack.llm` and `adapters.llm` with different adapters.

`cardea init --answers <file>` takes every answer from a file and asks nothing. [`answers.example.yaml`](../answers.example.yaml) lists every key. A key or token is never written in the file: a key ending in `_FILE` names a file that holds it, for example `llm.openai.API_KEY_FILE: /run/secrets/model-key`. A scripted run is held to the same rules as the terminal: it is refused, naming the field, if it sets `may_respond`, leaves out `recording.audio_default`, or carries a key or token inline. A script buys a number only when it names the number (`phone.number`) or sets `phone.buy: first_match`. Any key may be left for later in a file too: write `[later]` as its answer, for example `numbers.plivo.AUTH_TOKEN: "[later]"` or `llm.openai.API_KEY: "[later]"`. Only a carrier key left for later holds back the phone.

## 3. Talk to it by typing

```sh
cardea talk <slug>
```

You type as the caller and the receptionist answers with the model, the screening rules and the forward target the wizard stored. It runs through the same conversation host, forwarding gate and output guard as a phone call. Ctrl-D or Ctrl-C hangs up. The conversation is stored like a call. The Talk page of the operator UI does the same from a browser while `cardea start` runs (`cardea ui pair` prints the code to sign in with).

To read what was stored:

```sh
cardea calls list <slug>
cardea messages list <slug>
```

## 4. Take a phone call

In the browser, open **Settings**, then **Phone line**: connect the phone company, pick a number, confirm the price and restart Cardea from the page. The rest of this section is the same at a terminal.

```sh
cardea start
```

`start` prints the operator address, one line per receptionist, and `Answering phone calls for: <slug>`. For a receptionist with a phone number it also opens the public listener on `127.0.0.1:8753`, starts the public address and points the number's voice webhook at it. Nothing else has to be configured. Call the number from another phone.

- A caller who fits your criteria is forwarded to your number. Your phone rings, you hear "Press 1 to accept", and the caller is connected when you press 1.
- A caller who does not fit, or whom you do not answer, leaves a message. `cardea messages list <slug>` shows it with a summary.
- A caller who says "please stop recording" has the recording stopped for that call, and you cannot turn it back on. You can stop it yourself from the live panel, and start it again.

If the purchase or the binding failed during setup, the receptionist still exists and its phone path is `pending`. `cardea doctor` fails and names the command that finishes it:

```sh
cardea settings wizard <slug> phone
```

It asks you to confirm at the terminal, because it may buy the number. It can be run as often as needed: a number already bought or already on the account is used and never bought twice. The operator API and the MCP surface cannot run it and cannot buy or bind a number; a setup that reaches Cardea through them keeps the phone path pending for you to finish at the terminal.

## 5. Add a text channel

The same receptionist can answer in Slack, Telegram or Discord. Telegram is the shortest: it needs one token and no public address. At a terminal:

```sh
cardea channels connect <slug> channel.telegram          # prints how to make the bot, then asks for its token
cardea channels list <slug>                              # "running" while cardea start runs
cardea channels audience <slug> channel.telegram guests  # let other people write to it
```

Until the last command the channel is for you only: it sends you a notice when a message was taken (if you gave your account number when you connected it), and anyone else who writes gets one fixed line. After it, whoever writes to the bot is screened like a caller. What they write and what comes of it is in `cardea calls list <slug>` and on the Live page, where you can take over. Use `channel.slack` or `channel.discord` for the other two.

[channels.md](channels.md) has the rest: what each platform sees, the limits, and how a chat account and a phone number become one person. [a2a.md](a2a.md) is about letting another agent in.

## What each path records

| How the caller reaches it | What is kept |
| --- | --- |
| Phone | The transcript, the outcome and any message on this machine. Audio, when you chose to record, is recorded and kept by your carrier under your own account, after an announcement to the caller. |
| Terminal (`cardea talk`) or the Talk page | The transcript, the outcome and any message. No audio. |
| A text channel | The transcript, the outcome and any message on this machine. The platform keeps its own copy of the chat. |
| Voice in a browser (`cardea talk <slug> --voice`) | Transcript only: no audio is recorded or stored. |

## Known limits

- **The quick-tunnel address changes on every start.** A `cloudflared` quick tunnel gets a new public address each time `cardea start` runs, so Cardea points your number at the new address on every start. Calls arrive only while `cardea start` is running. While it runs, Cardea checks the address once a minute and opens a new one when it stops answering. Quick tunnels carry no uptime guarantee; for a number people rely on, use `own_url` with an https address of your own.
- **Trial account limits.** On a trial carrier account the caller first hears the carrier's trial notice, the account can ring only numbers you verified on it (so a forward to an unverified number fails and the caller leaves a message), and it may own one number.
- **Voice in a browser is transcript-only voice.** `cardea talk <slug> --voice` keeps the transcript and no audio. For the live operator view, use the one-time browser link printed by `cardea start`. Both commands use the wizard settings.
- **A local forward is simulated.** In the terminal and in the browser nobody is dialled: a forward ends as `would forward to <label>`. Only a phone call rings your number. This is the simulated local forward.
- **Browser voice is held beside the phone.** A receptionist has one active voice runtime. When you ask for a phone number, the phone uses the carrier's speech. If you also answer yes to browser voice under "How do people reach it?", the wizard asks for the speech provider, its key and the local server, and keeps those settings in `response_rules.local_voice` while the carrier's speech stays the active runtime.
- **Browser voice can stay on your own computer.** The speech provider is OpenAI (OpenAI receives the audio) or a speech server of your own that speaks the OpenAI audio API (the audio stays on your own computer or server). With a model on your own computer the wizard suggests your own speech server; give its address, its two models and its voice, and no OpenAI key is asked. If the server does not answer, the voice stays off and `cardea doctor`, start and the Talk page say so; Cardea never sends the audio to OpenAI instead. [adapters.md](adapters.md) names two free servers.
- **Numbers and the public address from any surface.** `cardea numbers search|buy|bind` and `cardea tunnel status` are operations, so the operator API and the MCP server offer them too. Buying a number and binding it change nothing there: until the approvals queue lands, a remote call is refused with the terminal command, and a person confirms it at the terminal.
- **The model key is first used on the first reply.** The wizard stores the key without calling the provider; a wrong key, a model the provider does not have, or an account with no credit shows on the first reply. The caller hears only that the receptionist did not catch that. `cardea talk` prints the cause for you, for example `(for you: the model did not answer. llm.openai: the provider rejected the API key (HTTP 401). …)`, and for a phone call the same cause is a warning in the output of `cardea start`. `cardea settings wizard <slug> llm` changes the model or its key.

## The acceptance run

The automated tests run this whole path against fakes (`npm test -- wizard-e2e`). The run below is the same path against real providers.

`scripts/live-acceptance` runs it as a script ([live acceptance](testing/live-acceptance.md)). With no option it runs the whole sequence against fakes, and `scripts/verify` runs it that way on every check. `scripts/live-acceptance --spend` runs it against the real providers, using only what your setup wizard holds: the Plivo account, the Deepgram key, the model and its phone number. When the wizard does not hold one of them, the run spends nothing and names each missing item with the command that gives it. The live run buys numbers for the run and releases them afterwards. It places the calls from one number and answers as your phone on another. It waits for you to approve the move to your own server at a terminal, and writes the results into the ledger.

**Status: not done.** It has not been run against real providers. Record the time taken and every stumble when you run it.

This run is `first-receptionist-acceptance` in `docs/live-checks.yaml`, the ledger of every live check the first release depends on. The script also records `s11-16-one-phone`, `s11-09-own-server` and `plivo-callbacks`. A step it does not cover is still run by hand. Until the check has passed, release notes that promise phone calls carry "not proven live" (`npm run docs-check` refuses them otherwise).

1. A clean home goes through the wizard with a model and its key, fit criteria, a forward target, a phone number (search and buy) and a public address. *Scripted* (`cardea init` with setup answers). Go through `cardea init` at a terminal once as well, and note each question that was unclear and the total time.
2. `cardea doctor` reports no failure. `cardea settings show <slug>` shows the model, the number and no key. *Scripted.*
3. `cardea talk <slug>`: as a caller who fits, the conversation ends with `would forward to <label>`. Run it again as a caller who does not fit: it ends with `message taken (no fit)`.
4. `cardea talk <slug> --voice` with a screening file (README, "Talk to it by voice"): hold both conversations by voice in the browser.
5. `cardea start`, then call the number as a caller who fits: the operator's phone rings with the caller's number and the whisper, 1 is pressed, and the call is connected. Call again as a caller who does not fit: a message is taken. Call a third time as a fit caller and do not answer: the caller is asked for a message. *Scripted.*
6. `cardea messages list <slug>` shows the messages with their summaries. *Scripted.*
7. On a call with audio recording on, say "please stop recording" and confirm in `cardea calls list <slug>` that the call's recording state is `stopped`.
8. Stop `cardea start`, start it again, and confirm with one more call that the number follows the new public address.
9. `scripts/verify` ends with `VERIFY OK`.
