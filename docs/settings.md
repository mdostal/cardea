# Settings

Each receptionist has its own settings, read with `cardea settings show <slug>` and changed with `cardea settings set <slug> <key> <value>`, or `settings.show` and `settings.set` over the operator API and MCP (see [control-surfaces.md](control-surfaces.md)). Every key has a default, so nothing has to be set by hand.

A **protected** change widens what the receptionist does on its own, so only a person answering the prompt in a terminal makes it (D41). `--yes` does not apply, and over the API or MCP `settings.set` only creates a pending approval; the setting keeps its value until `cardea approve <id>` at a terminal. Some keys are protected whatever the value; others only for the value that widens (turning `replies.hold` off, or `meetings.cover.mode` to `cover`).

Most keys are described with the feature they belong to: the meeting keys in [meetings.md](meetings.md#settings), booking in [booking.md](booking.md), recording in [recording.md](recording.md). This page lists the keys of newer features as they land.

## Daily brief

Install-wide, not per receptionist: set with `cardea brief daily set` ([daily-brief.md](daily-brief.md)). Choosing the destination and `include_text` are protected; time, zone, `missed` and `empty` are not.

## Cover for me

What a meeting does when you are late to it: take notes until you come, or cover for you (s19, [meetings.md](meetings.md#cover-for-me)). One meeting can follow these, take notes only, or set its own N with `meetings.cover`; it can never ask for cover its role does not allow.

| Key | Default | What it may be | Protected | What it does |
|---|---|---|---|---|
| `meetings.cover.mode` | `notes` | `notes`, `cover` | turning it to `cover`; back to `notes` is not | Whether the receptionist only takes notes when you are late, or covers for you. |
| `meetings.cover.after_minutes` | 5 | a whole number from 1 to 30 | no | How many minutes after the start you count as late. |
| `meetings.cover.operator_names` | none | up to 5 names separated by commas, each 1 to 60 characters on one line, or `none` | no | The names you go by, so it knows when someone means you. |
| `meetings.cover.operator_spoken_name` | the first operator name | 1 to 40 characters on one line, or `default` | no | The name it says aloud for you. |

```bash
cardea settings set studio meetings.cover.mode cover        # a person confirms at the prompt
cardea settings set studio meetings.cover.after_minutes 3
cardea settings set studio meetings.cover.operator_names "Ada Example, Ada"
cardea settings set studio meetings.cover.operator_spoken_name Ada
```

The audit records each change with its value before and after.
