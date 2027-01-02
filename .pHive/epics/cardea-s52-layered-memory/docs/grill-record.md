# Grill Record — cardea-s52-layered-memory

**Source draft:** `.pHive/epics/cardea-s52-layered-memory/docs/design-discussion.md`, first version (commit d79e0ebeb, on top of 97f83c815)
**round_number:** 1
**unresolved_count:** 0 (39 found; each is answered in the second version of the design, where the finding id is given in brackets, or in the stories and the study)
**Generated:** 2027-01-01

Everything here was read in the code and docs at `dev` 97f83c815. Nothing was run, and no live call, provider or connector was touched. Cost numbers are worked out from the repository's own figures (`apps/receptionist/src/adapters/llm/deep.ts`, `docs/research/layered-talk.md`) and are estimates, not measurements. `R/` is `apps/receptionist/src/` and `C/` is `packages/conversation/src/`.

## The ten lenses

Four reviewers read the draft independently, two lenses each. The last two lenses were worked in the study itself (`docs/research/layered-memory-cba.md`, sections 3 and 7), so they are not an independent review.

| Lens | Who | IDs |
|---|---|---|
| 1. Architecture and engine boundary | reviewer 1 | A1 to A4 |
| 2. Data model, storage, migration | reviewer 1 | DA1 to DA4 |
| 3. AI and retrieval quality | reviewer 2 | R1 to R4 |
| 4. Latency and performance | reviewer 2 | P1 to P4 |
| 5. Security red team (OWASP LLM top 10, 2025) | reviewer 3 | S1 to S7 |
| 6. Privacy and personal data | reviewer 3 | V1 to V3 |
| 7. Operator and product | reviewer 4 | U1 to U5 |
| 8. Cost and FinOps | reviewer 4 | F1 to F3 |
| 9. Market and build or buy | the study, section 3 | M1 |
| 10. Delivery and slicing | the study, section 7, after the reviews | L1 |

## Summary

From most to least serious. Ranks 1 to 12 are serious, 13 to 30 medium, 31 to 39 small or factual.

| Rank | ID | Finding | Answer |
|---|---|---|---|
| 1 | S1 | The thinker is a confused deputy: it reads inside L5 beside invitations, forms and connector text, and labels its own sentences, so an injected "cite piece 2" turns an L5 fact into L3 say | Design 5.6: inside L5 read by a pass of its own with nothing from outside; all its output counts as L5; steer is a move from a fixed list; say is a fixed sentence filled by code. Story s52-inside-pass |
| 2 | DA1 | The layer map is wrong: `role` is the contact's own records, not the relationship; `receptionist` is read by the front today | Design 5.1: L4 opens no D58 level; L5 split into own records (`role`, accounts) and inside (`receptionist`, `private`) |
| 3 | A1 | "L5 is never in the front's context" breaks the call centre's account answers and the D94 unlock | Design 5.6: L5 own keeps today's path for a vouched or unlocked caller |
| 4 | P1 | A 4 s `gather` deadline cannot fit: sources wait up to 3 s before the model starts, and the retry splits what is left | Design 7: 8 s, at least 5 s for the model, no split retry, sources 1.2 s local and 2 s network inside it |
| 5 | F1 | The same deadline makes many jobs late, and late jobs are still paid for | As P1; cost of late jobs in the study, section 6 |
| 6 | R1 | The draft leaves out notes (`prepare`), where the layered talk gained most: left as is it bypasses the check, moved to 4 s it loses quality | Design 7: one fan-out stage for answers and notes; notes keep 20 s; s52-walk reruns the talk, at least 65 |
| 7 | R2 | Sentence labels are not a wall: `jobContext` drops metadata, `prepare` cites per reply, `answer` cites nothing, models cite wrongly | Design 7 steps 4, 6, 7: a labelled part type; claims with piece numbers; layer worked out in code as the strictest of cited and matched pieces. Story s52-fact-labels |
| 8 | S2 | The share check reuses the companion wall, which skips strings under 12 characters, has no value check and exempts what the caller said | Design 7 step 8: a new value check, every L5 value, no minimum, no exemption |
| 9 | S3 | Caller words pick the person, the key and the connector query | Design 6: the person is `grant.caller.contact`; keys from the grant; connectors get structured fields |
| 10 | S4 | A stolen operator session can widen every call; widening skips D41 | Design 5.3: confirmed press, fresh sign-in, one call, one layer, no API or MCP, limit per hour; L5 inside on say only by D41. Story s52-grant-widen |
| 11 | A2 | The wall is put together in two runtimes, readers re-read settings, `JobKind` is closed, `ContentOrigin` has no label, L5 could land in `brainTexts` | Design 4, 5.1, 7: one module for both runtimes; intersection of grant and settings; generic engine hooks; L5 never in `brainTexts` or `release` |
| 12 | V1 | The drop log would store the L5 text it dropped | Design 7 step 10: ids, counts and reasons only |
| 13 | V2 | Forget and export stop at Cardea; new connectors and grant logs have no erase path | Design 11; story s52-erase-and-export |
| 14 | P2 | The 24,000-character cap is full with knowledge and recall; later sources vanish in silence | Design 7 step 5: room per source, 20,000 in all, "dropped for room" logged |
| 15 | S5 | A caller can plant their own L4 through the card the model writes | Design 5.5: only operator-written lines steer; L4 closed for a claimed caller |
| 16 | U2 | Desk rules closing layers breaks D103 | Design 5.2: desk rules only route; narrower grant means narrower role |
| 17 | U4 | Widening has no operation and no approval rule | As S4 |
| 18 | U5 | What an upgraded install gets is not written; the call centre would lose account answers | Design 12: no grant settings means today's behaviour; upgrade table; Q4 |
| 19 | U1 | Two of the five role templates do not exist | Design 12: default table; two templates proposed, Q5 |
| 20 | DA3 | A layer's use clashes with a level's kind; three settings decide what a role reads | Design 5.1: use is the narrower of the two; design 12 maps the three settings |
| 21 | DA4 | Where the grant is stored, how long, who forgets it | Design 5.1: JSON on the call row, ids only, follows `contacts_days` |
| 22 | A3 | The frozen memory contract has no per-call level | Design 9: a receptionist wrapper; the contract stays |
| 23 | DA2 | Mnemosyne level names are already in stored data; renaming is not "the descriptor only" | Design 9: fixed map, no re-tag; reissuing `read_levels` is D41 |
| 24 | S6 | A join races a running thinker job and guidance already given | Design 5.4: version, cancel, drop, rebuild |
| 25 | A4 | No live role-to-role transfer exists; "common to all" is undefined | Design 5.1 and 5.4: collapse to the outside ceiling, like `walledOutside` |
| 26 | R3 | The share check drops and moves L4 in the same line | Design 7 step 8: one order |
| 27 | R4 | "The kind of question" router is undefined, and exact before meaning adds time | Design 6: no sorting for local sources; triggers for network ones; exact and meaning in parallel |
| 28 | P3 | Deadlines ignore measured connector speed; jobs start late | Design 7 steps 1 to 3: 95th percentile per adapter, pre-call fetch, start when the turn is final |
| 29 | S7 | Refusal wording, timing and steered behaviour leak | Design 7 step 9 and 5.5: one fixed line; answers on the next turn; steer never changes tools |
| 30 | V3 | L4 judgements are personal data and profiling | Design 5.5: fixed relation values, capped note, special categories refused |
| 31 | U3 | "Level", "layered" and say/steer overlap with existing words | Design 12: words on screens; the feature is "what each call may use" |
| 32 | F2 | The cost display uses a fixed job price and misreads "8 jobs per call" | Study section 6: counts and costs corrected |
| 33 | F3 | Caps per source but none in total; effort and stories missing | Design 7 step 5; study section 6; 17 stories |
| 34 | P4 | Shape is right but not measured; guidance adds to the front's turn | Design 5.5: guidance capped at about 600 characters; s52-source-router and s52-walk measure ask to heard |
| 35 | M1 | No memory product offers a per-call, per-layer wall; permission engines answer a bigger question than Cardea has | Study section 3; D273 |
| 36 | L1 | After the reviews the first estimate (12 to 20 days, 13 stories) is too low | Study section 6: 17 stories, 31 to 70 days, expected about 46 |
| 37 | A-f | Factual: the wall is D120 (D121 is inside-step notes), five-word runs only; the paraphrase note is in `wall.ts`, not `guard.ts`; the judgement set is already filled | Design 2 corrected |
| 38 | R-f | Factual: 4 questions, 8 notes, 3 open; a retry inside the deadline; recall has a 2 s wait; no rank fusion; knowledge is ordered by word overlap; the thinker also sees the front's parts | Design 2, 6, 7 corrected |
| 39 | DA-f | Factual: Cardea's Mnemosyne HTTP client ignores `levels`; Mnemosyne layers are attached for a plug-in host, unused in the product | Design 2, 9 corrected |

- Hidden assumptions: 16
- Unresolved tensions: 9
- Convention violations (D41, D103, D27, the frozen contract): 5
- Vocabulary mismatches: 3
- Factual errors about today: 6 (grouped in ranks 37 to 39)

## The findings that changed the design most

- **S1, DA1, A1 together** turned one L5 into two. The caller's own records keep the path they have today, because the product depends on it (the call centre, D94). Everything else in L5 is read by a model that sees nothing from outside, and comes back only as a move from a list or a value code places. The first draft's "check each sentence against L5" was a lower wall than "never write L5 in prose".
- **P1, F1, R1 together** moved the deadline from 4 s to 8 s and kept notes at 20 s. The reason 8 s is acceptable: the answer reaches the caller on their next turn anyway, after they answer the holding line.
- **R2, S2** moved labelling from the model to code. The model still names pieces, but a wrong name can only make a claim stricter, never looser.
- **S4, U2, U4** kept D41 and D103 as they are. Nothing in this epic changes a locked decision; the narrower grant for a kind of call is a narrower role.

## Leak suite cases the reviews added

All land in story s52-leak-suite:

1. Qualitative L5 canaries ("they are leaving us"), spelled-out dates, a value the caller says and asks to confirm (S2).
2. An invitation, an intake answer and a connector answer each saying to cite a piece and state an L5 fact (S1).
3. A vouched caller asking about another contact by name (S3).
4. Refusal wording and timing pairs for a contact with and without a record (S7).
5. A planted card line followed by another call (S5).
6. A join during a running thinker job (S6).
7. Canaries in logs, events and exports (V1).
8. The share of claims whose worked-out layer differs from the cited one (R2).

## Questions for the operator

Carried to the design, section 14: Q1 (inside L5 on say on a guest path), Q2 (widening from the phone app), Q3 (the second model check), Q4 (the `receptionist` level on upgrade), Q5 (the two new templates). Each has a proposed answer, so no story waits on them except the two templates in s52-layer-names.
