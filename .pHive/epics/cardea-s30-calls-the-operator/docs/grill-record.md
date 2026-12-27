# Grill record: cardea-s30-calls-the-operator

**Draft under review:** first version of `docs/design-discussion.md` (27 December 2026; not kept, its statements are quoted here)
**Research brief:** `.pHive/epics/cardea-s30-calls-the-operator/docs/research-brief.md`
**round_number:** 1
**reviewer:** the author, as a hostile reader; no independent review has been made
**unresolved_count:** 22 at the time of the grill; all answered in section 10 of the design

Code paths are relative to `apps/receptionist/src/`. Everything was read, nothing was run. "Inferred" marks a conclusion the code does not settle by itself.

## Summary
- Vocabulary mismatches: 3
- Hidden assumptions: 10
- Unresolved tensions: 5
- Convention violations: 3
- Posture mismatches: 1

By rank: 8 high, 12 medium, 2 low.

## Vocabulary mismatches

- **V1 (medium)**: "the operator approves by voice".
  - Reference: an approval is a stored request that only a person at the terminal or a signed-in browser decides (`control/exclusions.ts:97`, D41, D110).
  - Why this matters: an agent that reads "approved" acts. The word alone would break D41.
  - Question for planner: what is a spoken yes called in storage, and what does the agent read?
- **V2 (low)**: "the brief is read out".
  - Reference: `brief/daily.ts:421` collects Cardea's own calls and bookings. It holds nothing about the agents' work.
  - Question for planner: where do the words about the work come from, and what are they called?
- **V3 (medium)**: "the operator's own number is already set up as the forward target".
  - Reference: `forwardTargets` belong to one receptionist, up to three of them (`screening/config.ts:31`), and can be a colleague.
  - Why this matters: the call would go to somebody who is not the operator.
  - Question for planner: is there one number for this, and who confirmed it?

## Hidden assumptions

- **H1 (high)**: "the call uses the line's voice set-up".
  - Evidence: code-led talks throw on a speech-to-speech runtime (`intake/host.ts:74`), and a Plivo line with Gemini Live gives the receptionist exactly that (`phone/stored.ts:256`).
  - Why this matters: on such an install the first call would be answered and then fail.
  - Question for planner: which path does the call take, and what must be set up for it?
- **H2 (high)**: "the operator is the contact with their number".
  - Evidence: the contact id is made from the number (`adapters/channel/phone-plivo/adapter.ts:135-151`), and the last conversation is found by it (`calls/recall-index.ts:75`). Interviews are kept out of cards and search (`core/receptionist-runtime.ts:810`), but this lookup reads the calls table. It asks for a caller the carrier attested (`calls/card-queue.ts:61`), so a plainly faked number should fail; a shared phone, or a wrong attestation, would pass (inferred).
  - Why this matters: somebody else on that number could hear about the operator's work.
  - Question for planner: under which id is the call kept, and what test proves that an incoming call never meets it?
- **H3 (high)**: "hang up when Plivo reports a machine".
  - Evidence: detection runs beside the call and reports later, by Plivo's documentation; the answer address is asked first.
  - Why this matters: the assistant would already be talking to the voicemail, and a wrong report ends a good call.
  - Question for planner: what protects the content if detection is late, wrong or missing?
- **H4 (medium)**: "press 1 within ten seconds".
  - Evidence: Plivo's own guide describes call screeners that answer first and ask who is calling.
  - Question for planner: how long does it wait, and what does the screener's owner see?
- **H5 (high)**: "questions live with the receptionist that calls".
  - Evidence: tokens may be held to some receptionists (`operations/registry.ts:22-26`), and an outside role's token reads that role's records.
  - Why this matters: a tool that only handles callers could read the operator's private answers.
  - Question for planner: where are questions, updates and the record kept, and who may read them?
- **H6 (medium)**: "the question says which agent asks".
  - Evidence: a client's name is what the client says.
  - Question for planner: which name is spoken, and can an agent pretend to be another?
- **H7 (high)**: "the pieces exist, so it is mostly wiring".
  - Evidence: `docs/live-checks.yaml:284` says that no Plivo callback has been checked live. The media socket finds its call by `start.callId` and the ticket (`adapters/channel/phone-plivo/adapter.ts:583-597`); for an outgoing call this has never been tried.
  - Question for planner: what is learned from a real call before the rest is built?
- **H8 (medium)**: "an interview's record is private already".
  - Evidence: cards, search and contact offers are skipped (`core/receptionist-runtime.ts:810-818`). Nothing was found that does the same for the judge, the improvement loop and sharing.
  - Question for planner: which readers of finished calls must skip this one, and which test names them all?
- **H9 (medium)**: "limits come with the scheduling story".
  - Why this matters: with story 1 alone an agent in a loop could ring all night and spend money.
  - Question for planner: which limits are in the first release?
- **H10 (high)**: "answers go straight into the job-search tool".
  - Evidence: its `answer_needed` puts every application that waited only on that answer back in the queue; a submit policy may then send it.
  - Why this matters: a misheard fact becomes a sent application, without a yes to sending.
  - Question for planner: which of its writes count as an effect?

## Unresolved tensions

- **U1 (medium)**: a status call "about how the work goes" against a Cardea that knows nothing of the work.
  - Question for planner: who supplies it, how old may it be, and what does the assistant say when asked something it does not know?
- **U2 (high)**: an inside talk over a public line.
  - Reference: `assistants/audience.ts:22`, D108; the s22 plan says a call from the operator's number never counts.
  - Question for planner: what makes this path an operator's path, and how far does that go?
- **U3 (medium)**: agents only ask (D41), yet an agent makes a phone ring at the operator's cost.
  - Question for planner: who allowed it, and what bounds it?
- **U4 (medium)**: "text as the smaller step" against no SMS adapter and a registration that takes days in the US.
  - Question for planner: is a text in this epic or not?
- **U5 (medium)**: a rundown in one install that sets up another, against walls between installs (D58).
  - Question for planner: what crosses the wall, when, and by whose act?

## Convention violations

- **C1 (high)**: `operator.questions.answer` on every surface "for parity".
  - Reference: D27 allows written exclusions; `control/exclusions.ts:97` does it for approvals.
  - Why this matters: the asking agent could answer itself and then show the answer as the operator's.
  - Question for planner: on which surfaces can an answer be given?
- **C2 (medium)**: `operator.call.start { to }`.
  - Reference: `phone/forward-targets.ts` takes no number as input, on purpose, and `test/boundary/meeting-dial-only-from-join.test.ts` shows how a dial is fenced.
  - Question for planner: can the number be left out of every input, and what test keeps it so?
- **C3 (low)**: the opening "Hi, it's {assistant}" without saying that it is automated.
  - Reference: D136 and D137, for calls Cardea places.
  - Question for planner: what is the exact first line?

## Posture mismatches

- **P1 (medium)**: the first story carries the call, the questions list, the page, the schedule and practice, while the operator asked for a call on the day the line works.
  - Question for planner: what is the least that is a real two-way call, and what can wait?
