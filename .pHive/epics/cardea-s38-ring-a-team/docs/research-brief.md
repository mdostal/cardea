# What exists for ringing a team (PANT-4141)

Read in the code on 29 December 2026 (dev at `5f036b156`).

| Piece | Where | What it gives |
|---|---|---|
| Phones to ring | `screening/config.ts` `forwardTargets` | At most three per receptionist: id, label, number or `own`. The model and callers see the label only |
| Approval of a phone | D152, settings "Put through" | Each new number needs a person; numbers of Cardea itself are refused, abroad needs an extra yes |
| Ringing on Plivo | `adapters/channel/phone-plivo/ring.ts` | One phone after another on calls of its own, a minute in all; 1 takes, 2 passes; the first change wins; the caller stays on the line and the same conversation goes on (D161) |
| Refused | `phone/ring-target.ts` | `line_full`, `refused`, `callers_own_phone`, `unknown_target`; only in the service log |
| Limits | `adapter.ts` `RINGS_AN_HOUR`, `RINGS_A_DAY` | 6 rings an hour for a caller, 60 a day for a line |
| Asking in the browser | `takeover/live-handover.ts`, `push/notify.ts` | An urgent notification to every signed-in browser that may reach the receptionist; taking there means typing or speaking through the page, not a phone call |
| Sign-ins with limits | `home/token.ts` UI sessions | A session reaches all or some receptionists; it does not say which person it is |
| Result on a call | `calls` | Reached yes or no; not who was rung and why it failed |
| Other lines | carrier's own dial | Gemini Live, Grok and LiveKit lines, and other companies; one after another |

Facts: the Plivo account carries 2 calls at once today, 10 after 100 dollars and 25 after 500 have been paid in. A web page
cannot be asked in the background whether its owner is free: browsers show every push to the person, and a phone's
do-not-disturb cannot be read. Texts are not built in Cardea.

Missing: people, groups, who is free, ringing several at once, a record of the tries.
