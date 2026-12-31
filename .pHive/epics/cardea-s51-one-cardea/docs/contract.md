# What the page, the door and an install say to each other

So that the stories can be built side by side. `<tag>`: 12 characters a-z and 0-9, random.

## Page

- Base of a company: `/ui/c/<tag>`. Its calls: `/ui/c/<tag>/api/v1/...`, its health: `/ui/c/<tag>/health`. The door takes the base off.
- The door writes `<meta name="cardea-door" content="1">` into the page it serves. Without it the page behaves as at an install.
- Sign-in at the door is kept as `cardea.door.session`, in the same form as `cardea.ui.session`. It is one for all companies.
- Choices of a company are stored as `<name of today>@<tag>`. The lock and the window name get the same ending.
- The company used last: `cardea.door.last`.

## Door (own routes, JSON, bearer token of the door except the first)

| Call | In | Out |
|---|---|---|
| `POST /door/v1/session` | `code`, `device?`, `remember`, `installed?` | `token`, `id`, `expires_at` |
| `GET /door/v1/companies` | | `companies: [{tag, name, state: up, starting or down}]` |
| `GET /door/v1/devices` | | `devices: [{id, label, created_at, last_used_at, this_one, owed: [names]}]` |
| `POST /door/v1/devices/rename` | `id`, `label` | `ok` |
| `POST /door/v1/devices/remove` | `id` | `ok`, `owed: [names]` |

Errors have the form of an install: `{error: {code, message}}`. Codes of the door: `door_signed_out` (401), `company_down` (503), `company_unknown` (404), `company_removed_device` (403), `not_through_door` (403), `too_large` (413: the company hung up in the middle of a long body).

## Install (only when joined, else 404)

`Authorization: Door <key>`; the key is 32 random bytes in base64url. The digest is in a private file of the home.

| Call | In | Out |
|---|---|---|
| `POST /api/v1/door/session` | `device` (`dev_` and 16 characters), `label` | `token`, `id`, `expires_at` (30 days) |
| `POST /api/v1/door/session/end` | `device` | `ok`, also when there is none |
| `GET /api/v1/door/hello` | | `name` of the company, `version` |

- The session's `id` stays the same for a device; each opening replaces the token. The record has `via: door` and the device.
- A device is `dev_` and 16 digits 0-9a-f; its session has the same digits: `ui_...`. `ui.sessions.list` says `via: door` for it, else `page`.
- What cannot be done through the door answers `not_through_door` (403) with a sentence. A change that needs Google's consent says it before: `google_consent` then has `not_here: true` and the sentence in `register`; the page shows no Approve for it.
- `device_removed` (403) when a person removed it on the company's own page.
- The door sends `x-forwarded-for`, `x-forwarded-proto` and `x-forwarded-host` with every call, Host and Origin as the install's own loopback address.
- Sockets: the page's first message holds the door's token where an install's page holds its own. The door puts the company's token there.
