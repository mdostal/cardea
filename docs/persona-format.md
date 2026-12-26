# Starter personas

PANT-3532. A starter persona is a way of coming across that somebody can pick on the **Customize** page and then change word by word: a suggested name, a manner, a line to hear and what it suits. Cardea ships ten. Each is one small YAML file, so adding one needs no code.

A starter is words only. It sits below the fixed rules, like any other persona text, and it cannot change what a role may do, what it knows or who it may call: a file with any other field is left out.

## Your own

Put a file in `<home>/personas/`, for example `night-shift.yaml`, and open the Customize page again. Your own come first. One with the same name as a shipped starter (`warm-and-sweet.yaml`) takes its place.

```yaml
format_version: 1
title: "Night shift"
name: "Wren"
suits: "Hotels and clinics after midnight"
tone: "Low, unhurried and kind."
bio: "Assumes the caller is tired. Says one thing at a time and repeats a number slowly without being asked."
line: "Good evening. It's quiet here, so take your time. What do you need?"
speaking_style: "Soft and slow, close to the microphone."
voice_words: [soft, gentle, warm]
```

| Field | Needed | What it is | At most |
| --- | --- | --- | --- |
| `format_version` | yes | `1` | |
| `title` | yes | What the choice is called | 40 characters |
| `name` | yes | A name to suggest. The person decides | 60 |
| `suits` | yes | Who it is good for | 120 |
| `tone` | yes | How it sounds. Becomes the assistant's tone | 120 |
| `bio` | yes | How it behaves. Becomes the assistant's bio | 300 |
| `line` | yes | Something it would say on the phone. This is what **Play** speaks | 300 |
| `speaking_style` | no | Directions for speech providers that take them | 300 |
| `voice_words` | no | Words that fit a voice, best first. The page suggests a voice whose description has one | 6 words |

The file name holds lowercase letters, digits and hyphens. A number in front (`05-dry-wit.yaml`) only sorts the shipped ones. A file is at most 8 KB, a link is not followed, and Cardea reads at most 60 files. `cardea assistants starters` lists what is offered and says why a file was left out.

## Writing a good one

- Write `bio` as things it does, not adjectives. "Asks where the water is coming from before anything else" works; "very professional" does not.
- Say when the manner stops. A joke has no place in a call about an accident.
- Read `line` out loud. If nobody would say it on the phone, change it.
- Use no real person's or company's name.

## Sharing one with everybody

Add the file to [`apps/receptionist/src/assistants/starters/`](../apps/receptionist/src/assistants/starters/) with the next number, in a pull request. `apps/receptionist/test/assistants/customize.test.ts` holds the list of the shipped ones.
