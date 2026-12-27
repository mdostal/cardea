# Structured outline
Interfaces that more than one story relies on. The stories hold the detail.

- **Line state** (`s29-line-stays-up`): per number, `bound`, `problem` (plain words), `checked_at`. `s29-missed-calls` and the page read it; nobody else writes it.
- **Dial result** (`s29-put-through`): `accepted` is true only after the carrier reported the key. `reached` needs it on every carrier. `s29-missed-calls` relies on `reached: 'no'`.
- **Manner** (`s29-full-personality`): `traits`, `humor`, `treats_people`, `catchphrases`, `examples`, all optional. `s29-greetings` drafts from it when it is there.
- **Greeting pick** (`s29-greetings`): `pickGreeting(contact)` is called by the answering desk only; `openGreeting(contact)` is called by everything else and never writes.
- **Action row** (`s29-meeting-notes`): `id`, `call_id`, `text`, `owner`, `due`, `done_at`. `s29-meetings-page` ticks it.
- **Home name** (`s29-more-homes`): a short name derived from the home, empty for the first install, so nothing changes for people with one.

Requirement check: greetings list, switches and suggestions: greetings. Whole personality: full-personality. Refused link: PR #672. Meeting minutes and actions: meeting-notes, meetings-page, just-take-notes. Organisation menu: more-homes, org-menu. Cal.com: connected on 27 December through the page. Google by sign-in: google-one-sign-in. Screening calls and bringing the operator in: live-screeners, line-stays-up, put-through, missed-calls. No gaps.
