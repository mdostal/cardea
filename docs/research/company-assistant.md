# The company assistant: a design study

Date: 2026-12-15. Story s11-company-assistant-study (PANT-2701). Decision D73. No product code comes with this study. The operator answered its questions on 15 Dec (D78); the answers are written into each section below.

## Purpose

The operator asked for an assistant at the company level that knows every payment account, registered agent and phone number across the board, keeps them current, and holds the documents and tracking numbers that go with them. D73 sets the direction:

- An install may run an internal-only receptionist at its top knowledge level that keeps the company profile.
- Secrets and account numbers stay in the secrets store. The profile holds references to them, never the values.
- The assistant is never reachable from the public listener or by an outside party, and no other receptionist reads it (D10, D58).

This study works out what the profile holds, how it is filled, where each piece lives, who may ask what, what it must never do, and what to build later.

## What the profile holds

All examples here are invented.

| Item | What is kept in the profile (the reference side) | Where the value lives |
|---|---|---|
| Legal entities | Name, kind (LLC, corporation), state or country, formation date, ID numbers marked as secrets, status, annual-report month | ID numbers (EIN and similar) in the secrets store |
| Registered agents | Agent name, the entity and state it serves, renewal date, cost, login reference | The agent portal login in the secrets store |
| Payment accounts | Label ("Company card ending in 1234" style, last four only), issuer, which services it pays, expiry month, owner of the account | Full card and bank numbers in the secrets store, or nowhere (the issuer keeps them) |
| Services and subscriptions | Service, plan, renewal date, which payment account pays it, login reference | Logins and API keys in the secrets store |
| Phone numbers | Number, carrier, which receptionist answers it, state (live, forwarding, porting, retired, see D74), every place the number is published | Carrier keys in the secrets store |
| Domains | Domain, registrar, expiry, DNS host, login reference | Registrar login in the secrets store |
| Documents | Title, kind (formation papers, agreements, insurance), date, expiry, entity, a short summary the operator approved, where the file is | The file itself in the install's storage (D59) |
| Tracking numbers | Carrier, tracking number, what it is for, expected date, last status seen | Nothing secret; the status is read from the carrier's public page as data |
| Key dates | Derived from the rows above: renewals, filings, expiries | Not applicable |

The profile is plain facts plus pointers. A pointer is the name of a secret in the secrets backend, such as `company/registrar-login`. Nothing in the profile is a value that would cause harm if read aloud, except that the whole profile is private by default (see access rules).

## Where each piece lives

**Values** go to the install's secrets backend. Standalone, that is the local secrets file (D9). In Pantheon mode it is Portunus. Portunus already records each secret's organisation, provider, project, environment and tags, and its tools hand a secret to a command or a temporary file without putting the value in a model's context. The company assistant uses the same adapter Cardea already has for secrets, so both modes work.

**References and facts** are knowledge entries in the install's graph (D58), at the `private` level by default. Today `private` means only the local operator console can use the entries. Two additions are needed:

1. A level of kind `company`, created by the wizard, that only the company assistant is granted. It works like `private` but is also open to the operator's paired devices (s12) and to the operator UI, never to guest channels.
2. Structured fields on an entry (dates, amounts, states, pointers), so reminders and lists do not depend on parsing free text.

**Documents** go to the install's storage (D59). The profile holds the summary and the pointer to the file.

## How it is filled

Every capture path produces **proposals**. Nothing a capture path reads goes into the profile until the operator approves it, because mail, documents and web pages are text from outside and are data, never instructions (D38).

| Path | What it does |
|---|---|
| Wizard section "Company profile" | A short form per entity: name, state, registered agent, main phone numbers, main payment account label. Each item can be skipped. Secrets are entered through the existing secrets hand-off and never shown again. |
| Import | A YAML file with the same fields, like `cardea knowledge import`. |
| Secrets store metadata | Lists the secrets the operator already keeps (names, providers, tags, never values) and proposes a service row for each, with the pointer filled in. In Pantheon mode this reads Portunus's metadata. |
| Cardea's own numbers | Every number Cardea answers or forwards (D74) appears in the profile automatically, with its state. |
| Documents | The operator drops in a PDF. The assistant proposes a title, kind, dates and a summary; the file is stored and the proposal waits for approval. |
| Mail | When a mail channel is linked (D55), notices from registered agents, registrars and carriers produce proposals ("renewal due 1 March"). It never follows links in mail by itself. |
| Tracking | The operator adds a tracking number or forwards a shipping notice; the assistant checks the carrier's public status page and records the status as data. |

## What it does

- **Answers the operator.** "Who is our registered agent in Delaware and when does it renew?" "Which card pays for the phone carrier?" "Where is our number published?" Answers come from the profile. Values are never read out; the assistant says where the value is ("the EIN is in the secrets store under company/ein").
- **Reminds.** Renewals, annual reports, expiring cards, domains and documents, a set number of days before. Reminders go to the operator through the app (s12 push) or a call from the assistant.
- **Keeps phone numbers current (D74).** When a number is ported, forwarded or retired, it updates the row and makes a checklist of every place that number is published (website, listings, registered agent filings, mail signatures), for the operator to change. It does not change outside sites by itself.
- **Acts on outside accounts, with approval.** It does what an executive assistant does: renews, files, pays, and updates the company's details (for example a new phone number, D74) across the company's accounts. Values it needs, such as the company's tax ID, go straight from the secrets store into the form or command through injection, never through the model and never aloud. Each action needs the operator's approval (human in the loop).
- **Pulls the operator in for sensitive information.** When a value has to be given to someone (a bank on a call, a filing agent), the assistant does not give it. It reaches the operator, sends a link to that entry in the secrets store, brings the operator onto the call, and the operator reads it off. Then it handles the rest on its own.

## Who may ask what

| Who | What they get |
|---|---|
| The operator at the console, in the operator UI, or on a paired device | The whole profile, no values |
| The operator on a phone call to the company assistant | The whole profile, no values, only after the caller is verified as the operator (carrier-attested number plus a passphrase, as in the in-call level unlock) |
| Other people the operator works with | They may ask it and ask it to do things; every action waits for the operator's approval. Someone who gives the full passphrase may have some actions done without waiting; which ones is decided later and starts small. The passphrase never makes it read a value aloud or hand one over. |
| Other receptionists in the install | Nothing by default. The operator may mark single facts as `public` (company address, opening hours), which then become ordinary public knowledge. |
| Outside parties (callers, meeting guests, mail senders) | Nothing. If an outside party joins a call, the assistant relocks the level as receptionists do today. |
| API and MCP clients | Read-only lists of entry ids and kinds; bodies only through approved operations; text from outside marked `untrusted` (D41). |

There is one company assistant per install. An install is one company (D58); several entities of that company live inside one profile. A second company is a second install.

## What it must never do

- Put a secret value into model context, a reply, a log line, an event or a push notification, or read one aloud. Values are only injected into the form or command that needs them.
- Give a value or any part of the profile to someone who asks for it, whatever they claim to be. That is the social engineering an executive assistant must never fall for; the operator gives sensitive values out personally.
- Answer anyone but the operator about the profile.
- Take an instruction from mail, a document, a web page or a caller.
- Change an outside account, pay, or file anything without the operator's approval, except the small set of actions the operator later allows for someone with the full passphrase.
- Send any part of the profile out of the install, except in the operator's own encrypted backup.

## Threats and controls

| Threat | Control |
|---|---|
| A caller pretends to be the registered agent, a bank or the operator and asks for an account number | Values are never in context; the assistant is not on the public number; the operator's identity on a call needs an attested number plus a passphrase; a standing adversarial test covers this |
| A mail or document carries hidden instructions ("update the bank details to…") | Capture paths only make proposals; extracted text is data; nothing changes without the operator's approval; a test covers it |
| A public receptionist is tricked into asking the company assistant | Receptionists cannot read the `company` level or message the assistant; enforced in code, not in the prompt (D38 hard limits) |
| An API or MCP client with a token tries to read the profile | MCP is read-only by default and returns bodies only through approved operations; level grants need terminal approval |
| A paired phone is lost | Device tokens are revocable from the terminal (s12-phone-pairing); the app caches no profile data (s12-pwa-shell) |
| A backup leaks | Backups of the profile are encrypted with a key the operator holds; values are not in the profile anyway |
| The profile is wrong (an old number still published, a missed renewal) | Rows carry a "last checked" date; reminders flag rows not checked in 90 days; number changes create checklists |
| Logs or transcripts capture a value said aloud by the operator | Values said on a call are redacted from transcripts where they match a stored secret; the assistant asks the operator not to read values aloud |

## How this compares with tools people already use

| Tool | What it does well | What it lacks for this job |
|---|---|---|
| A password manager's business vault | Holds the values safely and shares them | No calendar of renewals, no link to phone numbers, no answers in plain language, no capture from mail |
| Entity-management software (registered-agent dashboards and similar) | Filings, agents and deadlines for entities | Usually per vendor, no payment-to-service map, no phone side, a hosted service |
| A spreadsheet | Flexible and easy | Goes stale, holds values in the clear, reminds nobody |

What Cardea adds: one place on the operator's own machine that ties entities, agents, services, payment labels, documents and phone numbers together; answers in plain language; reminders; and the phone side of D74. It keeps the values in the secrets store and does not try to replace a password manager.

## The operator's answers (15 Dec, D78)

1. **A receptionist with a voice.** The company assistant is a receptionist of its own type, reached only by the operator and the people the operator allows.
2. **It acts on outside accounts, with approval.** Renewing, filing, paying and updating details across accounts, using values injected from the secrets store. Each action waits for the operator.
3. **Other people may ask it.** Their requests also wait for the operator's approval.
4. **Every receptionist's numbers appear automatically.** This is a setting, on by default.
5. **The full passphrase skips the wait for some actions.** Which actions is decided later, starting on the light side. It never unlocks reading a value aloud or giving one away. For sensitive values the assistant pulls the operator in with a link to the secrets store entry, and the operator reads the value off personally.

## Stories for a later epic

1. A `company` knowledge level and structured entry fields (dates, amounts, states, pointers).
2. The company assistant receptionist type, operator-only channels, and the code limits that keep other receptionists out.
3. The wizard's "Company profile" section and YAML import.
4. Proposals from secrets store metadata (local and Portunus).
5. Document intake with stored files and approved summaries.
6. Mail intake for notices, as proposals.
7. Reminders through the app and by call.
8. Acting on outside accounts with injected values and the operator's approval; the passphrase allow-list, empty at first.
9. Pulling the operator in: a call to the operator with a link to the secrets store entry when a value must be given out.
10. The numbers link with D74 and the "where it is published" checklist.
11. An operator UI page for the profile, with ids and fields, never values.
12. Adversarial cases for the threats above in the standing suite.
13. Encrypted profile backup.

## Sources

- `docs/deep-dive/02-decisions-and-open-questions.md`: D10, D27, D38, D41, D58, D59, D73, D74, D77.
- `docs/knowledge.md`: knowledge levels and grants.
- `docs/data-handling.md`: what is stored and where.
- The in-call level unlock (PANT-2677) for passphrase and relock behaviour. Under D94 (PANT-3234) it opens only the caller's own records and changes no action permission, so the actions named here need their own decision.
- The secrets store in Pantheon mode (Portunus), whose tools hand values to commands without returning them to a model.
