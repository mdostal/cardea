# Research brief: cardea-s30-calls-the-operator

Read on 27 December 2026 from `origin/dev` (`f6930f6f9`) and from the unmerged s29 plan. Paths are relative to `apps/receptionist/src/` unless they start with `apps/`, `docs/`, `scripts/` or `.pHive/`. Nothing was run and no call was placed.

## The request
1. Once the phone line works, an assistant calls the operator, says how the work goes and what comes next, and answers questions.
2. What the operator says is kept and goes back to the agents and tools that wait for it: over MCP, a ticket system, issues, or at least the operator's job-search tool ("this one needs some information", "do you want to apply for this?").
3. Later it calls or texts whenever something truly needs the operator, so they can work away from the computer.
4. Later still: a call with a rundown and an approval for a second organisation, which the agents then set up.

## Placing a call: what exists
| What | Where | State |
|---|---|---|
| Plivo dial | `adapters/numbers/plivo/adapter.ts:110` | Creates a call with from, to, an answer address, machine detection and a hangup address. No ring time or length limit is sent. |
| Who uses it | `core/main.ts:1030-1046`, through `dispatch/service.ts:385` | One caller only: a dispatch item of channel `call`. |
| The call itself | `adapters/channel/phone-plivo/adapter.ts:329-351` | The `outbound` and `screen` routes read one approved text, take one key (1, 2 or 9) and hang up. **No conversation: no stream, no model.** |
| Dispatch rules | `dispatch/service.ts:362-395`; `docs/dispatch.md`, "Outbound calls" | The attempt is used up before dialling, so a crash never dials twice. Opt-outs are kept. The list itself needs an approval (`operations/ops/dispatch.ts:162`). |
| Inbound conversation on Plivo | `adapters/channel/phone-plivo/adapter.ts:205-264` (`connect`), `:267-287` (`streamXml`), `:539-578` (the `Call`) | Everything a two-way call needs, but only ever built for a caller. The contact comes from `From` (`:135-151`). |
| Twilio | `adapters/channel/phone-twilio/meeting-dial.ts`, `meeting.ts` | Dials into meetings only. `test/boundary/meeting-dial-only-from-join.test.ts` holds it there. |
| Put-through dial | `adapters/channel/phone-plivo/adapter.ts:402-436` | A second leg of a caller's call; not usable without a caller. |
| Channel kind | `channels/kind.ts:93` | `outbound?` there is the leak check of a mail, nothing to do with phones. |
| SMS | none | No adapter sends one. Plivo's documentation says a US long code must be registered (10DLC) or its messages are not delivered; registration takes days. |

## Talking under code's control: what exists
| What | Where | State |
|---|---|---|
| Interview in place of a call | `intake/host.ts:68` `beginIntake`, `:23` `IntakeRun` | Same engine, guard, monitor and record; no forwarding, booking, knowledge or caller memory. Code decides, the model words. |
| Another run of that kind | `setup-chat/call.ts:27,91`; chosen by name at `core/receptionist-runtime.ts:1172` | The pattern for a new kind of code-led call. |
| Not on speech-to-speech | `intake/host.ts:37,74` | Refused when the runtime is Gemini Live. A Plivo line may well run on that (`phone/stored.ts:165-182`, `:256`). |
| Bridge for the ordinary path | `adapters/channel/phone-plivo/adapter.ts:213-219` | Speech-to-text, model, text-to-speech over Plivo's stream; needs a listener and a voice (`adapters/channel/phone-plivo/descriptor.ts:59-65`). |
| Hearing yes and no in code | `intake/hearing.ts:18,23,61`; secrets are masked by `intake/secrets.ts:74` | Reusable for reading back. |
| Interviews kept out of caller memory | `core/receptionist-runtime.ts:810-818` | No caller card, no search index, no contact offered. |
| "What did we say last time" | `calls/recall-index.ts:75` | Finds the last call **by contact id**. A call kept under the operator's number would be found for whoever calls with it, once the carrier attests the number (`calls/card-queue.ts:61`). |
| Practice | `core/stored-talk.ts:91`, `core/talk-google.ts:223`; `interview` in `operations/ops/talk.ts:89-128` and `apps/operator-ui/src/screens/Talk.tsx:299` | The Talk page already holds named interviews, typed and by voice. |

## Reaching the operator: what exists
| What | Where | State |
|---|---|---|
| Daily brief | `brief/daily.ts:421` collect, `:514` render, `:595` deliver, `:665` schedule | Counts, times and links; outside text apart. One time a day, by mail or an `operator_only` channel. `brief/clock.ts:70` does wall-clock time across summer time. It knows Cardea's own calls and bookings, nothing about the agents' work. |
| Push to a browser | `contracts/push.ts:6-15`, `push/notify.ts` | Kinds are fixed; the body is a kind and an id. |
| Notices on chat | `channels/notices.ts:88-107` | To every running `operator_only` channel. |
| Verified Slack message | `meetings/companion/slack-destination.ts:19-20` | A code sent and typed back; ten minutes, five tries. The model for confirming a phone number. |
| Items marked `needs-operator` | `CLAUDE.md` only | A habit in the ticket system. Cardea has no list of questions. |
| Answers going out | `dispatch/call-actions.ts:62` | A call's action items go to a signed address, texts under `untrusted`. |
| Notes and action items | `calls/notes.ts:32-49`, `:111` `findWords` | Exact words are kept only when they are really in one line of the call. |

## Who counts as the operator: what the decisions say
- An inside role is never given a public line, and on any path but `operator_only` it hears what a guest may hear (`assistants/audience.ts:22`, D108).
- D114 as proposed (s22, not built) names three openers that count as the operator: the terminal, a signed-in browser, the local voice page. It says a call **from** the operator's number never counts, because caller id can be faked.
- D41 and D110: only a person at the terminal or a signed-in browser approves. Clients of the API and MCP only ask (`control/exclusions.ts:97`, `control/ui/person-route.ts:368`).
- D118 to D131: the companion sits in a meeting or a put-through call and writes private notes. It is not a call to the operator, and on phones it is built for no carrier (`phone/companion-phone.ts:27`).
- D120: inside text never reaches the step that speaks to outsiders. Nobody outside is on this call, but an outside role's records must not collect it either.
- D136, D137: "an outbound call that Cardea places says that it is automated".
- D87, D88, D119: pipelines plug in; Cardea keeps no CRM and builds nothing in the job-search tool's repository.

## The job-search tool
`crm.gigradar` asks one thing, `suggest_cardea_rating`, for one address (`adapters/crm/gigradar.ts:19-49`), by starting its MCP server from a checkout. It reads no questions. From the published tool descriptions (read, not called):
- `list_needs_answer` lists questions no saved answer covered. `answer_needed` saves the owner's answer and **puts every application that waited only on it back in the queue**.
- `enqueue_application` "sends nothing", but its runner fills the form later and a submit policy decides whether it goes out. `submit_application` sends at once.
- `update_gig_status` with `ignored` and a reason turns an opening down.

## Cost
Plivo outbound $0.0115 a minute (`docs/research/carriers.md:38`), listening $0.0048 and speaking $0.0108 (`adapters/prices.ts:37-45`): about 3 cents a minute, 14 cents for five minutes, plus the model. `adapters/prices.ts:23` has inbound only. `usage.list` keeps facts and no prices on purpose (`operations/ops/usage.ts:1-5`).

## What Plivo's documentation says
- Machine detection runs beside the call and reports later; the answer address is asked at once.
- After the last try with no key, the next element of the answer runs.
- Phones may have a call screener that answers first and asks who is calling.
- The parameters for ring time and call length were not found in the page as fetched. Check before relying on them.

## Setting up an organisation
A setup talk on a call exists and only writes a plan (`setup-chat/call.ts:91`); Create stays a button. `setup.apply` takes a whole mapping as one pending approval (`docs/setup-apply.md`). A second install on one computer needs `s29-more-homes`, and the menu `s29-org-menu`; neither is built.

## State of the ground
- `docs/live-checks.yaml:284` `plivo-callbacks` is `not_run`: no real Plivo call has been through this code.
- `s29-line-stays-up` and `s29-put-through` are being built; the second changes the same Plivo adapter file.

## inconsistency_risk_signals
- "Approval" is a stored request in Cardea and an ordinary word for "yes" on the phone.
- "Brief" is the daily mail, a meeting's research and what an agent writes for a call.
- "The operator's own phone" is the forward target of a receptionist, or the number to call; they may differ.
- "Inside role never on a public line" against an inside talk over a line that also takes the public's calls.
- "Agents only ask" (D41) against an agent whose question makes a phone ring and costs money.
- "Text me" against no way to send a text.
