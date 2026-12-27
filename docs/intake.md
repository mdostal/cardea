# The setup interview

Somebody who has never seen Cardea says, in one conversation, what receptionists they want. Cardea asks, listens and writes a draft. It takes 15 to 25 minutes, by voice in a meeting, by voice in the browser, or typed in a terminal. Nothing is switched on or changed by it: a person reads the draft and sets the receptionist up.

It needs one receptionist that is already set up, with a model and an answer to the recording question (`cardea init`). That receptionist holds the interview; its own rules, knowledge, forwarding and booking are not used in it. Every interview has a name you choose, such as `first-interview`: 1 to 40 lowercase letters, digits and dashes. Do not use a person's or a company's name; it shows in lists.

## Start one

Typed, in a terminal (a good first try):

```sh
cardea talk <slug> --intake first-interview
```

By voice, on a page in the browser of this machine (it needs local voice set up):

```sh
cardea talk <slug> --voice --intake first-interview
```

In a meeting, by its link or its number and digits in a text file. The service must be running (`cardea start`) and the receptionist needs a way to join meetings ([meetings.md](meetings.md)):

```sh
cardea meetings join <slug> --from <file> --intake first-interview
```

Over the API and MCP that is `meetings.join` with `intake`. Interviewing somebody who rings the receptionist's own phone number is not built yet; a meeting that has a dial-in number works.

## What it asks

It says that this is the setup call and that later calls are different, then asks one question at a time. The order follows the conversation. Whatever was answered already is not asked again.

- What the company does, what it is called, and who gets in touch and why.
- How many receptionists, and for each one its job, the calls it takes, and whether it serves people outside, your own people or both. With one receptionist it proposes the calls from what you said about your callers, and you say yes or correct it.
- Who counts as one of your own people.
- What it may tell anybody, what it must never say, what always goes to a person, and who takes those calls. A phone number read out here is not kept in the draft: it is entered in the setup wizard.
- Bookings, and working hours. It suggests the time zone of this computer.
- What it does when it does not know the answer.
- How it sounds, its name and its voice.

What Cardea can know is not asked: the company's name and what it does, when this install already answers for one company and its website was read and checked; who is inside, when you said that you are the only one there; what follows from the job you gave a receptionist; and the voice, which you choose by ear on the page. All of that is written down as assumed and read back once with the rest.

When somebody is unsure, it suggests something sensible. If a question gets no answer twice, the suggestion is written down as assumed. After 18 minutes it only asks what it cannot do without.

Then it reads everything back in short pieces and asks after each one whether it is right: first what holds for the whole company, then each receptionist. A long answer is spread over pieces, never cut. When you correct something, it says what changed and asks whether the rest stands. A suggestion that was read out and got a yes counts as your answer. A piece that gets neither a yes nor a correction three times stays marked as open.

## Correcting a word while you talk

Speech recognition writes a name as it sounds. In the page, click a note, type it right and press Enter; keep talking meanwhile, nothing stops and nothing said is lost. A name corrected once, typed or spoken, is put right in every note, and the names Cardea knows are given to the speech service as a hint. A note you typed is not read back to you. In a terminal: `cardea intake note <slug> <interview> <item> "<value>"`, with `--about r1` for a receptionist's own note.

## Stopping and going on

They can stop at any time, or the line can drop. What was understood is saved after every turn. Start again with the same name and it goes on at the first thing still missing. Hold one conversation at a time under one name: with two, the later turn wins.

If somebody says "stop recording", the transcript stops and the interview ends there. What was noted before stays in the draft until you remove it.

## Passwords

It never asks for a password, code or key. When somebody reads one out, code takes it out before the transcript, the live view, the model and the draft see it, and they are told to enter it themselves in the setup wizard. This recognises the usual ways of saying one ("the password is …", "the alarm code is …", card numbers, keys); it cannot recognise a secret that is not called one. The sound of a meeting is never recorded during an interview, whatever the setting for meetings is. The speech service that turns the voice into text does hear it, as it hears every call.

## The short interview about what is missing

**Answer by talking** on the [Knowledge screen](knowledge.md#the-knowledge-screen) holds an interview named `gaps-<letters>-<number>`. The letters say what it asks: `s` what you offer, `r` who may be put through, `p` prices, `h` hours, `n` what never to say. It asks only those, one at a time, in fixed words, and keeps your answer as you said it. Say "skip" to leave one out. The answers go into the checked list, where you check them before anybody hears them. It makes no draft of a receptionist and is not shown under Interviews.

## Read the draft

```sh
cardea intake list <slug>
cardea intake show <slug> first-interview
cardea intake draft <slug> first-interview r1 --to front-desk.yaml
cardea intake remove <slug> first-interview
```

`show` lists every answer. `known` has the words it came from; `assumed` is a guess or a suggestion that nobody confirmed. Under it are the receptionists (`r1`, `r2`, …), whether each summary was agreed to, and the open questions.

`draft` writes one receptionist's file. `setup` holds the fields scripted setup takes: the short name, `answers` and `booking`. `answers.brand` is the company's name; when it was not given, it is left out and listed as open. `receptionist_name` is the name the receptionist goes by. `needs_a_person` lists what the interview cannot decide, such as letting it answer callers, what callers may hear, recording and keys. `answers` has everything that was said, `also_said` the sentences that fit none of the questions, and `open_questions` what is left. A draft holds each booking for a person to confirm, also when they asked for bookings straight into the calendar.

What an interviewee said is outside text. `show` and `draft` need the `read_sensitive` scope and return it as marked data ([control-surfaces.md](control-surfaces.md)). It fills in the draft and never changes how the interview runs.

`remove` deletes the interview and its drafts; the call records stay, with their transcripts. Erasing a person deletes the interviews they typed or spoke under their own contact. A meeting is not tied to one person, so remove an interview held in a meeting by its name.

## From the drafts to receptionists

Interview first, connections second (D105). When the drafts look right, review them and make all the receptionists at once:

```sh
cardea intake review <slug> first-interview
cardea intake apply <slug> first-interview --edits edits.json
```

`review` shows one card per receptionist: its short name, brand, blurb, type, sound, memory, recording, booking, knowledge levels, who it serves, and every answer, with `(assumed)` in front of the ones nobody said. Nothing is created. The interview never decides recording: a card has it off until you turn it on. A team receptionist starts on the built-in memory.

Everything on a card can be changed. Put the changes in a JSON file, a list with one entry per card you change, and pass it to `review` to see the result and to `apply` to use it:

```json
[
  { "id": "r1", "slug": "front-desk", "brand": "Example Shop", "booking": "hold", "recording": true },
  { "id": "r2", "levels": ["public", "receptionist"], "audience": "inside" },
  { "id": "r3", "skip": true }
]
```

The fields are `slug`, `brand`, `blurb`, `sound`, `booking` (`off`, `hold`, `book`), `levels`, `audience` (`outside`, `inside`), `answering`, `recording`, `assistant` (its name), `facts` (a list of `title` and `body`: what callers may hear) and `skip`; `playbook` is how it handles a conversation, which only its model reads. A draft never lets a receptionist answer callers; set `answering` to `true` on the card to do that.

`apply` shows every card again, with the protected settings each one changes, and asks once for the whole batch. Only a person at the terminal can say yes: a script cannot, also not with `--yes`, and over the API and MCP `intake.apply` only creates a pending approval that `cardea approve` shows with the same cards (D41). If one receptionist cannot be made, it stops and says which ones were made so far.

Then it lists the connections the receptionists need, in this order, and the command for the first one:

1. a calendar, only when a receptionist holds or books meetings;
2. a phone number or a meeting account, so callers reach them;
3. mail, when the interview said which calls go to a person;
4. contacts, when a receptionist answers your own people.

A connection this install already has, such as a calendar connected before the interview, is kept and shown as already connected; it is not asked again.

What was said reaches the receptionist: its name; what it may tell anybody, what you do and the hours, as public knowledge entries; and its job, the calls it takes, what it never talks about and who takes over, as the text it runs a conversation by. An answer nobody gave never becomes something callers hear.

The operator app has the same review on its Interviews page: one card per receptionist, assumed answers marked, every field editable. Its Create button sends `intake.apply`, and the signed-in person approves it on the same page (D110); nothing is created before that.

## Setting up by talking

PANT-3461. On a new install the start page offers **Talk it all through** (`/ui/start/interview`) among its other ways, beside the four places of [the first five minutes](first-five.md). It asks for a model and its key when there is none, then holds this interview by voice (with a Google key, or another configured voice) or by typing, in about fifteen minutes. The notes fill in beside the talk. At the end the same page shows the draft to change, create and approve, and then leads to a talk with the new receptionist and to the calendar and phone steps on Home.

The interview is held by a receptionist called `setup-helper`, which `setup.talk.start` makes once: no number, no calendar, answering off, recording off. It uses the model the install was given, and so do the receptionists created from the talk. Leave the page and come back, and the talk goes on where it stopped; "Start a new talk" begins another and keeps the old one. The helper stays on the install so you can talk through the next change; it is not offered in the receptionist list.

```sh
cardea setup talk            # says which interview to hold
cardea talk setup-helper --intake setup-1
```

A practice talk, on the Talk page or in "Try it now", answers from what callers may hear although answering callers is still off, because only you can reach it. A caller gets those answers once you switch answering on.

Typing instead of talking is covered by `cardea talk <slug> --intake <name>`: the typed interview writes the same drafts.
