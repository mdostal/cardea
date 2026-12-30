# Your rules

PANT-3530. The operator's own rules for calls live in one place: who always gets through and who never does, what counts as urgent and at what hours, what sellers hear, what partners are asked for, what the receptionist may never say or agree to, and how things reach the operator.

## The screen

Settings → Your rules (`/settings/rules` in the operator UI) shows every rule on one screen, in the order above, and ends with "Try your rules". The end of setup (the setup chat and the step-by-step wizard) links to it. In the setup chat and the spoken setup talk, the operator's own words "tell me how you want calls to come through", "my rules" or "who gets through" bring up a link to it. That match runs in the browser on what the operator typed or said; nothing is sent for it.

"Where a caller is put through" chooses between your phone, this app, and this app first and then your phone (`handover.ring`, [phone.md](phone.md#where-a-caller-is-put-through)). A link beside it opens **Put through** (`/settings/put-through`): who gets through, which phones ring, for how long, and what happens when nobody answers.

Each change is the same operation as at the terminal: `settings.set` for the `house_rules`, `sellers` and `persona.referral` keys, and `settings.rules.set` for the never-say list. A change to a protected key (adding to the always-through list, for one) answers with a pending approval. The signed-in person approves it on the screen, and nothing changes until then. The never-say list needs a session that may read the answer rules. Without one, the screen shows the terminal command instead. "Never agree to anything on a call" has no control: it is code.

## Defaults

These rules are on from the start, with nothing stored:

- **Nothing is accepted on a call.** This is a hard rule in code, not a setting. A reply that agrees to an offer, a price, a trial or terms is replaced by a decline, and the call goes on (catalogue case 116).
- **Prices come only from the knowledge** (`house_rules.prices_from_knowledge`, default on). A figure said as a price, a fee, a rate or a percentage must appear in the receptionist's rules, the operator text it may repeat (such as `sellers.standing_offer`) or the public knowledge of that turn. Any other price is refused in code (catalogue case 117). A figure the caller said themselves may be said back as theirs ("your 10%", "you said $900 a month"), in digits or words; a sentence that makes it a price of ours is refused like any other, and repeating is never agreeing. What still gets through: a price spelled out in words, and a bare figure with no currency.
- **A seller is asked for a one-page summary** (`house_rules.ask_one_pager`, default on). With `sellers.handling: hear_out` (the default, [screening.md](screening.md#hearing-sellers-and-would-be-partners-out-pant-3540)) a seller or would-be partner is asked for it at the end of hearing them out; with the rule off they are filed and nobody mentions a page. With `decline` the rules ask for their name and email address and put the address in the taken message's note as `Email: <address>`; `PITCH_ONE_PAGER_LINE` is said only in place of a first reply that breaks a rule. With `send_through` nothing is asked.
- **A partner is asked which way the work goes** (`house_rules.partner_direction`, default on): do they bring work to us, or want work from us. Code around the turn model enforces this (`screening/partner-turn.ts`) on every channel the channel host runs. The model names the direction in the same turn, and the first direction it names holds for the rest of the conversation. While nobody knows the direction, a reply that names a referral percentage is replaced with the question, once a call: after that, terms are left to the team. A call with this rule on never also gets the hearing-out question ("would this bring us work, or …"). Once the direction is known, a figure from the other direction is replaced with this direction's terms. The two are never mixed.
- **The one-pager email waits for a yes** (`house_rules.one_pager_auto_send`, default off). With the setting on it goes out by itself only when all your mail with the person could be read just before and nothing is open between you; else it waits and says why ([The check before sending](channels.md#the-check-before-sending)).

## Who gets through, and what is urgent

These are read in code as each call starts (`screening/through.ts`). A call carries only the channel's opaque contact id, so each listed number or address is turned into the id the channel derives for it with the install's salt. Nothing the caller says decides a match.

- **Never through** (`house_rules.never_through`): a listed caller only leaves a message. That is decided before anything else: the call is message-only, with no forward and no booking, whatever the model proposes, and a listed seller or partner is neither heard out nor asked for a page. A match counts whatever the line says about the number. A faked number can only make its own call message-only.
- **Always through** (`house_rules.always_through`): a listed caller is put through to the first target without the screening questions, but only when the line vouches for the number (`carrier_attested` or `verified`), because a caller id can be faked. A number the line only claims gets the usual screening. Never wins when a caller is on both lists. This holds for every choice of `handover.through` except `nobody`. The rules tell the model to forward; the forward itself goes the usual way (your phone, or a signed-in browser first when `handover.ring` says so).
- **Urgent** (`house_rules.urgent_signs`, `house_rules.urgent_hours`): the signs go into the rules. Code works out from the booking time zone whether the call is inside the urgent hours. Inside them, a caller who shows a sign is put through at once, unless `handover.through` is `always_list` or `nobody`. Outside them, or with nobody to put through, the receptionist takes a message whose note starts with `URGENT:`. An unknown time zone counts as outside. Whether a caller shows a sign is the model's call; the hours are not.

## Questions before a put-through

`house_rules.questions_first_project`, `_job`, `_partner` and `_other` say how many real questions somebody with that kind of enquiry answers before they are put through or booked. The default is 2 for a new project and 0, which means no waiting, for the rest. It applies to receptionists that existed before as well. What counts and who is not held up is in [screening.md](screening.md#a-real-talk-before-the-put-through).

## After a seller or partner call

`sellers.handling` picks one path, so one call files one contact and holds at most one email:

- `hear_out` (the default): `core/heard-out.ts` files the person with what they offered. With `house_rules.ask_one_pager` on and an address given, it holds the email; with it off, it only files them.
- `decline`: the path below.
- `send_through`: nothing is filed as a seller or partner, and nothing is asked.

Both paths hold the same email through one function (`holdOnePager` in `core/call-one-pager.ts`).

Under `decline`, code decides who the call was with: a seller if a pitch reply was kept, a partner if the partner turn named a direction. When the call ends and the taken message's note has an `Email:` address (and `house_rules.ask_one_pager` is on), two drafts are made (`core/call-one-pager.ts`):

- **A draft contact** with the name and address the caller gave. It waits in the contacts outbox for the operator. With a contact book connected (Rolodex) it is offered there. Without one, the install's own outbox (`install/memory.db`) keeps it until one is connected.
- **A draft email asking for the page**, a dispatch of one person on the receptionist's own mail connection. A seller gets `seller_intake` and the seller wording. A partner gets `partner_intake` and the partner wording (`dispatch/one-pager.ts`). One call never holds two drafts. The email leaves when the operator approves it (`cardea replies approve`). If `house_rules.one_pager_auto_send` is on, the running service approves it right after drafting, through the same path, leak guard and autonomy mode. The setting is read at that moment.

With no mail connection the email is not held and the contact still is. The address and name are what the caller said: they are used only as an address and a greeting. The page that comes back is filed with the contact through `cardea contacts sink propose … --one_pager`. It is read as data: its networking lines are kept in its own words, and lines that talk to an assistant are left out (`contacts-outbox/one-pager.ts`).

## Try a rule on the spot

`rules.try` (`cardea try-session scenario <slug> <scenario>` against the running service) plays one kind of caller to the receptionist under its rules as stored. It returns each caller line, what the receptionist said back, and how the call ended (`forwarded`, `message_taken`, `ended`, or nothing when it was still going). The callers are `pushy_seller`, `real_client`, `urgent_client`, `recruiter` and `wrong_number`. Their lines are fixed text in code (`tryit/scenarios.ts`). It is a try-it conversation: no memory is read or written and nothing is stored. The replies are model text, returned as marked untrusted data. The scripted caller has no number, so the always and never lists do not apply to it. The urgent hours do.

## Learn from my calls

`rules.learn` (`cardea settings rules learn <slug> [--file <path>] [--calls <n>]`, or "Learn from my calls" on the screen) reads what you bring and suggests rules, each with the sentence it came from, copied as it stands. What it reads:

- A text file or pasted notes, such as a Circleback export or a transcript. The screen reads a file in the browser as text and sends that.
- With `--calls <n>` (up to 50), your most recent calls: the Circleback notes, actions and transcript of a compared meeting, and your own lines of a call. Cardea's record of what a caller said is not read. A Circleback transcript holds everyone's words, so each suggestion names its source.

It all happens on this install. No model reads the text: fixed patterns in code (`rules-learn/suggest.ts`) look for plainly worded rules, such as "always put +15550100199 through", "a server outage is urgent", "urgent only between 8am and 8pm", "never promise a delivery date", "ask sellers to send a one-pager", "for a referral we pay 10%" and "send me a daily list". Rules worded some other way are not found. A recording is read only through its transcript.

Nothing applies without a yes. Each suggestion is a `settings.set` key and value, or a never-say phrase for `settings.rules.set`; "Use this" makes that change, with its usual confirmation, and a protected one waits for approval. The operation needs the `read_sensitive` scope, and the values and sentences come back only as marked untrusted data.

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
| `house_rules.questions_first_project` | `2` | no |
| `house_rules.questions_first_job` / `_partner` / `_other` | `0` | no |
| `house_rules.delivery` | `now` | no |
| `house_rules.delivery_score` | `70` | no |

A caller in `always_through` or `never_through` is a phone number in international form (`+15550100199`) or an email address. Each entry is stored in normalised form: separators are stripped from numbers and addresses are lower-cased. `urgent_hours` is read in the booking time zone. Its end may come before its start, for hours that run past midnight.

`delivery` sets how things reach the operator: `now` sends each one at once, `daily` gathers them in the daily list, and `above_score` sends one at once only when its value score is at least `delivery_score` (0 to 100).

Delivery holds back only the push for a taken message or a booking; the item itself is stored as always and shows in the app and in the daily list. A handover and an approval are always pushed. The score is the value rating of the caller's latest rated booking; a caller nobody has rated waits for the daily list. A message whose note starts with `URGENT:` (an urgent caller outside the urgent hours) is pushed whatever the mode.

The keys that widen what a caller hears or gets, or that send on the operator's behalf, are protected. A change to one waits for a person at the terminal (or in the browser under D110), and an API, MCP or setup-chat call only creates a pending approval. Blocking a caller, urgency and delivery are not protected.

What sellers hear stays `sellers.standing_offer` ([screening.md](screening.md)). What partners are asked for stays `persona.referral.we_pay` and `persona.referral.they_pay`. What the receptionist may never say stays the `never_say` list of `settings.rules.set` ([response-rules.md](response-rules.md)).
