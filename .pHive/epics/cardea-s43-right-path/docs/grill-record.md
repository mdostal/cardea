# Grill record: cardea-s43-right-path

**Source draft:** `docs/design-discussion.md`, `epic.yaml`, `stories/*.yaml` (The right path for each call)

round_number: 1
unresolved_count: 14

Read against the code and the decisions on this branch. No tests were run.

Most serious first. Code paths are under `apps/receptionist/src/` unless they say otherwise.

## G1. The seller who really offers a job can never get the booking the job path promises

- Kind: unresolved tension
- Draft: `s43-path` criteria 2 and 3; `s43-job` criterion 3; the path table ("a message, or a held booking"); D171.
- Evidence: `s43-path` says a path that closed booking keeps it closed for the call. The seller path closes `select`, `forward` and `send_link` (`screening/seller-turn.ts`, `DROPPED_ON_PITCH`). `s43-job` says a request for a next step gets a held booking. Both are true only for a caller who was never sorted as a seller. The path is set "within the first turns", so one early wrong guess by the model costs a real recruiter the booking for good. "Without the operator" is the only way out, and no story says how the operator gives it during a call.
- Question for the planner: Does a caller who moves from seller to job get a held booking or only a message, and what does an early wrong guess cost them?

## G2. The pitch back to a seller is in the table and in no story

- Kind: hidden assumption
- Draft: The path table and the line below it; `epic.yaml` stories; request item "seller heard once, then a short pitch back that fits their business".
- Evidence: No criterion in the nine stories mentions a pitch back, that it fits the caller's business, that it is said once, or that it uses public facts only. Today's rules only have the assistant say back what the seller offers and ask questions (`screening/rules-text.ts`, `HEAR_OUT`), and after the limit a fixed closing line ends the call (`seller-turn.ts`). D62 allows the operator's standing offer in the operator's words. A pitch made up from public facts is something else. The seller and partner paths have no story of their own; the partner's one-pager request rests on what exists.
- Question for the planner: Which story owns the pitch back and its tests, what stands in it when no public fact fits, and does D62 change?

## G3. "Handled as before" and "a job offer is not put through" cannot both be true

- Kind: unresolved tension
- Draft: `s43-path` criterion 6; `s43-job` criterion 5; question 3 with its default.
- Evidence: Today a job offer is ordinary work: a caller who fits the criteria and answered the questions can be put through (`rules-text.ts`, the fit rule), and D152 keeps "anyone who fits" as the default. The default to question 3 takes that away. `s43-path` promises that sellers, partners and everyone else are handled as before with today's settings, and does not name job callers. `s43-job` speaks of the path being switched off, and nowhere says whether it is on or off after an update.
- Question for the planner: Is the job path on or off on an existing install, and does a recruiter who is put through today still get through the day after the update?

## G4. On a live voice, code has no path to hold

- Kind: hidden assumption
- Draft: "Code holds it, the model proposes it"; `s43-path`; "The adversarial set runs on every voice".
- Evidence: The kind and its limits live in a wrapper around the turn model (`sellerTurn` and `partnerTurn`, `channels/host.ts`), and a live voice does not answer through that model. `safety/factories.ts` says it outright: "Live has no trusted pitch classification before audio release." With seller rules on, a live call holds back every figure, date and time for everybody, so a live recruiter's pay cannot be said back and no time can be named. No story mentions this. Only `s43-invented-ties` has a criterion for live speech.
- Question for the planner: What does a path do on a live voice, and which criteria of `s43-path` and `s43-job` count there?

## G5. Pay and terms leave through the summary, and some leave today

- Kind: unresolved tension
- Draft: `s43-hand-over` criteria 1 and 3; the risk "Pay and terms are delicate"; question 2 ("only that they exist"); D172.
- Evidence: Where the contact book takes no fields, facts go as lines in the summary, and D172 has the summary made from the facts. The summary is free text, so holding back a field does not hold back the sentence. For a heard-out caller the summary already carries `Cost: ...` and `How it works: ...` (`contacts-outbox/heard-out.ts`, `heardOutSummary`), and a one-pager's cost and referral lines go along too. The new switch, off by default, would either take away what an install sends today or not be true. Criterion 4 sends the direction of partner terms with no word on whether that is part of "terms". Records already sent are not mentioned.
- Question for the planner: Does the switch cover the summary, the seller's cost and the partner's terms, and what changes for an install that sends them now?

## G6. "The turn they came from and who said it" does not exist for most of these facts

- Kind: hidden assumption
- Draft: `s43-facts` criterion 1; `epic.yaml` dependencies.
- Evidence: During the call the engine keeps facts for question ids and a few fixed keys, as values without a turn. A seller's offer, cost and way of working come from one model reading the whole record after the call (`calls/hear-out-intake.ts`); that answer has six text fields and no line number. A fact kept in the call passes when half of its words were said somewhere (`screening/stated.ts`), which proves no single line. `s43-facts` also stores a `path`, but paths arrive one story later. In between only `seller` and `partner` exist, and `s43-show` (filter by path) and `s43-hand-over` (path goes along) do not depend on `s43-path`.
- Question for the planner: Who names the source line of a fact, what is stored when none can be named, and what is the path before `s43-path` ships?

## G7. A call that crashes leaves no call to hang facts on

- Kind: hidden assumption
- Draft: `s43-facts` criterion 1 ("ends, breaks off or crashes").
- Evidence: A call is written once, in one transaction, after it ended (`calls/sqlite-store.ts`, `recordCall`, with its turns, message and events). Facts and turns before that are in memory. Keeping facts through a crash needs a call record that exists from the start, which changes lists, missed calls and retention. The note-taker epic plans the same for meetings only (`s42-nothing-lost`). The story does not mention it.
- Question for the planner: Is an unfinished call record part of this story, and what do the lists and the caller see of it?

## G8. "Said, but not as a name" has no test, and the misheard name itself passes

- Kind: hidden assumption
- Draft: `s43-invented-ties` criteria 1 to 3.
- Evidence: Code sees recognised speech, where capitals and commas are the recogniser's guess. Whether two words were a name or a place is not decided by anything the story names. The case that began this is our own name misheard as another company: then the recognised text does hold that name, the caller "asked about a company by name", and the denial stays by criterion 2. Only a spelling on the later list would help. Criterion 3 also removes a claim that we do belong to a company. An operator who really is part of a group, and says so in public knowledge, would have that true sentence taken out unless the caller named the group first.
- Question for the planner: What decides in code that words were used as a name, and what happens to true ties that the operator made public?

## G9. "The contact book", "the crm adapter", and what Cardea can see there

- Kind: vocabulary mismatch
- Draft: `s43-hand-over` description and criteria 1 and 2; request item "handed to Rolodex over the crm adapter".
- Evidence: The request says crm adapter. In the code `crm` is a question that only reads and returns a rating (`contracts/crm.ts`); people go out through `contacts_sink`. The plan silently uses the second. Criterion 2 needs to know what is there already, but the Rolodex adapter can neither search nor read its review queue (header of `adapters/contacts-sink/rolodex.ts`), and one record is one person from one conversation (`idempotencyKey`). A second call is a second proposal, not an addition. "Nothing there is overwritten" is then a promise about another product, and the epic names no work in it for new fields.
- Question for the planner: Which adapter is meant, who proves the second criterion, and what must the other side ship before fields can go?

## G10. The partner's direction is fixed by the first guess

- Kind: unresolved tension
- Draft: `s43-path` criterion 5; `s43-facts` criterion 2; `s43-hand-over` criterion 4.
- Evidence: Today the first direction the model names holds for the call (`screening/partner-turn.ts`). The plan keeps that and adds storing it and sending it to the contact book. When the first guess was wrong, or the caller corrects it ("no, the other way round"), "set once and kept" holds the wrong terms, while `s43-facts` says the later statement counts. The swap that must never happen would then come from the rule against it. A partner who wants both directions has no place. The guard itself runs only when referral terms are set and the partner rule is on; the plan does not say what is stored otherwise.
- Question for the planner: May a caller correct the direction, and which value is stored and handed over when they do?

## G11. A company match is made alone today, and the plan says it never is

- Kind: unresolved tension
- Draft: `s43-one-pager` criterion 2.
- Evidence: `contacts-outbox/heard-out.ts` treats one company as one record: a second heard-out person whose company name is alike joins the first record without asking, and the first kind stays. The story says that another address of the same company is only proposed. After this epic the same two people are joined by a call and not joined by a mail. Two callers from one company would also mix their facts under one record, and the kind of the second would be lost. `s43-show` ("the latest value of each field") does not say whether that is per person or per record.
- Question for the planner: Does the joining by company stay, and whose facts does a joined record show?

## G12. Four other plans and settings already hold parts of this

- Kind: unresolved tension
- Draft: `s43-one-pager`, `s43-path`, `s43-show`, `s43-heard-as`.
- Evidence: The library epic keeps the original one-pager with the contact and files it per conversation (`s25-documents`, plan 4.4), and has a kind of contact `client, partner, seller, other` with its own order of proof (plan 4.5). `s36-name-kept` moves the understood name into the call record. The value rating sorts requests as `buy, hire, partner, advice, pitch_to_us, other` (`value/types.ts`). With "path" that makes four lists for one caller, and nothing says which wins. The operator's own name does have a field for meetings (`meetings.cover.operator_names`); the plan says there is none on the phone and adds another. The story also does not say whether the mailed file itself goes to the contact book or only stays in Cardea.
- Question for the planner: Which plan owns the file, the kind and the name, and do the lists map onto each other?

## G13. "Also heard as" leans on a correction nobody can make, and on hearing that a live voice does not use

- Kind: hidden assumption
- Draft: `s43-heard-as` criteria 1, 3, 4 and 5; `epic.yaml` order.
- Evidence: Criterion 5 starts from "the operator corrected a message once". There are operations to list, show and mark a message, none to correct one, and correcting a field comes with `s43-facts`, which this story does not depend on. "Asks for the operator with it" and "really has that name" can be one sentence, for example a caller who gives the name when asked for their own and then asks for the operator. No rule is given. A live voice hears the sound and answers from it; a list applied to the text does not reach its reply. Facts and the search are not named: whether a fact holds the word as heard or the right name is open.
- Question for the planner: Where does the first correction happen, what decides between the two people, and does a fact carry both spellings?

## G14. Nothing owns the callers that prove the epic, and call length is a risk without a number

- Kind: posture mismatch
- Draft: "Checked by"; `done_when`; the risk "More questions make calls longer and stiffer".
- Evidence: Eight scripted callers and the adversarial additions stand in the discussion and in `done_when`. No story has them as a criterion, so every story can close without them; the request asked for both ties and misheard names in the scripted callers. "Scripted callers count the turns" gives no limit. The job path has ten facts at one per turn, today's list holds at most six questions, and a seller has at least ten kept replies (`HEAR_OUT_KEEP_MIN`). Whether that count carries over, starts again or stops when the path changes is not said. The order "names first and alone" is also not in the dependencies: `s43-facts` depends on nothing.
- Question for the planner: Which story ships the callers, how many turns is too many, and what happens to the seller's count when the path changes?

## Claims that hold

- The kind sticks once it is seller or partner, and the reason is written in the code (`seller-turn.ts`).
- Partner terms are kept in two directions in code, when referral terms are set and the partner rule is on.
- The four holes of the ties check are real: it compares single words, knows few wordings, is not part of the live check (`checkReply` in `channels/host.ts`), and the engine shapes a reply only when there is no action (`packages/conversation/src/loop/conversation.ts`).
- A call gives the Google recogniser no names, on purpose (PANT-3522, `adapters/stt/google.ts`); a setup interview does. No other listener was found to get names.
- At most six questions per receptionist (`screening/config.ts`).
- A page written in the mail is read today, an attached file is not, and the sender must match exactly (`core/one-pager-mail.ts`).
- The contacts contract has no place for fields beyond name, addresses, organisation, summary and three networking texts.
- D171 to D173 are free numbers on this branch.
