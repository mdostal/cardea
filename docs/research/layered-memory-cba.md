# Layered memory and a grant for each call: costs and benefits

Status: study for PANT-4928, 2027-01-01, second version after the ten-lens review. It proposes decisions D268 to D273, and none of them is an operator decision yet. Nothing here is built. The design is `.pHive/epics/cardea-s52-layered-memory/docs/design-discussion.md`, and the review of the design by ten lenses is `grill-record.md` in the same folder. Facts about the market were read on 2027-01-01 from the sources listed at the end. A number from a vendor is the vendor's claim. Facts about Cardea were read in the code at `dev` 97f83c815.

## 1. The answer

1. **Keep the wall in Cardea and make it per call.** Before the first word, code writes one grant for the call. It says which layers (L0 to L5) and tools are on, and whether each layer may be said, may only steer, or is closed. What is closed is never read. This adds one record and one reader rule to what Cardea already has. Levels (D58), the persona wall and the pair fixed before the first word (D108) stay as they are.
2. **Do not buy a memory product to hold the wall.** None of the seven memory products looked at holds a wall per call and per layer. Two have no authorization at all in what they ship (section 4). A product can be a store behind an adapter, reached only with the levels the grant opens.
3. **Split L5 in two.** The caller's own records (the `role` level and account records) keep today's path to the voice model for a vouched or unlocked caller (D94), because the call centre depends on it. Everything else in L5 (the `receptionist` and `private` levels) is read only by a pass of the thinker that sees no text from outside, and comes back only as a move from a fixed list or a value code drops into a fixed sentence. This is the only wall that also stops paraphrase, because the companion wall (D120) catches five-word runs and not other words (`packages/conversation/src/safety/wall.ts` says so).
4. **The router is code, the thinker writes.** The person comes from the grant, never from what the caller says. Local sources are all asked at once; network connectors only on triggers. Exact and meaning search run side by side, exact hits ranked first. Each source has its own deadline and its own room. The model names the pieces each claim rests on, and code works out the claim's layer.
5. **Build it in slices**, in the order of section 7. The first five stories give the grant, the layer names, the narrowing, the widening and inside L5 behind the thinker, with no new connector. They are worth having even if nothing else is built.

What it costs: about 31 to 70 working days over 17 stories, expected about 46 (section 6). A layered call costs about 5 cents expected, against 4.2 today, and up to 14 cents in the worst case. A `gather` answer has an 8 s deadline and reaches the caller on their next turn, after they answer the holding line, as today's thinker does. First audio and barge-in do not change.

## 2. What was asked

The issue asks for memory in layers that can be turned on and off, with a hard wall for each assistant and each call:

- **L0:** manners and guardrails.
- **L1:** the role.
- **L2:** what the company says in public.
- **L3:** this call and the research before it.
- **L4:** the relationship.
- **L5:** contracts and inside data, off unless granted.
- **Tools** such as the calendar, toggled without opening L5.

A fast voice model talks while a deep thinker reads up to about ten allowed sources and checks what it may share. It asks for a large cost-benefit analysis by a swarm of about ten personas, a market comparison, and a slice plan in pHive.

## 3. What Cardea already has, and what it lacks

Read in the code on 2027-01-01. The detail is in the design, section 2.

| Asked | Today | Lacking |
|---|---|---|
| Hard wall | Levels are read in SQL before any text leaves the store. The persona wall keeps an outside persona to outside levels. | The wall is per role. Nothing opens or closes a layer for one call, except the passphrase unlock for the caller's own records (D94). |
| Per assistant | The assistant is only manner (D108). Rights belong to the role. | Nothing. This is right as it is: rights per assistant would let a costume change widen access. |
| L0 | Fixed rules, monitor, goodbye wait | Abuse without mistaking an accent: on the PANT-4925 branch for meetings, not on phone calls |
| L1 | Roles and templates | Templates for partner or vendor, inside technical and executive assistant |
| L2 | `public` level | Nothing |
| L3 | Booking brief, research findings, agenda | A label that ties them to one call. Intake answers. GigRadar check inside a call (the branch checks outgoing messages only). |
| L4 | Card, recall, graph | Rolodex cannot be read. The relationship has no "steer only" handling. |
| L5 | `role` level (the contact's own records), `receptionist` and `private` levels, account records | Account records and judgement entries reach the voice model. Only the companion wall's five-word check stands behind them. |
| Tools | One adapter per role, `none` is off | No per-call switch |
| Deep thinker, ten sources | Thinker with two sources, no tools: 4 questions, 8 note jobs, 3 open at once, a 20 s deadline with a retry inside it (D134) | No connector, no deadline per source, no label per fact, no check on what it says |

## 4. The market

### 4.1 Memory products

| Product | Licence | Runs on | TS | Wall | Delete | Fit |
|---|---|---|---|---|---|---|
| mem0 OSS 2.2.1 | Apache-2.0 | Qdrant and SQLite, or Postgres | yes | Filters by user, agent and run. Server keys are not tied to one user. Roles are paid only. | by id and by user | Store only. The study (D53) found it close to our own search. It is not shipped because of a native module. |
| Hindsight | MIT | Postgres with pgvector | client | Banks with no leak between them. Inside a bank it is a metadata filter. | document and bank | Best answers in the study (41 to 43 of 45). A lookup took 2.1 s. A bank per install could work. It holds no wall per call. |
| Zep, Graphiti | Graphiti Apache-2.0 | Neo4j and others, Python | Zep yes, Graphiti no | `group_id`. The reference servers have no authorization: any caller reads or deletes any group. | Zep deletes later, facts marked old stay | No |
| Letta | Apache-2.0 | its own server | SDK | not checked | not checked | No, it is a whole agent runtime |
| Cognee 1.6.12 | Apache-2.0 | Python, Postgres | SDK | Strongest: read, write, delete and share per dataset, for users, roles and tenants. Files split per dataset. | per dataset, needs the right | The closest model, but a Python service. Standalone Cardea (D9) does not take one. |
| Supermemory | SDKs open, engine closed | hosted; local binary capped at 10k documents | yes | A vector index per namespace, keys limited to namespaces | namespace; per memory may be soft | No, the engine is closed |
| LangGraph Store | not checked | Postgres, Redis and others, not SQLite | not checked | Namespaces, no ACL | by key | No |

What this shows: in every product the wall is a namespace, bank or dataset, fixed when the data is written. A per-call grant would need one namespace per combination of layers, or a filter Cardea writes anyway. So the grant stays in Cardea. A product can sit behind it as a store, reached with the levels the grant opens.

### 4.2 Small vector stores

- **sqlite-vec** (MIT or Apache-2.0, not yet 1.0). Partition keys filter before the nearest-neighbour search, with up to four keys. It fits Cardea's one SQLite file per receptionist. A level id as a partition key makes "what is closed is never read" true inside the search itself.
- **LanceDB** (Apache-2.0) runs in-process with vector, word and mixed search and SQL filters.
- **Qdrant** has a required tenant filter since 1.21. Its keys are per collection, not per row.
- **pgvector** with Postgres row security is deny by default, but owners and superusers skip it. It is not for a standalone install.

Cardea uses FTS5 and embeddings today, with word hits listed first and vector hits after, not rank fusion. sqlite-vec with the level as partition key is the smallest step if the vectors need a real index. The study said which search is used matters little (D53), so nothing here needs to change first.

### 4.3 Permission engines

OpenFGA (Apache-2.0, SQLite in beta), SpiceDB (Apache-2.0), Cedar (Apache-2.0, a library with a WASM build for JS), Oso Cloud (hosted; it can return a SQL WHERE clause) and Permit.io (hosted, open edge checker).

They answer "may X do Y to Z" well, for many users and relations. Cardea's question per call is small: one role, one caller, at most a dozen levels and three tools. It is answered by a function over settings Cardea already has. An engine would be a second source of truth, beside D58 levels, that both sides must keep equal. **Not now.** Cedar is the one to look at again if install-defined rules grow past what a table says, because it is a library and not a service.

### 4.4 Guidance and the voice side

- **OWASP LLM08:2025** (vector and embedding weaknesses) asks for stores that know permissions, strict partitions, tagged data and a log of what was retrieved that cannot be changed. The design does each: levels as partitions, a layer tag on every piece, the grant and the sources of each note in the call's record.
- **Filter before retrieval.** OpenFGA and SpiceDB both advise it when the allowed set is small, and a batch check after retrieval when it is large. Per call, the allowed set is small.
- **Voice time.** The Pipecat primer sets 1.5 s voice to voice. A 2026 study measured each tool call adding 0.9 to 1.1 s to the listener's wait. LiveKit's async tools (Python and Node) and its "subagent delegation" pattern are the same shape as Cardea's front and thinker: answer at once, fill, put the result in later. LiveKit warns that a silence of several seconds sounds like a dropped line. So the front says a holding line, as it does today (`THINK_NOTICE`).

## 5. Options weighed

Scores are 1 (poor) to 5 (good), and the weights sum to 100. They come from the ten lenses in `grill-record.md`. They were set on the first draft. The reviews lowered C's cost score in practice (effort rose from about 16 to about 46 days) and raised its wall score (the inside pass); the net does not move C below 4, and no other option comes near it.

| Criterion | Weight | A. Leave as is | B. Layers as names only | C. Grant per call in Cardea (chosen) | D. Grant in an engine (OpenFGA or Cedar) | E. Wall held by a memory product |
|---|---|---|---|---|---|---|
| Hard wall, also against paraphrase | 25 | 2 | 2 | 4 | 4 | 2 |
| Per-call control the operator can see | 15 | 1 | 2 | 5 | 5 | 2 |
| Standalone, nothing to install (D9) | 15 | 5 | 5 | 5 | 3 | 1 |
| Voice time unchanged | 10 | 5 | 5 | 4 | 4 | 3 |
| Cost to build and keep | 10 | 5 | 4 | 3 | 2 | 2 |
| Reuses D58, D108, D134 | 10 | 5 | 5 | 5 | 3 | 2 |
| One source of truth for rights | 10 | 4 | 4 | 5 | 2 | 2 |
| Answer quality from more sources | 5 | 2 | 2 | 4 | 4 | 4 |
| **Weighted** | 100 | **3.40** | **3.45** | **4.40** | **3.50** | **2.05** |

- **A** keeps a wall that is soft for judgement entries and has no per-call grant.
- **B** gives the operator names but the same wall.
- **D** holds the same grant in a second store, with a service or a WASM module and a sync. It wins nothing at Cardea's size.
- **E** puts the wall where the market does not hold it.

## 6. Costs

### 6.1 Money per call

Known: a thinker job on `gemini-4-helium` cost $0.0067, on `gemini-4-carbon` $0.0167, and the cost display counts 8 jobs a call (`apps/receptionist/src/adapters/llm/deep.ts`). A layered talk cost $0.042 against $0.007 quick only (`docs/research/layered-talk.md`).

Assumption: a fan-out job reads at most 20,000 characters (design, section 7 step 5), about 5,000 tokens in, and writes up to 4 claims; the inside pass reads only inside L5 and writes a move. Assumption: connectors are local or on the operator's own machines, so they cost nothing per call. These are estimates worked out from the figures above, not measurements; s52-walk records the real cost.

| | Low | Expected | High |
|---|---|---|---|
| Change to a layered call (helium) | +$0.000 (fan-out replaces today's reads) | +$0.008 | +$0.10 (every note with the inside pass, late jobs paid) |
| Layered call (helium) | $0.042 | about $0.050 | about $0.14 |
| Layered call with `gemini-4-carbon` as thinker | — | about $0.11 | — |

The share check and the router are code and cost nothing. The optional second model check (design, section 7) would add about $0.004 a note and 0.3 to 0.6 s; it is left out until the leak suite asks for it. A connector run on its own host costs $0 to $20 a month. At 300 calls a month the expected extra is about $2.50.

### 6.2 Time

| | Today | With the fan-out |
|---|---|---|
| First audio | 1.8 s median, 2.3 s p90 (layered study) | same; the grant is written before the call |
| Thinker answer | 2.4 s median job (helium), reaching the caller on their next turn | job deadline 8 s, at least 5 s for the model; sources 1.2 s local and 2 s over the network inside it; still reaching the caller on their next turn, 3 to 8 s after the holding line |
| Notes (`prepare`) | 20 s deadline | same |
| Writing the grant | — | under 10 ms: settings and a few SQL reads, once per call |
| Share check | — | under 5 ms per note: string and set matching |

Jobs start when the caller's turn is final, beside the front's own model call, instead of after the front's reply leaves (1.2 to 1.5 s earlier than today). Sources that do not depend on the question are fetched before the first word. What to measure is the time from the ask to the caller hearing the answer, not the job's own time (s52-source-router, s52-walk).

### 6.3 People's time

Rough working days for one agent who knows the code, not counting review. The FinOps lens put the expected total at about 46.

| Story | Days |
|---|---|
| s52-call-grant | 2 to 4 |
| s52-layer-names | 2 to 4 |
| s52-grant-narrows | 1.5 to 4 |
| s52-grant-widen | 1.5 to 4 |
| s52-l5-behind-thinker | 3 to 6 |
| s52-tools-per-call | 1 to 2 |
| s52-leak-suite | 3 to 6 |
| s52-fact-labels | 3 to 6 |
| s52-inside-pass | 3 to 6 |
| s52-source-router | 3 to 6 |
| s52-call-brief | 1 to 3 |
| s52-relationship-read | 2 to 4 |
| s52-twin-and-check-sources | 2 to 4 |
| s52-mnemosyne-levels | 0.5 to 3 |
| s52-erase-and-export | 0.5 to 3 |
| s52-etiquette-on-calls | 1 to 3 |
| s52-walk | 1 to 2 |
| **Total** | **about 31 to 70, expected about 46** |

## 7. The slices

The epic is `.pHive/epics/cardea-s52-layered-memory/`, in four tracks: W (the wall), T (the thinker), S (sources) and P (people and manners). The critical path is call-grant → layer-names → l5-behind-thinker → fact-labels → inside-pass → source-router → walk.

1. `s52-call-grant`: one grant, written before the first word and kept on the call row.
2. `s52-layer-names`: layers over levels, a table per template, an upgrade that changes nothing.
3. `s52-grant-narrows`: assurance and joiners narrow the grant; a joiner who is not vouched collapses it.
4. `s52-grant-widen`: the operator widens one call with a confirmed press.
5. `s52-l5-behind-thinker`: inside L5 never in the front's context; own records keep their path.
6. `s52-tools-per-call`: calendar and booking switched per call.
7. `s52-leak-suite`: per layer, grant, path and template; grows with each story.
8. `s52-fact-labels`: pieces keep their layer; code works out each claim's layer.
9. `s52-inside-pass`: inside L5 read by a pass of its own, back as a move or a fixed sentence.
10. `s52-source-router`: the fan-out stage for answers and notes, with a deadline and room per source.
11. `s52-call-brief`: what belongs to this call, fetched before the first word.
12. `s52-relationship-read`: L4 steers only from lines the operator wrote.
13. `s52-twin-and-check-sources`: Sosia and GigRadar, after PANT-3845 and PANT-4920.
14. `s52-mnemosyne-levels`: a wrapper that asks for the grant's levels and checks each item.
15. `s52-erase-and-export`: forget and export reach the grant logs and every read connector.
16. `s52-etiquette-on-calls`: abuse without mistaking an accent, and the inside-call breather, on phone calls (after PANT-4925).
17. `s52-walk`: every template walked with a grant changed, and the layered talk measured again.

## 8. Risks

| Risk | What is done about it |
|---|---|
| Paraphrase of L5 by the thinker under another label | Inside L5 is read only by a pass that sees nothing from outside and returns a move or a value code places. Claims from the outside pass take the strictest layer of the pieces they cite or match, and a value check drops any L5 value with no minimum length. The leak suite measures what remains. D271 says the risk is lowered, not removed. |
| A caller talks their way to more access | The grant is fixed before the first word and widened only by a signed-in operator's confirmed press with a fresh sign-in, or the passphrase unlock. The person and the keys come from the grant. Caller words are data (D38). |
| Prompt injection from a page, form, invitation or connector | All are data with an origin. The router is code and the thinker has no tools. A web page is fetched before the call, never during it. |
| Saying "I can't tell you that" confirms there is something | The shipped rule answers the same way whether a thing is closed or does not exist: "I don't have that here; I can take a message." The leak suite tests both. |
| Slower answers with more sources | Deadlines and room per source, late sources left out and named, at most one `gather` at a time, holding line, answer on the next turn |
| A second source of rights | No engine now (D, rejected). The grant is computed from D58 settings, never stored as rights. |
| Mnemosyne holds a wider key than the call | Cardea asks only for the grant's levels and drops the rest. A per-call key is a question for Mnemosyne, not a dependency. |
| The L4 judgement is personal data | Steer only, from operator-written lines, fixed relation values and a capped note, special categories refused. Forgotten with the person and shown in exports. |

## 9. Proposed decisions

D268 to D273 in `docs/deep-dive/02-decisions-and-open-questions.md`, all PROPOSED:

- **D268:** a grant per call, fixed before the first word, that only narrows and widens only by a confirmed press.
- **D269:** layers are names over D58 levels; L4 has no level; L5 is split into own and inside.
- **D270:** say, steer, closed.
- **D271:** inside L5 only through an isolated thinker pass, and the risk that remains.
- **D272:** a router in code, local sources in parallel, exact ranked first, the person from the grant.
- **D273:** no permission engine and no memory product as the wall.

## Sources

Read 2027-01-01. Vendor numbers are vendor claims.

- mem0: https://docs.mem0.ai/open-source/overview, https://docs.mem0.ai/core-concepts/memory-operations/delete, https://mem0.ai/pricing
- Hindsight: https://github.com/vectorize-io/hindsight, https://docs.hindsight.ai/api-reference/delete-document
- Graphiti and Zep: https://github.com/getzep/graphiti, https://help.getzep.com/deleting-data-from-the-graph, https://getzep.com/pricing
- Letta: https://github.com/letta-ai/letta
- Cognee: https://github.com/topoteretes/cognee, https://docs.cognee.ai/core-concepts/multi-user-mode/permissions-system/overview
- Supermemory: https://supermemory.ai/pricing, https://supermemory.ai/docs/concepts/container-tags
- LangGraph: https://docs.langchain.com/oss/python/langgraph/stores.md
- sqlite-vec: https://github.com/asg017/sqlite-vec, https://alexgarcia.xyz/sqlite-vec/features/vec0.html
- LanceDB: https://github.com/lancedb/lancedb
- Qdrant: https://qdrant.tech/documentation/guides/multiple-partitions/, https://qdrant.tech/documentation/guides/security/
- pgvector and row security: https://github.com/pgvector/pgvector, https://www.postgresql.org/docs/current/ddl-rowsecurity.html
- OpenFGA: https://github.com/openfga/openfga, https://openfga.dev/docs/interacting/search-with-permissions
- SpiceDB: https://github.com/authzed/spicedb, https://authzed.com/docs/spicedb/concepts/querying-data
- Cedar: https://github.com/cedar-policy/cedar
- Oso: https://www.osohq.com/docs/develop/enforce/list-filtering
- Permit.io: https://docs.permit.io/concepts/pdp/overview
- OWASP LLM08:2025: https://genai.owasp.org/llmrisk/llm082025-vector-and-embedding-weaknesses/
- Voice latency: https://voiceaiandvoiceagents.com/, https://docs.livekit.io/agents/logic/tools/async/, https://docs.livekit.io/agents/logic/patterns/subagent-delegation/, https://arxiv.org/abs/2611.19118v1
