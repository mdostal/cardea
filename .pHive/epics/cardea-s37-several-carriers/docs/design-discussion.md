# Several phone companies side by side

Plan for the operator, 29 December 2026, revised after the grill (`grill-record.md`; the answers are at the end). Nothing
is built before it is read. Until then no account at a second phone company is needed.

## Goal

One receptionist can answer numbers at more than one phone company. Each number shows where it lives and what it can do
there. The same short test runs on each, so that companies can be compared by result and cost over time. A receptionist can
change to a number at another company step by step.

## What the adapters already have

From reading the code. "Not tried" means no recorded run against the real company (`docs/live-checks.yaml`).

| | Rent and connect numbers | Take calls | Live voice | Listed name | Network check | Recording | Rings phones itself | Missed-call list, spare address |
|---|---|---|---|---|---|---|---|---|
| Plivo | yes | yes, real calls taken | yes | yes, with switch | yes | yes, real calls | yes, not tried; not with a live voice | yes |
| Twilio | yes | not tried | no | yes, with switch | yes | yes, not tried | no | no |
| SignalWire, Telnyx, Bandwidth, Sinch | yes | not tried | no | no | no | no | no | no |
| Own SIP trunk | no, the number is typed in | not tried | no | no | no | no | no | no |

- **Each number already has its own row**: company, channel, the receptionist whose keys hold it, who answers it, its own
  route. A call already finds its way by that row.
- **Keys are kept per receptionist and per company**, so one receptionist can hold Plivo and Twilio keys at once.
- **What stands in the way:** renting and connecting always use the *one* company chosen in the receptionist's settings. A
  line at another company cannot be connected again at start and is shown with a problem.
- Prices with a date for Plivo, Twilio and SignalWire. Usage per call and adapter.

## 1. Each number uses its own company (first cut)

Renting, connecting, checking and the switches take the company **from the number's row**, not from the receptionist's
choice. That choice becomes "the company for new numbers" and can be changed without touching the numbers there are.

- **No keys move and no data is rewritten.** The first draft had "accounts" as things of their own. That would have moved
  the keys of running lines and broken lines handed to another receptionist, for one gain: two accounts at the *same*
  company under one receptionist. That stays as it is today: two receptionists.
- Connecting a second company is the same Connect step as for the first, with the same approval.
- A receptionist's way of speaking is chosen once, but live voices work on Plivo lines only. On a line of another company
  the standard way of speaking is used, and the number's page says so: "On this number she speaks with a different voice."
  Today such a line is refused.

## 2. What each number can do, before you pay

A list per company, each entry `yes`, `no`, `costs extra` or `needs a bigger plan`, with its source and the day it was read,
and whether a real call has shown it. Shown when choosing a company and on each number. One file is the source of truth. For
the entries that are a method of the adapter a test compares the two; for the others it checks that the named code or test
exists. Prices and plans are read by a person, with a date, like the present ones.

## 3. The same test on each

Started by a person, for one number, with its cost shown first. It takes about 40 seconds.

| Fails when | Only measured |
|---|---|
| Not answered | Time until the first word |
| The scripted question gets no answer | Time until the answer |
| The call is still up after the goodbye | What the network says of our number |
| The recording is on, but no file arrives | Whether a listed name came |
| Put-through asked for, but the two do not hear each other | Cost, from the company's own record |

- **Who calls:** one of the install's own numbers at a company whose adapter can place a call. Today that is Plivo only.
  Without such a number there is no test, and the page says so. The calling company is part of every result.
- **Only our own numbers.** Both are looked up in the list of numbers at the moment of the call; anything else is refused
  in code. This is a fourth kind of call Cardea may place, so it needs a decision (**D163, proposed**), an approval for each
  run, at most 20 a day, and its place in the test that guards who may dial.
- **Put-through** needs a third own number to ring, which D152 forbids for real callers. It is allowed inside a test only, as
  its own story, later.
- **Never a real caller in the figures.** The run is written down before the phone rings, with both numbers and a time of one
  minute. A call that matches it is a test from its first moment: not in the list, the figures, people, memory, scores or
  missed calls.
- **A real caller during a test:** the line may be full then. The test refuses to start while a call is up, and says how many
  calls at once the company allows. Best for a number nobody knows yet; the page says so.
- Each run is kept: day, company, version, result, times, cost. One page puts the companies beside each other.

## 4. Changing to a number at another company

A guided list, not an automatic move: rent the new number, test it, let **both** answer, change the places where the old one
is written, let the old one go when the operator says so. Memory, conversations and history do not hang on the number.

Taking the *same* number to another company is not in this epic. The number is the key of its row, so today it would have to
be let go first and would ring into nothing in between. It gets its own plan when somebody needs it.

## Not in it

Choosing the cheapest company by itself, switching over when one fails, contract plans, texts (they follow the plan for
outgoing calls), two accounts at one company under one receptionist.

## Risks

- Only Plivo has taken real calls. The first Twilio call will find things; it comes before anything is promised.
- Twilio's own voice sounds different and costs more per minute (USD 0.0785 against 0.0055 plus speech).
- Test calls cost a few cents and hold the line.

## Open questions, with the default taken

1. Which second company? Default: Twilio, as asked.
2. Ring phones ourselves on Twilio too? Default: after the first real Twilio call.
3. Put-through in the test? Default: later, as its own story.

## Answers to the grill

| Finding | Answer |
|---|---|
| H1 | The way of speaking follows the line; the loss is said on the number |
| H2, H3, U1, U2 | Accounts as things of their own are dropped; no keys or rights move |
| H4 | One adapter can place calls; without it no test, said plainly |
| H5 | Table corrected; one file, with source, day and "tried" |
| H6 | Bringing the same number over is out, and said so |
| U3 | Failures and measurements are apart; a test refuses to start during a call |
| C1 | D163, approval for each run, own numbers only, checked in code |
| C2 | The run is written down first; a matching call is a test from its first moment |
| C3 | `numbers.search`, `numbers.buy` and `numbers.bind` take the company; new `numbers.abilities` (read), `numbers.test` (approval), `numbers.tests` (read); each on CLI, API and MCP |

## Stories

1. `s37-line-company` (high): each number uses the company of its row.
2. `s37-line-voice` (medium): the way of speaking follows the line. Depends on 1.
3. `s37-abilities` (medium): the list, before renting and on the number.
4. `s37-test-call` (high): the test between own numbers, never counted. Depends on 1.
5. `s37-compare` (medium): companies beside each other. Depends on 4.
6. `s37-change-company` (low): the guided list. Depends on 1 and 3.
7. `s37-first-twilio` (medium): the first real Twilio calls. Needs an account, so it waits for the operator. Depends on 1.
