# Grill Record — cardea-s40-outgoing-calls-and-texts

**Source draft:** `.pHive/epics/cardea-s40-outgoing-calls-and-texts/docs/design-discussion.md`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 14
**Generated:** 2026-12-29T16:20:00-06:00

Code read at `04debe039` (worktree `plans`), paths below `apps/receptionist/src/` unless they start elsewhere. "Decisions" is
`docs/deep-dive/02-decisions-and-open-questions.md`. Read only: nothing was run. The legal points compare the draft with its own brief; no source
was read again and nothing here is legal advice.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 5 findings
- Unresolved tensions: 5 findings
- Convention violations: 2 findings
- Posture mismatches: 1 finding

Order of weight over all categories: C1, H1, T1, H2, T2, T3, V1, H3, H4, T4, C2, T5, H5, P1.

## Vocabulary mismatches

- **V1** — "Sales", "one call back" and "they asked for it" decide which locks apply, and nothing says who decides which one a call or text is.
  - Draft location: lines 16-17, 24, 27, 34, 66, 72
  - Evidence: the seven locks hold for "an outgoing sales call or text". A yes on the phone opens "one call back about what they asked for, not selling", and "text me the link" gets a text without a
    stored yes. The draft's own sales example is "You asked us to call about the kitchen quote", which is also the plainest example of a call back. The outgoing role offers a time and has two
    questions (line 50), whatever the reason. The brief gives different consent for the two: prior express for any artificial voice, written for advertising or telemarketing (brief lines 18-21). Plan
    s39 has the kinds answer, asked for and reaching out (s39 lines 54-58); this draft does not use them.
  - Why this matters: calling something a call back is the way past written consent. If a call back turns into an offer, the consent it rests on is no longer the one the brief asks for.
  - Question for planner: what in code decides that a call or text is not sales, which of the seven locks still hold for it, and what keeps the conversation inside that kind?

## Hidden assumptions

- **H1** — Draft assumes that the new function is the only way to an outgoing sales call.
  - Draft location: lines 34, 45-46
  - Evidence: one exists already. `dispatch.submit` takes a list with numbers from another product, on CLI, API and MCP (`operations/ops/dispatch.ts:155-163`), up to 200 people (`dispatch/types.ts:77`,
    `:86-91`), and "approval authorizes immediate dialing". `dialOne` checks a mark, an earlier opt-out at this receptionist and an active item, and no consent, hour, zone, tries over several lists or
    daily limit (`dispatch/service.ts:179-194`, `:362-395`). The number goes straight to the carrier (`core/main.ts:1093-1108`). A queued call is also picked up by the sweep that runs every minute, at any
    hour (`dispatch/ticker.ts:10`, `service.ts:406-416`). The brief says that none of the three callers "takes a number from outside" (brief line 11); this one does. The draft never says what becomes of it.
  - Why this matters: all seven locks can be in place and a list of 200 people can still be rung at night with a machine voice, after one approval.
  - Question for planner: what happens to the existing dispatch call, and what shows that no other way to dial or text a person skips the locks?

- **H2** — Draft assumes that a yes comes from the person whose number it names.
  - Draft location: lines 24-25, 28, 30, 36, 71
  - Evidence: anybody can type somebody else's number beside a checkbox. A caller's number is `carrier_attested` only with full attestation, otherwise `claimed` (`adapters/channel/phone-twilio/handlers.ts:157-178`);
    mail is claimed as well. "A text they sent" and "a mail" count as proof without a level of certainty, while s39 lets a claimed address hold only its own thread (s39 lines 73-77). "People: add one" and
    the import are in no list of what needs a person; line 45 speaks of opening a lock, not of writing the record that a lock reads. The brief asks for a **signed** agreement naming the caller and number and not
    a condition of buying, and says that the definition was read only in a summary (brief lines 20-21). The draft treats a ticked box, a text and a mail as enough without saying so is unproven.
  - Why this matters: a stranger can point an assistant at a victim, with stored "proof". A client on the API could write a yes and then ask for the call, and lock 1 would be truly open.
  - Question for planner: who may write or change a yes, a number and a proof on each surface, what ties the number to the person who agreed, and which forms count as signed and on what ground?

- **H3** — Draft assumes a booking page and a site chat that Cardea can put a checkbox on.
  - Draft location: line 30, and "take one from a booking" in line 71
  - Evidence: neither was found in the source. A "booking page" there is a static link of another company or calendar that the policy may give to a tier (`policy/schema.ts:87`, `policy/session.ts:50`), and no
    website chat turned up in `channels/`, `adapters/channel/` or `http/`. Bookings are keyed on an email address (`attendee_email`, `value/service.ts:82`).
  - Why this matters: this is the only way named by which consent arrives on its own. Without it every yes is typed in by the operator, and step 1 of the first cut has nothing to collect.
  - Question for planner: which page of whose makes the first yes, and how do the exact words shown there reach Cardea?

- **H4** — Draft assumes that a stop is always heard by code, in the words it lists, before the voice goes on.
  - Draft location: lines 52-53, 64
  - Evidence: on a live voice the model hears and speaks itself; code sees a transcript afterwards and releases sound through a gate, and in `cut` mode a finding cuts only what was not yet heard
    (`adapters/voice-runtime/gemini-live/gate.ts:1-9`). s39 already grants that code cannot stop a sentence on live voices and hosted agents (s39 lines 43-45). The list is three phrases, one key and five words
    in English, while the brief says "in any reasonable way" (brief line 26): "please don't text me", "we're not interested, lose this number", a mail, a call to another receptionist, another language. A text
    without a keyword goes to a draft that waits for a yes (line 62). The other way round, "stop by on Friday" or "don't stop" would end the call and hold for good.
  - Why this matters: a missed stop leads to the next try the next day, up to three. A wrong one shuts out a customer for good, and the draft names no way back.
  - Question for planner: on which runtimes may a sales call run at all, what happens to a no that matches no phrase on each channel, and who may undo a stop heard wrongly?

- **H5** — Draft assumes that the local time of a person can be found from the number.
  - Draft location: lines 38-39
  - Evidence: the code knows the state and a rough position of an area code, no time zone (`phone/area-codes.ts:1-8`); some states have two zones. A mobile number keeps its area code when its owner moves, and with
    no address there is nothing that could differ, so the rule "both must be open" does not help. "Weekday" says nothing of public holidays. The brief sets the limit by where the person **is** (brief line 25).
  - Why this matters: the draft says that the legal limit "cannot be widened", but with a wrong zone the lock is open at an hour that is outside it.
  - Question for planner: what does the lock do when only a number is known, or the area code has no single zone?

## Unresolved tensions

- **T1** — The first sentence has to come at once, carry everything, and tell nothing to the wrong person.
  - Draft location: lines 13, 16-17, 20, 50, 55-57
  - Evidence: (a) Line 13 names three duties: company, phone number, a way out. Line 20 says that both versions have "the company, the reason and the way out"; the phone number is missing, in the sample as well and in the
    list of line 50. (b) The brief asks for the opt-out within two seconds of the identification (brief lines 22-24). The sample puts the reason and a question in between and offers a spoken "stop" last;
    key 9 is not mentioned to the person. An announced recording must fit somewhere too. (c) The reason, "about the kitchen quote", is spoken before anybody knows who answered, while line 55 says that no reason is
    told to somebody else. Today's own call to the operator avoids that by asking first (`operator-call/run.ts:139-143`).
  - Why this matters: the recommended sentence breaks the rule it was written for and the draft's own privacy rule, on every call that somebody else picks up.
  - Question for planner: what are the exact words and their order, second by second, with number, opt-out, recording and an unknown listener all counted?

- **T2** — A stop "for calls and texts and all receptionists", built on a store that lets an unproven address hold only its own thread.
  - Draft location: lines 37, 52-53, 64
  - Evidence: s39 gives a claimed number "only this conversation and outreach that this person was replying to" (s39 line 76). A text's sender is no better vouched for than that: the message contract has one
    constant assurance for each adapter (`contracts/channel.ts:347-353`). The opt-out that exists is per receptionist, in its own file (`dispatch/service.ts:182-187`), and key 9 writes there (`dispatch/calls.ts:39`).
    A person with a mobile and an office number is two contacts, since ids come from the number (`contracts/contact.ts:34-37`). Line 29 ends a yes "at once with a stop", and nothing says whether a later written
    yes, or an import, opens the door again after "for good".
  - Why this matters: either STOP by text does not reach the calls, against the draft and the "reasonable way" of the brief, or a faked sender can silence anybody.
  - Question for planner: does a stop need less proof than a wait, how far does it reach across a person's numbers, and what may ever end it?

- **T3** — No message on voicemail, but the first sentence is spoken when the line is answered.
  - Draft location: lines 50, 56
  - Evidence: a machine is reported in a separate post, after the answer (`adapters/numbers/plivo/adapter.ts:210-212`). Today the text starts with the answer, and the machine event only records `voicemail` later
    (`dispatch/calls.ts:23-34`, `adapters/channel/phone-plivo/adapter.ts:607-626`). Waiting for the result means silence at the start of a real person's call, against "at once" in line 13. An assistant that screens calls
    on the other side is neither a person nor a machine in this scheme.
  - Why this matters: the default "none" leaves half a sales sentence on the recorder, perhaps without the way out, up to three times.
  - Question for planner: what is said or not said until it is known who or what answered, and what counts as a try?

- **T4** — An approval of a person or list, against the things it was given for changing afterwards.
  - Draft location: lines 24, 42, 45-46, 72
  - Evidence: the function "takes a person's id and reads the number itself". The number in the person's record comes from the page, a booking or an address book, so it can change between approval and call. The three
    existing functions read a confirmed number or a protected setting (`operator-call/dial.ts:20-23`; Decisions line 240), not a record that others fill. In a list the reason is free text of another
    product; here it is spoken, and the assistant then talks about it, whereas today "no pipeline text reaches a model" (`operations/ops/dispatch.ts:16`). "At the agreed time" calls with no press at all.
  - Why this matters: "takes no number" sounds like the guard of D141, but the record is now the way in. Text from outside that enters the outgoing prompt meets D38.
  - Question for planner: what exactly is approved (number, words, reason, line, how long), what makes the approval void, and what of the outside text does the model see?

- **T5** — Proof kept for a court, against erasing the person.
  - Draft location: lines 24-25, 29, 52, 87
  - Evidence: the brief asks for an own do-not-call list, five years for each request (brief lines 26-27). s39 keeps after erasure only a bare id that cannot be turned back into an address (s39 lines 102-103). The yes with its
    words, number and copy is the only defence the draft names (line 87), and it does not say whether it goes with the person's erasure, with the 18 months, or stays. The erase code names neither dispatch items nor
    consent (`data-handling/person.ts`, `data-handling/erase.ts`). The 18 months themselves have no source in the brief.
  - Why this matters: erasing the person deletes the proof for calls already made; keeping it breaks what the person was told.
  - Question for planner: how long do the proof, the record of calls and the stop live, each after expiry, after a stop and after erasure?

## Convention violations

- **C1** — The first question to the operator was already decided, and option B goes against two locked decisions.
  - Draft location: lines 10-20, 93
  - Evidence: D136 and D137, both LOCKED and both marked as said by the operator, end with the same sentence: "an outbound call that Cardea places says that it is automated" (Decisions lines 230, 231). The outreach call
    does so today: "Hello, I am an automated assistant." (`adapters/channel/phone-plivo/adapter.ts:624`). The brief quotes these decisions only as "never calls itself an assistant or AI unasked" (brief line 14) and leaves
    that part out. The draft tells the operator that the point is open "until you choose". B also rests on "allowed by the federal rule as read", while the brief says that a proposal to require it exists,
    that later orders were not checked and that the state pages could not be read (brief lines 28-30).
  - Why this matters: the operator is asked to choose without being told that they chose, and that B would amend two of their decisions.
  - Question for planner: is this a request to amend D136 and D137, and if so, why does the draft not say so and state what was not checked beside option B?

- **C2** — A new kind of outgoing call and a new store of people, without a decision number or a protected class.
  - Draft location: lines 34-46, 71-72, 77
  - Evidence: D141 is "Cardea may ring one number by itself: the operator's own" (Decisions line 235); D161, D163 and D165 were each written as proposals for one more kind. This plan calls strangers and, "at the agreed
    time", with no press, and proposes none. Step 2 rests on D163, which is itself only proposed, takes both ends from the install's own numbers and leaves the call out of every record (line 243): it cannot test consent, people
    or results. Then comes "the operator's own phone", which only `ringOperator` may ring. Which of the limits, the calling line, the voicemail setting, the switch per person and "unless the operator says so"
    are protected (`settings/protected.ts:1-8`) is not said.
  - Why this matters: the locks are only as strong as the class of the settings behind them, and the test calls need either a made-up yes or a way round lock 1.
  - Question for planner: which decisions does this amend, which settings need a person, and how is the call tested without a bypass that stays in the product?

## Posture mismatches

- **P1** — A sales list with people, consent, tries, results and next steps, in a product that builds no CRM and whose text channels only answer.
  - Draft location: lines 7-8, 40-43, 58, 60-62, 71, 83
  - Evidence: D68 and D87 put prospect lists and outreach planning in another product, and contacts go to the contacts store (Decisions lines 128, 154, 160). The contact book is a sink that people are offered to, not a source
    to take them from (`contracts/contacts-sink.ts:1-6`), and the `crm` contract reads one rating (`contracts/crm.ts:1-8`). D87 also gives the outbound role its own numbers, while line 43 lets the business line be opened for it. The
    message contract is frozen and has no way to begin a thread: `deliver` posts to one that exists and a session begins with an inbound message (`contracts/channel.ts:267-273`, `:363`;
    `channels/text/runner.ts:414-437`). Gmail's `compose` is outside it. The draft calls texts just "a channel adapter of kind `message`".
  - Why this matters: "one adapter" hides a change of the frozen contract, and the people page becomes the CRM that several decisions exclude, with two places that say who may be contacted.
  - Question for planner: where does the person live when a pipeline or address book is connected, whose record of consent and results counts, and which contract change do outgoing texts need?
