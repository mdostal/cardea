# Your rules

PANT-3530. The operator's own rules for calls live in one place: who always gets through and who never does, what counts as urgent and at what hours, what sellers hear, what partners are asked for, what the receptionist may never say or agree to, and how things reach the operator.

## Defaults

These rules are on from the start, with nothing stored:

- **Nothing is accepted on a call.** This is a hard rule in code, not a setting. A reply that agrees to an offer, a price, a trial or terms is replaced by a decline, and the call goes on (catalogue case 116).
- **Prices come only from the knowledge** (`house_rules.prices_from_knowledge`, default on). A figure said as a price, a fee, a rate or a percentage must appear in the receptionist's rules, the operator text it may repeat (such as `sellers.standing_offer`) or the public knowledge of that turn. Any other price is refused in code (catalogue case 117). What still gets through: a price spelled out in words, and a bare figure with no currency.
- **A seller is asked for a one-page summary** (`house_rules.ask_one_pager`, default on). The first decline asks for the seller's name and email address instead of a plain message (`PITCH_ONE_PAGER_LINE`), and the rules tell the model to put the address in the taken message's note as `Email: <address>`.
- **A partner is asked which way the work goes** (`house_rules.partner_direction`, default on): do they bring work to us, or want work from us. Code around the turn model enforces this (`screening/partner-turn.ts`) on every channel the channel host runs. The model names the direction in the same turn, and the first direction it names holds for the rest of the conversation. While nobody knows the direction, a reply that names a referral percentage is replaced with the question. Once the direction is known, a figure from the other direction is replaced with this direction's terms. The two are never mixed.
- **The one-pager email waits for a yes** (`house_rules.one_pager_auto_send`, default off).

## Settings

| Key | Default | Protected (D41) |
|---|---|---|
| `house_rules.prices_from_knowledge` | `true` | yes |
| `house_rules.ask_one_pager` | `true` | yes |
| `house_rules.one_pager_auto_send` | `false` | yes |
| `house_rules.partner_direction` | `true` | yes |
| `house_rules.always_through.add` / `.remove` | empty | `.add` only |
| `house_rules.never_through.add` / `.remove` | empty | no |
| `house_rules.urgent_signs.add` / `.remove` | three general signs | no |
| `house_rules.urgent_hours` | `08:00-20:00` | no |
| `house_rules.delivery` | `now` | no |
| `house_rules.delivery_score` | `70` | no |

A caller in `always_through` or `never_through` is a phone number in international form (`+15550100199`) or an email address. Each entry is stored in normalised form: separators are stripped from numbers and addresses are lower-cased. `urgent_hours` is read in the booking time zone. Its end may come before its start, for hours that run past midnight.

`delivery` sets how things reach the operator: `now` sends each one at once, `daily` gathers them in the daily list, and `above_score` sends one at once only when its value score is at least `delivery_score` (0 to 100).

The keys that widen what a caller hears or gets, or that send on the operator's behalf, are protected. A change to one waits for a person at the terminal (or in the browser under D110), and an API, MCP or setup-chat call only creates a pending approval. Blocking a caller, urgency and delivery are not protected.

What sellers hear stays `sellers.standing_offer` ([screening.md](screening.md)). What partners are asked for stays `persona.referral.we_pay` and `persona.referral.they_pay`. What the receptionist may never say stays the `never_say` list of `settings.rules.set` ([response-rules.md](response-rules.md)).
