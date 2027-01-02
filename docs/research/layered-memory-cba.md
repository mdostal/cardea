# Layered memory and a grant for each call: costs and benefits

Status: study for PANT-4928, 2027-01-01. It proposes decisions D268 to D273, and none of them is an operator decision yet. Nothing here is built. The design is `.pHive/epics/cardea-s52-layered-memory/docs/design-discussion.md`, and the review of the design by ten lenses is `grill-record.md` in the same folder. Facts about the market were read on 2027-01-01 from the sources listed at the end. A number from a vendor is the vendor's claim. Facts about Cardea were read in the code at `dev` 97f83c815.

## 1. The answer

1. **Keep the wall in Cardea and make it per call.** Before the first word, code writes one grant for the call. It says which layers (L0 to L5) and tools are on, and whether each layer may be said, may only steer, or is closed. What is closed is never read. This adds one record and one reader rule to what Cardea already has. Levels (D58), the persona wall and the pair fixed before the first word (D108) stay as they are.
2. **Do not buy a memory product to hold the wall.** None of the seven memory products looked at holds a wall per call and per layer. Two have no authorization at all in what they ship (section 4). A product can be a store behind an adapter, reached only with the levels the grant opens.
3. **Keep L5 away from the voice model.** Only the deep thinker reads it, and only facts the grant lets be said come back. This is the only wall that also stops paraphrase, because the guard after writing catches quotes and not other words (`packages/conversation/src/safety/guard.ts` says so).
4. **The router is code, the thinker writes.** Exact lookups come before meaning search. Search runs inside one person, one call or the open levels, never over everything. The thinker asks up to 6 sources at once (10 at most), each with its own deadline.
5. **Build it in slices**, in the order of section 7. The first three slices give the grant, the layer names and the wall for L5 with no new connector. They are worth having even if nothing else is built.

What it costs: about 12 to 20 working days over 13 stories (section 6). A call with the deep thinker asking several sources costs about the same as today's layered call, 4 to 6 cents. A `gather` answer comes in about 3.5 to 4.5 s after the question, behind a holding line, against about 2.4 s for today's thinker job. First audio and barge-in do not change.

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
| L5 | `receptionist` and `private` levels, account records | Judgement entries reach the voice model. Only the guard's quote check stands behind them. |
| Tools | One adapter per role, `none` is off | No per-call switch |
| Deep thinker, ten sources | Thinker with two sources, no tools, 20 s timeout, 8 jobs per call (D134) | No connector, no deadline per source, no label per fact, no check on what it says |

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

Cardea uses FTS5 and embeddings with RRF today. sqlite-vec with the level as partition key is the smallest step if the vectors need a real index. The study said which search is used matters little (D53), so nothing here needs to change first.

### 4.3 Permission engines

OpenFGA (Apache-2.0, SQLite in beta), SpiceDB (Apache-2.0), Cedar (Apache-2.0, a library with a WASM build for JS), Oso Cloud (hosted; it can return a SQL WHERE clause) and Permit.io (hosted, open edge checker).

They answer "may X do Y to Z" well, for many users and relations. Cardea's question per call is small: one role, one caller, at most a dozen levels and three tools. It is answered by a function over settings Cardea already has. An engine would be a second source of truth, beside D58 levels, that both sides must keep equal. **Not now.** Cedar is the one to look at again if install-defined rules grow past what a table says, because it is a library and not a service.

### 4.4 Guidance and the voice side

- **OWASP LLM08:2025** (vector and embedding weaknesses) asks for stores that know permissions, strict partitions, tagged data and a log of what was retrieved that cannot be changed. The design does each: levels as partitions, a layer tag on every piece, the grant and the sources of each note in the call's record.
- **Filter before retrieval.** OpenFGA and SpiceDB both advise it when the allowed set is small, and a batch check after retrieval when it is large. Per call, the allowed set is small.
- **Voice time.** The Pipecat primer sets 1.5 s voice to voice. A 2026 study measured each tool call adding 0.9 to 1.1 s to the listener's wait. LiveKit's async tools (Python and Node) and its "subagent delegation" pattern are the same shape as Cardea's front and thinker: answer at once, fill, put the result in later. LiveKit warns that a silence of several seconds sounds like a dropped line. So the front says a holding line, as it does today (`THINK_NOTICE`).

## 5. Options weighed

Scores are 1 (poor) to 5 (good), and the weights sum to 100. They come from the ten lenses in `grill-record.md`.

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

Known: a thinker job on `gemini-4-helium` cost $0.0067, on `gemini-4-carbon` $0.0167, and Cardea counts 8 jobs per call (`apps/receptionist/src/adapters/llm/deep.ts`). A layered talk cost $0.042 against $0.007 quick only (`docs/research/layered-talk.md`).

Assumption: a `gather` job reads at most 6 sources, 5 pieces of 600 characters each, capped at the thinker's 24,000 characters. That is about 6,000 tokens in and 600 tokens of notes out, against up to 16,000 characters of knowledge plus recall today. Assumption: connectors are local or on the operator's own machines, so they cost nothing per call.

| | Low | Expected | High |
|---|---|---|---|
| One `gather` job (helium) | $0.007 | $0.009 | $0.012 |
| Gather jobs per call | 1 | 2 | 4 |
| Change to a layered call | +$0.000 (replaces an `answer`) | +$0.005 | +$0.030 |
| Layered call | $0.042 | $0.047 | $0.072 |

For the same model, the share check and the router are code and cost nothing. The optional second model check (design, section 7) would add about $0.001 to $0.003 per note. It is left out until the leak suite asks for it.

### 6.2 Time

| | Today | With `gather` |
|---|---|---|
| First audio | 1.8 s median, 2.3 s p90 (layered study) | same; the grant is written before the call |
| Thinker answer after the question | 2.4 s median (helium) | 3.5 s to 4.5 s: source deadline 1.5 s local (3 s over the network) plus the model |
| Writing the grant | — | under 10 ms: settings and a few SQL reads, once per call |
| Share check | — | under 5 ms per note: string matching |

The `gather` wait is behind a holding line, like today's thinker. Exact lookups that are local (card, levels, account records) answer in milliseconds. It is the network connectors that set the deadline.

### 6.3 People's time

Rough working days for one agent who knows the code, not counting review:

| Slice | Days |
|---|---|
| Grant record, made before the first word, in the live view | 2 to 3 |
| Layer names over levels, templates | 1 to 2 |
| Per-call narrowing by line, invitation and desk rule | 1 to 2 |
| L5 away from the front, with the share check | 2 to 3 |
| Tools per call (calendar, booking) | 1 |
| Router and `gather` job | 2 to 3 |
| Labels per fact, in notes | 1 |
| L3 call brief with a call label | 1 to 2 |
| Rolodex read for L4 | 1 to 2 |
| Sosia and GigRadar as sources (after their branches merge) | 1 to 2 |
| Mnemosyne levels named after D58 | 0.5 to 1 |
| Leak suite per layer | 2 to 3 |
| Walk | 1 |
| **Total** | **about 12 to 20** |

## 7. The slices

The epic is `.pHive/epics/cardea-s52-layered-memory/`. The order keeps the wall first and the connectors last:

1. `s52-call-grant`: the grant is written and kept before the first word.
2. `s52-layer-names`: layers over levels, and templates per role.
3. `s52-grant-narrows`: line, invitation and desk rule narrow the grant; a third party closes it.
4. `s52-l5-behind-thinker`: L5 is never in the front's context.
5. `s52-tools-per-call`: calendar and booking are grant fields.
6. `s52-leak-suite`: runs from slice 4 on and grows with each slice.
7. `s52-fact-labels`: each sentence of a note names its layer, and the share check keeps what may be said.
8. `s52-source-router`: the router and the `gather` job.
9. `s52-call-brief`: L3 is tied to one call.
10. `s52-relationship-read`: L4 from Rolodex, steer only.
11. `s52-twin-and-check-sources`: Sosia and GigRadar, after PANT-3845 and PANT-4920.
12. `s52-mnemosyne-levels`: the key's levels are D58 level ids.
13. `s52-walk`: calls walked on each template, with a grant change in each.

## 8. Risks

| Risk | What is done about it |
|---|---|
| Paraphrase of L5 by the thinker under another label | Only the thinker reads L5. The five-word, number, name and date check runs against L5 pieces. The leak suite measures what remains. D271 says the risk is lowered, not removed. |
| A caller talks their way to more access | The grant is fixed before the first word and widened only by a signed-in operator's press or the passphrase unlock. Caller words are data (D38). |
| Prompt injection from a page, form, invitation or connector | All are data with an origin. The router is code and the thinker has no tools. A web page is fetched before the call, never during it. |
| Saying "I can't tell you that" confirms there is something | The shipped rule answers the same way whether a thing is closed or does not exist: "I don't have that here; I can take a message." The leak suite tests both. |
| Slower answers with more sources | Deadlines per source, late sources left out, at most one `gather` at a time, holding line |
| A second source of rights | No engine now (D, rejected). The grant is computed from D58 settings, never stored as rights. |
| Mnemosyne holds a wider key than the call | Cardea asks only for the grant's levels and drops the rest. A per-call key is a question for Mnemosyne, not a dependency. |
| The L4 judgement is personal data | Steer only. Kept in the install and forgotten with the person. Shown in exports. |

## 9. Proposed decisions

D268 to D273 in `docs/deep-dive/02-decisions-and-open-questions.md`, all PROPOSED:

- **D268:** a grant per call, fixed before the first word.
- **D269:** layers are names over D58 levels.
- **D270:** say, steer, closed.
- **D271:** L5 only through the thinker, and the risk that remains.
- **D272:** a router in code, exact first.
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
