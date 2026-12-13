# Meetings

The receptionist can be invited to a meeting, screen whoever is there, and then bring you in or take a message. This is being built story by story (`.pHive/epics/cardea-s2-meetings/`). Today the settings exist and nothing reads them yet: the last column below says which story makes each one act.

## Settings

Each receptionist has its own meeting settings. Every one has a default, so nothing has to be set by hand, and the defaults are the careful choice: an invitation from somebody you have not listed is held for you, no audio is recorded, and a dial-in number is only called in the country of the receptionist's own number.

```bash
cardea settings show studio                                             # every key, with its value
cardea settings set studio meetings.trusted_organisers.add host@example.com   # a person confirms at the prompt
cardea settings set studio meetings.sync_minutes 10
```

A **protected** key widens what an invitation can do, what it can cost, or who hears the meeting. Only a person answering the prompt in a terminal changes one, in either direction. `--yes` does not apply, and over the operator API or MCP `settings.set` only creates a pending approval (see [control-surfaces.md](control-surfaces.md)).

| Key | Default | What it may be | Protected | What it does | Acts from story |
|---|---|---|---|---|---|
| `meetings.auto_join` | `trusted_organisers` | `trusted_organisers`, `anyone`, `off` | yes | Which invitations are joined with no person involved. The others are held for you. | `j3-meetings-store-policy-ops` |
| `meetings.trusted_organisers` | none | up to 100 email addresses, changed with `meetings.trusted_organisers.add` and `.remove` | yes | The organisers whose invitations are joined by themselves. | `j3-meetings-store-policy-ops` |
| `meetings.select` | `attendee` | `attendee`, `every_event` | yes | Which calendar events are invitations: those that list `meetings.invite_address`, or every event (for a calendar that is the receptionist's own). Other events are never stored. | `j3-calendar-contract-ics` |
| `meetings.invite_address` | none | an email address, or `none` | yes | The address people invite. The calendar's setup step asks for it. | `j3-calendar-contract-ics` |
| `meetings.joiners` | none | not typed: added with its own questions and secrets by `meetings.joiners.add` | – | The ways to join a meeting by its link. | `j3-meetings-store-policy-ops` |
| `meetings.order` | `dial_in,browser,hosted` | one or more of the three, separated by commas | yes | The ways in, in the order they are tried. One that is left out is not used. | `j3-meeting-join-contract` |
| `meetings.record_audio` | `false` | `true`, `false` | yes | Whether meeting audio is recorded. It does not follow the setting for calls. | `j3-meeting-screening` |
| `meetings.listen` | `conversation` | `conversation`, `addressed` | no | Whether everything said is answered, or only what is said to the receptionist. | `j3-meeting-screening` |
| `meetings.dial_in.allowed_countries` | `own` | `own` (the country of the receptionist's own number), or up to 20 two-letter country codes separated by commas | yes | The countries a dial-in number may be in. | `j3-dial-in-join` |
| `meetings.dial_in.settle_seconds` | 8 | 1 to 60 | no | How long after the last digit the conference's own prompts are ignored. | `j3-dial-in-join` |
| `meetings.sync_minutes` | 5 | 1 to 60 | no | How often the calendar is read. | `j3-invite-auto-join` |
| `meetings.join_before_seconds` | 30 | 0 to 600 | no | How long before the start the receptionist joins. | `j3-invite-auto-join` |
| `meetings.late_join_minutes` | 10 | 0 to 60 | no | How long after the start it still joins; after that the meeting is missed. | `j3-invite-auto-join` |
| `meetings.admit_wait_seconds` | 300 | 30 to 900 | no | How long it waits to be let in. | `j3-meeting-join-contract` |
| `meetings.operator_wait_seconds` | 120 | 30 to 600 | no | How long it waits for you after asking you to join. | `j3-meeting-screening` |
| `meetings.max_minutes` | 60 | 1 to 240 | yes | The longest it stays in one meeting. | `j3-meeting-screening` |
| `meetings.max_joins_per_day` | 8 | 1 to 50 | yes | The most meetings it joins in a day. | `j3-meetings-store-policy-ops` |
| `meetings.keep_days` | 30 | 1 to 3650 | no, but a shorter period deletes sooner and needs a confirmation | How long a past meeting is kept. | `j3-meetings-store-policy-ops` |

The audit records a change of a setting with its value before and after. For `meetings.invite_address` and `meetings.trusted_organisers` it records only that the key changed, never an address. Addresses are kept in lower case and must be plain ASCII, so an address that only looks like a trusted one is never taken for it.
