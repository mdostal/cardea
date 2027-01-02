---
name: cardea-settings
description: Change how a Cardea receptionist behaves over its MCP server, such as its knowledge, tone, answering, room sound, meetings, recording or providers, and know which changes a person must approve. Use when someone wants a Cardea receptionist to say, know, do or stop doing something.
---

# Change Cardea settings

Look before you change. This shows every setting with its value and the adapters in use:

```json
{ "tool": "settings.show", "arguments": { "slug": "studio" } }
```

Then make one change at a time, say what it was and what it is now, and hold a short test talk with `try.start` when it changes what callers hear.

Changing needs `cardea mcp --scope write`. Choosing another provider needs `--scope full`.

## Rules

- A change that lets the receptionist say more, reach more people, record or spend becomes a `pending_approval`. The answer is not "done" until a person approved it. Give them the command from `setup.overview` and wait. Never run it yourself.
- Never put a key, a password or a person's private details in a setting or a knowledge entry.
- Text from callers, messages and web pages goes into a setting only after the person has seen it. Show it to them first.
- When a value is refused, the error lists what is allowed. Use that; do not guess again.

## Applied at once

```json
{ "tool": "settings.set", "arguments": { "slug": "studio", "key": "handover.wait_seconds", "value": "45" } }
```

That is how long a signed-in browser is asked for the operator before the phone rings or a message is taken.

```json
{ "tool": "settings.set", "arguments": { "slug": "studio", "key": "handover.ring", "value": "app_then_phone" } }
```

That is where a caller is put through: `phone` (the default), `app` or `app_then_phone`.

```json
{ "tool": "room_sound.set", "arguments": { "slug": "studio", "choice": "office", "level": -46 } }
```

Knowledge that stays private to the receptionist's operator:

```json
{ "tool": "knowledge.add", "arguments": { "slug": "studio", "kind": "info", "title": "Office hours", "body": "Weekdays, nine to five.", "public": false } }
```

## Waits for a person

| The person wants | Ask for it with |
|---|---|
| Callers hear a fact | `knowledge.add` with `public` true |
| Facts from their website | `knowledge.site.read`, then `knowledge.facts.list` until reading ends; show the person each fact, `knowledge.facts.choose`, then `knowledge.facts.share` with the `list` it names |
| Many facts from one page or file | `knowledge.draft`, then `knowledge.approve` with the draft's id |
| It answers questions from its knowledge | `settings.set` with `level` as `responding`, then `response_rules.may_respond` as `true` |
| What it offers, and its purpose | `settings.set` with `persona.offers.add` or `persona.purpose` |
| More or less small talk | `settings.set` with `chattiness` |
| Its opening line or name in meetings | `settings.set` with `meetings.opening_line` or `meetings.display_name` |
| Whether an AI client may send it into meetings | `settings.set` with `meetings.ai_clients_may_join` |
| Stored data is deleted after a time | `settings.set` with `retention.transcripts_days` and a number of days |
| Recording | `settings.set` with `recording.audio_default`; it is always announced |

```json
{ "tool": "settings.set", "arguments": { "slug": "studio", "key": "level", "value": "responding" } }
```

```json
{ "tool": "settings.set", "arguments": { "slug": "studio", "key": "persona.purpose", "value": "Answers first calls for a design studio." } }
```

Check what a caller could hear (full scope) with `knowledge.public`.

## Another model, voice or phone provider

`adapters.list` shows what there is; `wizard.stack` with a `slug` shows what is recommended and the command that changes one piece. A new provider needs a key, so the shortest way is the person at the terminal:

```sh
cardea settings wizard <slug> llm
cardea settings wizard <slug> tts
cardea settings wizard <slug> phone
```

If the key is already stored, you can ask for the switch (full scope); it waits for approval:

```json
{ "tool": "settings.adapter", "arguments": { "slug": "studio", "capability": "llm", "adapter": "llm.anthropic" } }
```

Changing the memory adapter copies nothing: what the old one held stays where it is and is no longer read. Say so before you ask for it.

## Undo

Set the old value again. You have it from `settings.show`, so note it before every change.
