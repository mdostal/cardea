# Create a meeting receptionist from YAML

Run `cardea setup apply docs/setup-apply.yaml` at a terminal on the install.
The [example](setup-apply.yaml) uses a local model, fictional addresses and no
live calendar. It creates a receptionist and a browser joiner. It does not
sign in to Google or start a call.

Use a new slug. Repeating setup for an existing slug leaves it untouched,
including its secrets. Use the settings wizard to change an existing receptionist.
Use separate commands for phone provisioning and install-wide storage changes.

## File format

Use one YAML mapping without aliases, tags or duplicate keys.

| Key | Value |
| --- | --- |
| `slug` | Required receptionist short name |
| `answers` | Required mapping of dotted wizard keys to strings or booleans. Include brand, type, the model choice and its fields, screening, forwarding and the recording choice as in the example. Choose adapters with `adapters.llm`, `adapters.calendar`, `adapters.booking` and `adapters.voice_runtime`. Use `character.mode` for the picture (`default`, `none`, or `folder` with `character.folder`). |
| `meetings` | Meeting settings including `select` (attendee or every_event; every_event adds events the calendar's account made or accepted, and those of trusted organisers), `invite_address`, `auto_join` (off, trusted_organisers or anyone), `trusted_organisers` (list), `order` (list), recording and limits. Use `joiner` separately. |
| `joiner` | Set `adapter` to `channel.meet-browser`. Optional `settings` accepts `loopback_url`, `google_meet_chrome` and `meet_camera`. |
| `booking` | Booking settings including `mode` (off, hold or book), `create_mode` (hold or book), `days_ahead`, `daily_limit`, `notice_hours` and `hold_in_meetings`. Event type and time zone belong in wizard answers. |
| `level`, `may_respond` | Optional basic or responding level and a separate boolean permission to respond. |
| `secrets` | List of wizard field names. Each value is typed privately at the terminal. Inline credentials and `_FILE` references are refused. |

For an existing Google calendar, add these entries under `answers`. Use the
same calendar for reading and booking and set `meetings.invite_address` to
the address being invited. Supply credentials for the corresponding grants.

```yaml
  adapters.calendar: calendar.google
  calendar.google.clientId: example.apps.googleusercontent.com
  calendar.google.calendar: desk@example.org
  adapters.booking: booking.google
  booking.google.clientId: example.apps.googleusercontent.com
  booking.google.calendar: desk@example.org
```

Add the names at the top level.

```yaml
secrets:
  - calendar.google.CLIENT_SECRET
  - calendar.google.REFRESH_TOKEN
  - booking.google.CLIENT_SECRET
  - booking.google.REFRESH_TOKEN
```

## Review and approval

The terminal shows each proposed setting, with unset as the starting value
on a new receptionist. Review the full list and confirm once. Answer the
additional prompts for adapters, rules, recording, level, responding and
each protected value. Declining stops the run before creation. There is no
`--yes` shortcut.

Send the same mapping as JSON to `POST /api/v1/operations/setup.apply`
or call `setup.apply` in full MCP with admin access. Each request waits as
one pending approval. Run `cardea approve <id>` to see the summary, confirm
and enter the requested secrets. The file stays on the client.
