# Outgoing sales calls and texts: what exists, the rules, the cost (PANT-4101)

Code read on 29 December 2026 (dev at `5f036b156`); web pages read the same day.

## In the code

| Piece | Where | What it gives |
|---|---|---|
| Outreach lists | `dispatch/` | People handed over by another product, approved, worked one by one; `call` is one of the channels |
| An outgoing call | `dispatch/calls.ts` | Plays an approved text, takes key 1, 2 or 9; **no conversation** |
| Who may dial | `operator-call/dial.ts`, `phone/ring-target.ts`, the dispatch in `core/main.ts`, held by a boundary test | Three callers of the phone company's dial, none takes a number from outside |
| Waits and stops | plan s39 | One store for the whole install, one check before anything that reaches out |
| Message channels | `contracts/channel.ts`, `channels/text/` | A channel adapter of kind `message`; none for texts |
| The first words | D136, D137 | Name and company; never calls itself an assistant or AI unasked; tells the truth when sincerely asked |

## The rules in the USA, from the sources

- An AI voice counts as an **artificial voice**. A call with one needs the prior express consent of the person called (FCC 24-17,
  paragraph 5, in force since 8 February 2024).
- For **advertising or telemarketing** the consent must be **written** (47 CFR 64.1200 (a)(2) and (a)(3)): signed, for this caller, with the
  number, and not a condition of buying. (The definition was read in a summary, not word for word.)
- At the beginning the call must "state clearly the identity of the business" responsible, and give its phone number during or after the message
  ((b)(1), (b)(2)). A telemarketing message must offer an automatic way to opt out within two seconds of that ((b)(3)). FCC 24-17,
  paragraph 9, applies this to AI calls.
- No solicitation before 8 in the morning or after 9 at night where the person is ((c)(1)).
- A no may be given in any reasonable way and must be followed within ten working days ((a)(10), (a)(11)); an own do-not-call list is kept, five years for
  each request ((d)(6)).
- **Saying that the voice is AI is not required by the federal ruling.** The FCC proposed on 7 August 2024 to require it at the beginning of each call
  (FCC 24-84, paragraph 14). No page read says that it was adopted; later orders were not checked.
- California (BPC 17941) and Utah (13-75-103) have laws of their own on bots. **Both pages could not be read**; no claim is made about them here.

This is what the sources say, not legal advice.

## Texts on Plivo

Without registration, texts from a US number "will not be delivered". Steps: profile, brand, campaign, link the number; it takes days. A campaign needs an
answer to STOP and to HELP. Whether a one-person business has a cheaper way is not on the pages read.

## Cost

| What | Price |
|---|---|
| Outgoing call, US | $0.0115 a minute for Plivo, plus the speech and the model as on any call |
| Text sent | $0.0077 plus $0.0035 to $0.0050 for the network |
| Text received | $0.0077 |
| Brand, once | $4.50, further vetting $41.50 if wanted |
| Campaign | $15 once, then $1.50 (low volume) or $10 a month, billed by the quarter |

Example: 100 calls of 3 minutes are $3.45 for Plivo. 200 texts out and 100 in are about $3.20, plus $1.50 for the campaign. Prices "subject to change"
(plivo.com/sms/pricing/us, plivo.com/voice/pricing/us, Plivo's 10DLC pages).
