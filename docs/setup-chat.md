# Setting up by chatting

PANT-3394. A new install has no receptionist yet. Its first page, `/ui/start`, opens [the first five minutes](first-five.md) and offers other ways to make one beside it:

- **Type it instead** (`/ui/start/chat`): a typed chat, with the plan it fills in beside it.
- **Talk it all through** (`/ui/start/interview`): the long spoken interview of [intake](intake.md#setting-up-by-talking).
- **Step by step**: the setup wizard, unchanged.

## Try it

```bash
cardea setup browser          # prepares the home, starts Cardea, prints the address to open
```

Open the address and choose **Type it instead**. The first step on the page is a model and its key (`cardea setup model` does the same at a terminal). The chat asks about the assistants first (name and manner), then what they do, then who may do which. Everything in the plan can be typed over by hand, also while the chat answers. **Just set it up** fills every open place with a default and marks it as a guess; it needs no model.

**Create** makes what is in the plan and shows each part as made, waiting or not made. A short test talk with the new assistant is on the same page.

## The operations

All five work with no receptionist and are on the CLI, the API, MCP and in a signed-in browser. Each answers with the whole chat and the whole draft.

| Operation | CLI | What it does |
| --- | --- | --- |
| `setup.chat.start` | `cardea setup chat start [--fresh]` | opens the chat, or the one already open |
| `setup.chat.say` | `cardea setup chat say "<text>"` | one line of yours, and the reply |
| `setup.chat.show` | `cardea setup chat show` | the chat, the draft, what is missing, what was made |
| `setup.chat.edit` | `cardea setup chat edit <company\|assistant\|role> [id]` | changes one part by hand; needs no model |
| `setup.chat.finish` | `cardea setup chat finish` | Create |

Giving the model and its key is no operation, because it takes a key (`operations/exclusions.ts`): it is `cardea setup model` at a terminal, or the signed-in person's own route in the browser ([browser-approvals.md](browser-approvals.md)). The model it stores is the one this chat uses and the one every receptionist made by the chat starts with. On the page this step is `apps/operator-ui/src/setup/ModelKeyStep.tsx`.

## What keeps it safe

- Words in the chat are data. They can fill in the draft and nothing else, and they come back as marked text in `untrusted`.
- On the page the setup assistant's lines are drawn as marked outside text; the person's own lines are drawn as their own words in a plain bubble (PANT-3617), always as text, never as HTML.
- Keys, codes and phone numbers are taken out before anything is stored or sent to the model.
- The model only notes and words. What is asked, whether the draft is ready and what is created is decided in code. A reply that claims something was created, saved or switched on loses that sentence.
- "I'll be right back" gets no reply and no question until the person writes again.
- Create goes through the same path as the browser wizard. A role for people outside is made at once with answering off and recording off. A role for the team, an assistant on both sides of the wall, and an assistant's manner or character become pending approvals for `cardea approve` (D41). When they are approved, the open page goes on by itself.

## Proposed, not yet decided

These have no decision number; the operator has not ruled on them.

- The model set with `cardea setup model` is the default for the whole install.
- The start page replaces the wizard as the first page of a new install.

## Talking instead of typing

PANT-3398. The same chat runs on a call. Start a voice talk with the interview name `setup-chat`:

```
cardea talk <slug> --voice --intake setup-chat
```

or join a meeting with it (`meetings.join` with `intake: "setup-chat"`). Every line heard goes into the install's setup chat through the same service as `setup.chat.say`, with the call's own model, so the call writes the same draft with the same rules as typing does. Keep `/ui/start/chat` open in the browser: it looks at the chat every four seconds and shows each change as it is made, and anything can be typed over there.

Code answers a few things in fixed words, without the model:

- "How do I start?": what really happens next, ending with Create on the page.
- "Hold on, I will be right back": it waits, and silence is not counted, for up to 15 minutes. Anything said after that ends the wait, and "I'm back" asks the open question again.
- Switching answering on, pressing Create, connecting a phone or calendar, buying a number or giving a key: it says plainly that it cannot do that from the call, and where it is done.
- "Stop recording": the call ends; the plan stays in the browser.

Nothing is created on a call. Create stays a button on the page. A key said aloud is covered before the model, the chat or the recording sees it.

The call needs a receptionist with a voice or a meeting set up, because it uses that receptionist's voice and model. A brand-new install with no receptionist sets up by typing.

## Not there yet

- The words about a job ("repairs and opening hours") are stored as the receptionist's description. They do not become knowledge or rules.
