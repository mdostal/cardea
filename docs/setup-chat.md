# Setting up by chatting

PANT-3394. A new install has no receptionist yet. Its first page, `/ui/start`, offers two ways to make one:

- **Tell me what you want**: a typed chat, with the plan it fills in beside it.
- **Step by step**: the setup wizard, unchanged.

## Try it

```bash
cardea setup browser          # prepares the home, starts Cardea, prints the address and a code
```

Open the address, sign in and choose **Tell me what you want**. The first step on the page is a model and its key (`cardea setup model` does the same at a terminal). The chat asks about the assistants first (name and manner), then what they do, then who may do which. Everything in the plan can be typed over by hand, also while the chat answers. **Just set it up** fills every open place with a default and marks it as a guess; it needs no model.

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
- Keys, codes and phone numbers are taken out before anything is stored or sent to the model.
- The model only notes and words. What is asked, whether the draft is ready and what is created is decided in code. A reply that claims something was created, saved or switched on loses that sentence.
- "I'll be right back" gets no reply and no question until the person writes again.
- Create goes through the same path as the browser wizard. A role for people outside is made at once with answering off and recording off. A role for the team, an assistant on both sides of the wall, and an assistant's manner or character become pending approvals for `cardea approve` (D41). When they are approved, the open page goes on by itself.

## Proposed, not yet decided

These have no decision number; the operator has not ruled on them.

- The model set with `cardea setup model` is the default for the whole install.
- The start page replaces the wizard as the first page of a new install.

## Not there yet

- Talking instead of typing.
- The words about a job ("repairs and opening hours") are stored as the receptionist's description. They do not become knowledge or rules.
