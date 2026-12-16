# Your first receptionist

This page takes you from a fresh clone to a receptionist you can talk to: first by typing, then on a real phone number. Everything is set up by one command, `cardea init`, the setup wizard. You do not arrange a provider account, a key or a number beforehand: where the wizard needs one it tells you where to get it and asks for it.

After the wizard, `cardea start` and `cardea talk` read the receptionist from what the wizard stored: its settings in the instance home and its keys in the home's secrets file. There is no config file to write and no environment variable to set.

## 1. Install

Node 24.15 or newer.

```sh
npm ci && npm run build
cardea() { npm run -s cardea -- "$@"; }
cardea version
```

The instance home is `cardea` under your XDG data directory, or wherever `CARDEA_HOME` or `--home` points. It must be outside any git checkout.

## 2. Run the wizard

```sh
cardea init
```

The wizard asks, in this order. Enter takes the answer shown in brackets.

1. **Your receptionist.** A slug (its short name in commands), the brand callers hear, and one line on what it is for.
2. **What kind of receptionist.** Enter for `incoming-calls`.
3. **The model.** Choose a provider (`llm.openai`, `llm.anthropic`, `llm.google` or `llm.openai-compatible` for a local model server). The wizard names the page where you create a key, offers the provider's fast model as the default, and asks for the key at a masked prompt. With no model chosen the receptionist cannot hold a conversation.
4. **Screening.** Who should be put through to you, as short criteria separated by `;`. Every caller is asked for their name, their company and what the call is about. With no criteria, nobody is put through and every caller leaves a message.
5. **Where a fit caller is put through.** Your own phone number in international form, and what the receptionist calls it. Leave it empty to take messages only.
6. **Call recording.** Whether phone calls are recorded as audio. The prompt shows what callers hear and how they stop it; `record` is preselected at a terminal (Enter means yes), while an answers file or `--yes` without the key leaves it not chosen. When meetings are set up and the joiner can record audio, the wizard asks the same for meetings (`meetings.record_audio`); where the joiner cannot record, the question is skipped and the review says why.
7. **How people reach it.** The terminal always works. Answer yes to "Answer a phone number?" to set up the phone path in the same run; the remaining steps then follow.
8. **The carrier account** (phone only). Choose Plivo (the default) or Twilio. The wizard masks the account credentials. Plivo uses a Deepgram key for speech. Choose whether to buy, use an owned number or skip. See [Plivo setup and shared lines](phone.md#plivo-setup-and-acceptance).
9. **The number** (phone only). Type a number the account owns, or leave it empty to choose from a list after the review.
10. **The public address** (phone only). `cloudflared`, a quick tunnel Cardea starts by itself, or `own_url`, an https address of yours that already forwards to this machine.
11. **Review.** Everything you answered, with keys shown only as "set". Nothing is created before you confirm.

When the phone path was chosen and no number was named, the wizard then checks the carrier account with the key you just typed (held in memory, not stored yet), lists the numbers on offer with the monthly price exactly as the carrier reports it, and buys the one you pick only after you type it back. A number typed back wrongly buys nothing and creates nothing.

Setup does not change `response_rules.may_respond`: it stays `false`, and no flag, `--yes` or answers file can set it. For a type that may respond, setup also asks whether it may answer callers' questions; that stays off until you turn `may_respond` on as well ([response-rules.md](response-rules.md)).

Then check it:

```sh
cardea doctor
cardea settings show <slug>
```

`doctor` exits non-zero when something would stop the receptionist from working, and each failure names the command that fixes it.

### Without a terminal

`cardea init --answers <file>` takes every answer from a file and asks nothing. [`answers.example.yaml`](../answers.example.yaml) lists every key. A key or token is never written in the file: a key ending in `_FILE` names a file that holds it, for example `llm.openai.API_KEY_FILE: /run/secrets/model-key`. A scripted run is held to the same rules as the terminal: it is refused, naming the field, if it sets `may_respond`, leaves out `recording.audio_default`, or carries a key or token inline. A script buys a number only when it names the number (`phone.number`) or sets `phone.buy: first_match`.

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

- **The quick-tunnel address changes on every start.** A `cloudflared` quick tunnel gets a new public address each time `cardea start` runs, so Cardea points your number at the new address on every start. Calls arrive only while `cardea start` is running. Quick tunnels carry no uptime guarantee; for a number people rely on, use `own_url` with an https address of your own.
- **Trial account limits.** On a trial carrier account the caller first hears the carrier's trial notice, the account can ring only numbers you verified on it (so a forward to an unverified number fails and the caller leaves a message), and it may own one number.
- **Voice in a browser is transcript-only voice.** `cardea talk <slug> --voice` keeps the transcript and no audio. In this version it is still started from a screening file and environment variables rather than the stored receptionist; see the README section "Talk to it by voice".
- **A local forward is simulated.** In the terminal and in the browser nobody is dialled: a forward ends as `would forward to <label>`. Only a phone call rings your number. This is the simulated local forward.
- **Browser voice is held beside the phone.** A receptionist has one active voice runtime. When you ask for a phone number, the phone uses the carrier's speech. If you also answer yes to browser voice under "How people reach it", the wizard asks for the speech provider, its key and the local server, and keeps those settings in `response_rules.local_voice` while the carrier's speech stays the active runtime.
- **Numbers and the public address from any surface.** `cardea numbers search|buy|bind` and `cardea tunnel status` are operations, so the operator API and the MCP server offer them too. Buying a number and binding it change nothing there: until the approvals queue lands, a remote call is refused with the terminal command, and a person confirms it at the terminal.
- **The model key is first used on the first reply.** The wizard stores the key without calling the provider; a wrong key, a model the provider does not have, or an account with no credit shows on the first reply. The caller hears only that the receptionist did not catch that. `cardea talk` prints the cause for you, for example `(for you: the model did not answer. llm.openai: the provider rejected the API key (HTTP 401). …)`, and for a phone call the same cause is a warning in the output of `cardea start`. `cardea settings wizard <slug> llm` changes the model or its key.

## The acceptance run

The automated tests run this whole path against fakes (`npm test -- wizard-e2e`). The run below is the same path against real providers. It needs a person, a model key and a carrier account, so it is not part of any automated check.

**Status: not done.** It has not been run against real providers. Record the time taken and every stumble when you run it.

1. On a clean home (`export CARDEA_HOME="$(mktemp -d)"`), run `cardea init` at a terminal and go through the wizard to the end: a model with its key, fit criteria, your own number as the forward target, recording on, a phone number (search and buy), the quick tunnel. Note each question that was unclear and the total time.
2. `cardea doctor` reports no failure. `cardea settings show <slug>` shows the model, the number and no key.
3. `cardea talk <slug>`: as a caller who fits, the conversation ends with `would forward to <label>`. Run it again as a caller who does not fit: it ends with `message taken (no fit)`.
4. `cardea talk <slug> --voice` with a screening file (README, "Talk to it by voice"): hold both conversations by voice in the browser.
5. `cardea start`, then call the number from another phone as a caller who fits: your phone rings, you press 1, and you are connected. Call again as a caller who does not fit: a message is taken. Call a third time as a fit caller and do not answer your phone: the caller is asked for a message.
6. `cardea messages list <slug>` shows the messages with their summaries.
7. On a call with audio recording on, say "please stop recording" and confirm in `cardea calls list <slug>` that the call's recording state is `stopped`.
8. Stop `cardea start`, start it again, and confirm with one more call that the number follows the new public address.
9. `scripts/verify` ends with `VERIFY OK`.
