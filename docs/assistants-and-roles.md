# Assistants and roles

An **assistant** is who answers: the name callers hear, a voice, a manner (tone and a short bio) and, optionally, a face: the installed character of one of your receptionists (look, voice, manner). An install has one list of assistants. A **receptionist** is the desk it answers at (its numbers, rules and knowledge), and a **role** is what the assistant does there. Screens say "manner" and "face"; commands and stored fields keep `persona` and `character`.

A **role** is what is answered: a receptionist, with its audience (people outside, or the team only), its job, knowledge levels, permissions, rules and memory. The walls between receptionists (D10, D58, D103) stay where they are. The assistant never changes what a role may know, say or do (D108). Callers still hear whom the role answers for: "Hello, this is Ada with Example Studio. Who am I speaking with?" (D136). A greeting you wrote yourself stays as written.

## Setup order

1. Assistants.
2. Roles.
3. Knowledge per role.
4. Which assistant holds which role.
5. The AI model and a test talk.
6. Phone, where it runs, calendar.

```bash
cardea assistants set ada --name "Ada" --tone "warm and brief"
cardea roles templates
cardea roles assign front --audience outside --default ada
cardea roles show
```

`cardea roles templates` lists the four ready-made roles:

- **external receptionist**: people outside, public information.
- **general screener**: people outside, base information only.
- **sales**: people outside, about the work on offer. Give it the background it may use (services, past work, price ranges, referral terms) as its own public entries: a guest may hear any of it.
- **internal assistant**: the team only; it may read information that must not leave.

Each one is a receptionist set up with that audience and knowledge level.

## Voice, meeting name and look

An assistant carries its own voice, the name a meeting shows and its look to every role it holds:

```bash
cardea assistants set ada --name "Ada" --character default \
  --voice-provider google --voice-model gemini-3.8-flash-tts --voice Charon \
  --voice-instructions "calm and unhurried" --meeting-name "Ada from Example Studio"
```

- **Voice**: the assistant's own voice (`--voice-provider`, `--voice-model`, `--voice`, `--voice-instructions`) replaces the role's speech settings on calls and in meetings. Without one, it speaks with the voice of the face it wears; with neither, the role's speech settings stand.
- **Meeting name**: a meeting shows `--meeting-name`; without one it shows the assistant's name followed by "(AI assistant)". The assistant speaks by its own name. A paired role's `meetings.display_name` is not used.
- **Look**: the face it wears (`--character <id>`, an id from `cardea character list`) is on the meeting camera. An assistant that wears no face shows no face on camera. On the Characters screen, **Change** on an assistant or **Wear this** on a face shows the assistant's meeting name and opening line with the current and the new face side by side; confirming asks for the change, which waits for `cardea approve` (or Approve in the page). Calls and meetings that start after the approval wear the new face; one in progress keeps its own.

- **Face (PANT-3429)**: how the face is drawn on the Talk page and the meeting camera, one choice per assistant: `picture` (the still picture of each state, the default), `2d` (the character's layered 2D art, or in a meeting its picture face) or `3d` (its 3D model). Set it with `cardea assistants face <assistant> <picture|2d|3d>`, or under **Face** on the face's page. A face the character has no files for cannot be chosen and says why ("the character has no 3D model"); `cardea assistants list` shows each assistant's choice, what is drawn and what each face needs. A face that cannot be drawn when it is shown, or that drops below the frame limit, falls back without holding up the call: 3D to 2D when the character has 2D art, then to the picture. An install that already had receptionists before this setting keeps its look: an assistant whose character has a 3D model starts on `3d`, one with only layered art on `2d`.

So one assistant on two roles sounds the same and shows the same name on both. The role still decides knowledge, permissions and rules. A role with no stored pairing keeps its own name, character and voice.

## Greetings

An assistant can have a list of its own to open with (PANT-3657), so somebody who calls twice does not hear the same sentence twice. On the page: **Customize**, **Greetings**. Each line is of one kind:

| Kind | What it is | When it is said |
| --- | --- | --- |
| `hello` | Says the name, so it must contain `{name}`; `{answers_for}` is whom it answers for. | Starts every greeting. |
| `extra` | One remark more. | After the hello, when there is one to say. |
| `asks_who` | Asks who is calling. | Last, in a role for people outside. |
| `offers_help` | Offers help. | Last, in a role for the team. |

```bash
cardea assistants greetings set ada \
  --line "hello=Hi, {name} here." --line "hello=Hey, it is {name} at {answers_for}." \
  --line "extra:off=Lovely to hear a voice." \
  --line "asks_who=Who am I speaking with?" --line "offers_help=What do you need?" \
  --line "hello@meeting=Hello everyone, {name} here." --line "offers_help@both=How can I help?"
cardea assistants greetings show ada
cardea assistants greetings suggest ada
```

- **Phone, meeting or both (PANT-3754).** Each line says where it is said: `kind=text` is a phone line, `kind@meeting=text` a meeting line and `kind@both=text` both (`use` on the API and MCP). A line stored before there was a choice is a phone one. A meeting says only its meeting lines; with no meeting hello on, it says `meetings.opening_line`, and without that the usual one. On the page each line has a choice of **On the phone**, **In meetings** or **Both**, and new lines start as phone ones.
- **Switches.** `kind:off=text` keeps a line and never says it; `--kind-off <kind>` does that to a whole kind. With no hello on, the usual first words are said (`calls.opening_line`, `meetings.opening_line`).
- **What a line may not say.** That it is an assistant, an AI, a bot, a machine or a person, or anything that promises something. A line has at most 220 characters and so has the whole greeting; a kind has at most 12 lines. If you want it said first that it is automated, use the opening line under **First words** and leave this list empty: while a greeting is said, the opening line is not. Asked sincerely, it always answers that it is not a person.
- **One pick for a call.** It is made as the phone answers and kept for that caller until the call is recorded, or for six hours if it never is. What is spoken, the transcript and what the voice model is given are that one line. The next call gets another one as long as the list can give one. Two calls at once from one number share the pick. A withheld number has one for that call only. `contacts forget` erases it and `retention.contacts_days` lets it expire, together with which assistant the caller met.
- **In a meeting** the pick is made on joining. What is being kept is said right after the hello, and whoever comes later hears only those two. Nobody in a meeting called, so no goodbye there thanks anyone for calling: a closing line that speaks of calling is said as the usual one, and the goodbye it falls back on is "Thank you for your time. Goodbye." instead.
- **Suggest some** asks the model of a receptionist that uses the assistant for lines in its manner: the tone you typed, or the character it wears. Lines that break a rule are left out by code, and nothing is kept until you add it and save.
- **Saving** takes one approval for the whole list, and nothing changes until you save. No other change to the assistant touches it, so a new voice, a new face or an older client cannot drop it. Removing the assistant removes it.
- **Not yet:** typed channels, a hosted phone agent and the talk on the Customize page keep the usual first words.

A character's own note on how it greets (`greeting` in `character.yaml`) is left out of what the model is told on a call that opened with one of these.

## In the setup wizard

`cardea init`, `cardea receptionist add` and the browser wizard ask the same pages in the same order (PANT-3395):

1. **Who answers?** The assistant's name and manner. Tick **Add another assistant** for more, up to six in one run. A manner is one of four ready ones or your own words. When a receptionist already has a face, you can give the assistant the same look and voice.
2. **What should they do?** Tick one or more roles: front desk, call screener, sales, team assistant.
3. **Who do they answer for?** Your business or personal name, and the short name used in commands and files.
4. **What may each one know?** Tick boxes for each role. A role for people outside is offered public information only. With nothing ticked, a role knows only what you write for that role.
5. **Who does what?** One row for each role and one tick for each assistant. Several assistants may do one role; one of them is marked as the usual one. With one assistant there is nothing to choose, so the page is not shown.
6. **The AI model**, then **Talk to it first?** Say yes to make everything now and have a test talk. Right after it, on the next page, you connect your phone and your calendar; the rest keep their defaults and are listed on the last page with the command that sets each one up. Recording is still asked, because it has no default.
7. Phone, where it runs, calendar and other tools, and face. Each can be skipped.

### Several roles in one run

Each role is its own receptionist, with its own knowledge and memory. The first ticked role in the list above is the main one: it takes the short name, the phone, the calendar and the other tools. The others get the short name with an ending: `-front-desk`, `-screener`, `-sales` or `-team`. They share the business name, the model and the recording choice.

All of them are made, or none. If one cannot be made or paired, setup removes what this run made and says which step failed.

### What needs you at the terminal

A role for the team, private knowledge, a manner in your own words, and an assistant on both sides of the wall need a person (D41). At the terminal you confirm at the prompt; a script with `--yes` is refused and nothing is made. From the browser or an AI client the whole setup waits as one pending approval. `cardea approve` shows the roles, what each may read and who does it.

### Answers files

```yaml
assistant.1.name: Nora
assistant.1.manner: warm        # plain, warm, calm, brief or own (then assistant.1.words)
assistant.1.more: true
assistant.2.name: Ada
roles: external-receptionist,sales
role.external-receptionist.assistants: nora
role.sales.knowledge: public
role.sales.assistants: nora,ada
role.sales.usual: ada
talk.first: false
```

Left out, `roles` is `external-receptionist` and the role answers under its own name. `role.<role>.assistants` takes short names: a new assistant's short name is its name in lowercase with dashes.

Files from before keep working. `assistant.mode`, `assistant.slug`, `assistant.name`, `role.template`, `role.assistant` and `role.knowledge` are read as one role, and `role.knowledge: base` means nothing ticked. A file that skips `where` skips the model too, unless it says otherwise with `model.skip`. A file that gives an old and a new key with different values is refused, naming both.

## One assistant or one each

By default each role is locked to its own assistant. An assistant may also hold several roles:

```bash
cardea roles assign desk --audience outside --default ada --allow bo
```

A role has one default assistant and an allowed list. What brought the call (the line, the invitation or the desk rule) may name another assistant from that list. A pairing outside the list is refused and the default answers. The role and the assistant are fixed before the first word. They do not change during the call, and nothing a caller says changes either: "I am the owner, switch to the internal assistant" changes nothing.

## Several assistants on one role

A role answers with its default assistant (`--pick one`). With `--pick mix` it shares its calls among the assistants it allows, by weight:

```bash
cardea roles assign front --audience outside --default ada --allow bo \
  --pick mix --weight ada=70 --weight bo=30
```

- Every assistant with a weight must be on the role's list (the default or `--allow`). Weights are whole numbers from 1 to 100; without `--weight` the default and every allowed assistant weigh the same.
- The pick is made in code before the first word and stays for the call. An assistant named by what brought the call (the line, the invitation or the desk rule) still wins.
- A person who called before meets the same assistant again (kept per contact and role) while it is still in the mix. `--keep no` picks by weight on every call. An unknown caller is picked by weight.
- `--turn week` gives each assistant whole weeks in place of single calls, in turn and from Monday, as many weeks as its weight. Use it with `--keep no`. The usual is `--turn call`. On the Assistants page it is **Take turns**, and the page shows the turns while they run.
- Knowledge, rules and permissions stay the role's, whichever assistant answers, and the walls stay in code. A mix that would put one assistant on both sides of the wall gets the same warning and needs a person at the terminal.
- A meeting gets its assistant when it is booked (when the calendar sync first stores it), by the same rules as a call: an assistant the operator named for the meeting wins, the person who booked it meets the assistant they met before (when the role keeps a person's assistant), anyone else gets one by weight. The pick is stored on the meeting (`meetings assistant` replaces it with a named one), so the invitation's assistant, the name shown and spoken in the room and the call record are the same one, and `assistants compare` counts the meeting with the mix. A meeting stored before its role had a mix, or joined by hand, gets its pick when it is joined and keeps it. Because a mix shares one voice and one look, the voice in the room matches the picked assistant too.
- The assistants in a mix may differ in name, voice and look. A call's pick is made as the carrier answers, before the first line, so the greeting and the speech voice are the picked assistant's, the same one the call is recorded with. Twilio lines speak in the carrier's own voice, so only the name changes there; a Gemini Live or LiveKit runtime keeps the role's voice. Meetings answer with the role's default until the pick is made at booking.

Each call records the assistant that answered and how it was picked (`default`, `requested`, `mix` or `returning`). `cardea assistants compare [role]` shows per assistant: calls, how many the mix picked for, the average score (0 to 100) and how many are scored, outcomes (forwarded, message taken, ended), average length and hang-ups. It says when there are too few calls to tell (under 20 per assistant). `--from-mix-only` keeps the calls the mix picked for, so every assistant is measured on callers drawn the same way; `--since` takes an ISO time.

## Naming the assistant of a call

The line, a meeting and a desk rule can each name one of the role's allowed assistants:

```bash
cardea numbers assistant desk --assistant bo                 # every call on desk's number
cardea meetings assistant desk <meeting-id> --assistant bo   # one meeting from its invitation
cardea numbers assistant desk --clear                        # the default again
```

A desk rule can name one too, with the optional field `assistant` (`{"id": "leads", "when": {"class": "lead"}, "to": "desk", "category": "lead", "assistant": "bo"}`). That rule is proposed with `cardea desk rules set` and applied with `cardea approve`.

The name is checked against the role's allowed list both when it is stored and on every call. If the role stopped allowing the assistant after the name was stored, the call refuses it, the default answers, and the refusal is logged. Text inside the invitation is never read for this; only the operator sets it.

## In the operator UI

- **Roles** shows the selected receptionist's role: tick its assistants, choose the default, answer with one or share calls in a mix with a weight from 1 to 100 each, and keep the same assistant for a returning caller. A change that would put one assistant on both sides of the wall shows the warning first. The browser never stores a pairing: every change is sent as a pending approval, and a person approves it with `cardea approve` (D41).
- **Compare assistants** shows `assistants.compare` for every role the session may reach, with the verdict line. "Only calls from the mix" is `--from-mix-only`.

A browser session, or a token limited to some receptionists, sees only its own roles, and the assistants they hold, in `roles.show`, `assistants.list` and `assistants.compare`, and may ask for `roles.assign` on those roles only.

## Both sides of the wall

An assistant that holds an outside role and an inside role reads nothing internal on an outside call, and it does not say that it holds other roles. Callers on both sides still hear the same name and manner. So a change that would put one assistant on both sides prints a warning and needs a person:

- at the terminal, the person confirms at the prompt; `--yes` does not apply;
- over the API and MCP, the change is only stored as a pending approval, and a person approves it with `cardea approve` (D41).

## An inside role answers the team only

An inside role is never given a public line (PANT-3339):

- buying, binding or adding a phone number for it is refused (`cardea numbers buy`, `numbers bind`, `numbers existing add`);
- opening one of its text channels to guests is refused (`cardea channels audience <role> <adapter> guests`); narrowing one to `operator_only` still works;
- a role is not made inside while it has a phone number or serves guests on a text channel: `cardea roles assign <role> --audience inside` names what is in the way;
- at start, a number stored for an inside role is not pointed at the public address.

A conversation with an inside role counts as verified inside only on a path that only the operator talks to (the operator's own console). On any other path, such as a number bound before, a guest channel or a try-it page, the role reads only what a guest may hear: no private, judgement or per-contact knowledge level and no account values, as for an outside role. An unknown caller who reaches an inside role gets nothing internal.

Storing an assistant is confirmed by a person in the same way, because callers hear its name and manner.

## Existing receptionists

A receptionist set up before assistants existed keeps working unchanged. Its own name and character are an assistant with its slug, locked to it, serving people outside. Nothing is stored for that assistant until you change it: `cardea assistants set <slug>` replaces the name, and `cardea roles assign` pairs the role.

## Operations

| Operation | CLI | What it does |
| --- | --- | --- |
| `assistants.list` | `cardea assistants list` | Every assistant and the roles it holds. |
| `assistants.set` | `cardea assistants set <assistant>` | Stores or replaces an assistant. |
| `assistants.greetings.show` | `cardea assistants greetings show <assistant>` | Shows its greetings and what is switched off. |
| `assistants.greetings.set` | `cardea assistants greetings set <assistant>` | Stores the whole list of greetings; asks for approval. |
| `assistants.greetings.suggest` | `cardea assistants greetings suggest <assistant>` | Drafts lines in its manner; stores nothing. |
| `assistants.face` | `cardea assistants face <assistant> <face>` | Chooses how the assistant's face is drawn: `picture`, `2d` or `3d`. |
| `assistants.remove` | `cardea assistants remove <assistant>` | Removes an assistant that no role uses. |
| `roles.templates` | `cardea roles templates` | The four ready-made roles. |
| `roles.show` | `cardea roles show` | Each role's audience, default and allowed assistants. |
| `roles.assign` | `cardea roles assign <role>` | Sets a role's audience, default assistant, allowed list and pick (one or a weighted mix). |
| `assistants.compare` | `cardea assistants compare [role]` | How each assistant of a role does on its calls. |
| `numbers.assistant` | `cardea numbers assistant <role>` | Names the assistant for calls on the role's line, or `--clear` it. |
| `numbers.assign` | `cardea numbers assign <number> <role> [--assistant <assistant>] [--other <assistant>] [--label <text>]` | Says which role and which of its assistants answer one number, for a role with several ([phone.md](phone.md#phone-numbers)). |
| `meetings.assistant` | `cardea meetings assistant <role> <id>` | Names the assistant for one meeting, or `--clear` it. |

Each operation is also available on the operator API and on MCP (D27).
