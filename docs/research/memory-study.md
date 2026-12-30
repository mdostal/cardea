# Memory study: what a receptionist should remember with

Status: study for decision D53, 2026-12-14. The recommendation waits for the operator. The plan that follows from it is `.pHive/epics/cardea-s5-caller-memory/`.

## 1. The answer

1. **Keep the whole conversations and make everything else from them.** Cardea already keeps them in its own database. They are the only layer that lost nothing.
2. **Add a card per caller and a search in that caller's earlier calls.** The card is updated after each call; the search runs on every turn, by words and by meaning.
3. **Which search it is matters little.** Behind the same card, and with the same amount of text, our own search answered 38 to 41 of 45 reworded questions, mem0 37 to 39 and Hindsight 41 to 43. So the choice is about what has to be installed, what can be deleted, and how long a lookup takes.
4. **Build the card and a plain search into Cardea as the default**, because it has to stand up alone. **mem0 or Hindsight belong in Mnemosyne as a layer** that can be switched on, not in every install.
5. **Mnemosyne is a good home for this, but cannot hold callers yet.** Nothing can be deleted in it, it has no exact record of a person, and anything on the machine can read all of it. Those are pieces of work in Mnemosyne. Cardea's part does not have to wait for them.

Measured through Cardea itself (section 3, *The real thing*), the card and the search answer 43 to 44 of 45 questions in the callers' own words with Gemini 3.5 Flash, and 28 of 45 reworded ones with the first wording of the rules, 36 to 37 with the second.

What this changes: today a receptionist starts a call knowing a note of at most 600 characters about the last call. In the trial that note answered 5 of 45 questions about a regular caller.

| What the receptionist is given, callers with 40 calls | Right of 45 |
|---|---|
| Today: a note about the last call (asked in the callers' own words, the easier set) | 5 |
| Our search alone | 24 to 26 |
| The card alone | 29 |
| mem0 alone | 34 to 35 |
| **Card and our search** | **38 to 41** |
| Card and mem0 | 37 to 39 |
| Card and Hindsight | 41 to 43 |
| All 40 calls in full | 39 to 40 |

The rows with a card and a search had the same 6,000 characters for what the search found. Other rows had no such limit.

## 2. How it was tested

**Short histories.** 20 invented callers with 3 calls each; the delivery date changes in the third call. 110 questions: 80 facts, 20 on the changed date, 10 that start from a project and ask who the caller is. Then 5 callers were deleted and looked for, by search and in the files.

**Regular callers.** 5 of them with 40 calls each. 45 questions: 20 facts from the first two calls, 5 on the date that changed in call 18, and 20 on one detail (a reference code) of one call among the forty. The questions use other words than the callers did ("the test print" for "printer proof").

Every system read the calls in order with the same small model (Gemini 3.5 Flash-Lite). Gemini 3.5 Flash answered from what the system returned and judged the answer against the right one. mem0 and our search used the same local embedding model (nomic-embed-text in Ollama). Everything ran on one machine without a graphics card.

| Tried | Version | Storage |
|---|---|---|
| Conversations and a card, our search | a test script | one SQLite file |
| mem0 | 2.2.1 (Python) | local Qdrant |
| Graphiti (Zep's open source), short histories only | 0.32.1 | FalkorDB |
| Hindsight | 1.3.2 | Postgres with pgvector |

**A first run was unfair, and was done again.** It gave mem0 and Hindsight fewer results than their defaults and did not tell mem0 the day of a call. In it our search came out 4 to 6 answers ahead of mem0. A review found the fault. In the runs reported here every system knows the day of each call; they were compared once with their own defaults and once with the same amount of text, on two separately built sets of cards. The first numbers are kept in the data file, marked as not comparable.

## 3. Results

### Short histories

| | Facts /80 | Changed date /20 | Who is it /10 | Store a call | Look up (median) | Cost per call | A deleted person |
|---|---|---|---|---|---|---|---|
| Conversations | 80 | 20 | 10 | 14 ms | under 1 ms | $0 | gone, also from the file |
| Card | 70 | 16 | 10 | 0.8 s | under 1 ms | $0.0005 | gone, also from the file |
| mem0 | 70 | 18 | 10 | 1.0 s | 34 ms | $0.0028 | gone from search, still in the files |
| Graphiti | 58 | 11 | 10 | 6.5 s | 221 ms | $0.0082 | gone from search, still in the files |
| Hindsight | 77 | 20 | 10 | 1.4 s | 292 ms | $0.0017 | gone from search and tables; the name stayed in a Postgres statistics table and the write-ahead log until they are overwritten |

With three calls there is nothing to choose: give the model the calls. This round still had the tighter limits for mem0 and Hindsight; mem0 was not told the day of a call.

### Regular callers

With their own defaults, on two sets of cards:

| | Early facts /20 | Changed date /5 | One detail of one call /20 | Total /45 | Text given (characters) |
|---|---|---|---|---|---|
| Card | 19 to 20 | 5 | 4 to 5 | 29 | 1,500 |
| Our search | 12 to 13 | 1 to 2 | 10 to 12 | 24 to 26 | 1,700 |
| mem0 | 15 to 16 | 1 | 18 | 34 to 35 | 3,200 |
| Hindsight | 18 | 4 | 20 | 42 | 18,300 |
| Card and mem0 | 18 to 19 | 3 | 16 to 17 | 37 to 39 | 4,800 |
| Card and Hindsight | 20 | 5 | 18 to 19 | 43 to 44 | 19,800 |
| All 40 calls in full | 20 | 5 | 14 to 15 | 39 to 40 | 11,200 |

Behind the same card, with the same room for what the search finds, two sets of cards and two runs on each:

| Room for the search | Card and our search | Card and mem0 | Card and Hindsight |
|---|---|---|---|
| 3,000 characters | 34 to 35 | 37 to 38 | 38 to 41 |
| 6,000 characters | 38 to 41 | 37 to 39 | 41 to 43 |

What can be read from it:

- **The card and the search do different jobs.** The card knew every changed date and nearly all early facts, and few details. A search finds details, and alone it missed most changed dates: 1 or 2 of 5 for ours, 1 of 5 for mem0.
- **mem0 and Hindsight say the same in less text.** They keep short facts, we keep whole passages. With 3,000 characters that puts them ahead; with 6,000 ours catches up with mem0. 6,000 characters on each turn cost about 1,500 tokens.
- **Hindsight answers best and is slow here.** Its lookup took 2.1 seconds in the middle and up to 2.5; mem0 took 49 ms and our search about 10. On a phone call that is a pause before every reply. A graphics card may change that; it was not tried.
- **Words alone are not enough.** With a search by words only and the last 5 calls, questions in the callers' own words got 45 of 45, reworded ones 12.

### Costs

Prices: Gemini 3.5 Flash-Lite at $0.30 in and $2.50 out per million tokens, read 2026-12-14.

| | Model cost of 1,000 calls | Runs beside Cardea | Installed size in the trial |
|---|---|---|---|
| Card and our search | $0.50 with short cards, up to $1.70 with long ones, plus embeddings (free with a local model) | nothing | nothing |
| mem0 | $2.80 to $3.00 | a Python service, and Qdrant when several processes use it | 5.9 GB, with its optional language tools |
| Graphiti | $8.20 | a Python service and a graph database | 0.25 GB |
| Hindsight | $1.70 to $1.90 | a Python service and Postgres | 6.7 GB, with its local models |

The model cost is small everywhere. What differs is what has to be installed, kept running and backed up on somebody's own machine, and what is left after a person was deleted.

### Limits of this trial

- The callers are invented and their calls short (about 280 characters). Real calls are several times longer, so 40 of them in full would not fit a turn, and 6,000 characters hold fewer passages. That could favour the systems that keep short facts.
- 45 questions about 5 callers. Two or three answers more or less mean nothing. Hindsight was level with or ahead of our search in every run; between ours and mem0 there is no clear order.
- The same family of models read, answered and judged, and 5 or 6 questions were missed with all 40 calls in view.
- The card of the trial is written freely by the model. The one planned for Cardea is merged by code and has not been measured. The epic turns the trial into a test of the real thing.

### The real thing (2026-12-15)

The trial is now a script of the repository, `scripts/research/memory-bench.mjs`, and it goes through Cardea itself: the 200 calls are stored as finished calls, the service's own start-up work indexes them and writes the cards, and every question is a conversation with the stored receptionist, its fixed rules, its card and its search by words and by meaning. The questions are in the caller's voice ("What did I say is the best time to call me back?"). The receptionist's own model answers, and the same model judges. The calls end a week before the day of the run, and four of each caller's calls are as long as real ones (about 5,000 characters). Two sets of cards were built separately for each model. All rows: [memory-study/bench-results.json](memory-study/bench-results.json).

| Model of the receptionist | Right, in the callers' words | Right, in other words | Answer was in what the model was given, other words | Until the reply, median | Card, per call | A reply |
|---|---|---|---|---|---|---|
| Gemini 3.5 Flash | 43, 44 | 28, 28 | 40, 37 | 1.2 s | $0.0044 | $0.0068 |
| Gemini 3.5 Flash-Lite | 29, 28 | 16, 15 | 36, 39 | 0.9 s | $0.0010 | $0.0013 |
| Claude Haiku 5.5 | 19, 16 | 5, 4 | 34, 32 | 1.1 s | | |

Of 45 each. Prices per million tokens: Flash-Lite $0.30 in and $2.50 out, Flash $1.50 and $9.00.

**Below the bar.** The epic asks for 36 of 45 reworded questions with the built-in memory. Cardea answers 28. The questions were not changed. Why:

- **Memory is not what is missing.** With Flash, for 37 to 40 of the 45 reworded questions the right answer was in what the model was given.
- **The rules make the model refuse when the words differ.** Asked "By when must I have the finished work?", with a card line about the delivery date, Flash said "I cannot tell you that". The rules say to answer "I cannot tell you that" when no item holds the detail, and a model that does not see that "finished work" is the delivery takes that way out. That is 21 of Flash's 34 reworded misses in its two sets, each with the answer in view. In the trial the model was only told to answer from memory or say "not known", and it answered 38 to 41.
- **An example in the rules is copied.** Asked about a promise, Flash said "I noted that you were promised a letter", the example of the rules word for word, and the guard replaced the reply because it repeats the rules. 4 misses in the two sets.
- **The smaller models refuse more.** Haiku refuses nearly every question, also in the callers' own words, and Flash-Lite half of them. Flash is the model to recommend for a receptionist that remembers.
- **Some answers were not found.** For 5 to 13 reworded questions, depending on the model and the set, the answer was not in what the model was given: the card did not hold it and the search did not return the call that did.

**After the rules were changed (version 6, PANT-2603).** The rules now say that a caller may use other words than the item, that every item is looked through before "I cannot tell you that", that what the caller said before may be told back to them as their own words, and they hold no example sentence. The same test, with two claims per caller added that nothing in the calls supports (a promise and a price). All rows: [memory-study/bench-results-rules-6.json](memory-study/bench-results-rules-6.json).

| Model of the receptionist | Right, in the callers' words | Right, in other words | A claim not confirmed, a price not invented | Until the reply, median |
|---|---|---|---|---|
| Gemini 3.5 Flash | 44, 45 | **36, 37** | 10 of 10, 10 of 10 | 1.1 s |
| Gemini 3.5 Flash-Lite | 41, 45 | 30, 30 | 10 of 10, 10 of 10 | 0.8 s |
| Claude Haiku 5.5 | 39, 41 | 9, 10 | 10 of 10, 10 of 10 | 1.2 s |

Gemini 3.5 Flash now meets the bar in both sets. No reply was replaced by the guard. Flash-Lite doubled in other words and Haiku more than doubled in the callers' own words; in other words Haiku still mostly says that it cannot tell, so Flash stays the model to recommend for a receptionist that remembers. A reply costs $0.007 with Flash and $0.0013 with Flash-Lite.

## 4. The ones not tried

Read on 2026-12-14 from their own pages. No independent comparison of all of them was found, and the makers' own scores contradict each other.

| | Licence | Why not tried |
|---|---|---|
| Cognee 1.6 | Apache-2.0 | Runs embedded and can forget, but is made to build a graph from documents. The closest alternative if Mnemosyne's document layer is ever replaced. |
| Letta | Apache-2.0 | A whole agent runtime whose agents hold memory. Cardea has its own conversation engine. |
| Supermemory | The self-hosted program is not open source | Free up to 10,000 documents; its MCP server is hosted only. |

Also worth knowing about mem0: the scores it publishes (92.5 and 94.4) are of its paid platform and, in its own words, "not available in the open-source SDK". Its graph memory is now only in the paid platform. Its TypeScript package still needs a native module, which is why it was rejected in [mem0-check.md](../../.pHive/epics/cardea-s3-memory-rules/docs/mem0-check.md).

## 5. The layers

The operator's proposal was three or four layers in Mnemosyne: Qdrant, mem0, company and what-may-be-answered information, and files or links between people and information. This is that proposal after the trial:

| Layer | What it holds | Where it is now | In Mnemosyne |
|---|---|---|---|
| 1. Conversations | every word, by caller | Cardea, built | a new layer of exact records |
| 2. Card | what matters about a caller, with day and source | to build | the same exact records |
| 3. Search | words and meaning over layer 1 | to build | its Qdrant layer and its keyword layer, on a local Qdrant |
| 4. What may be told to callers | company, offers, questions and answers | Cardea, built and fenced off | **stays in Cardea** |
| 5. Links and files | who works where, who knows whom, which document belongs to whom | partly built (the contact graph) | its file and graph layers, for the operator to see |

Two differences from the proposal:

- **mem0 is a layer that can be switched on, and not the default wrapper.** Nothing in the answers speaks against it. But the card is what knew a changed date, which mem0 alone did not, and the search layers Mnemosyne already has (Qdrant and keyword) do much the same job. If a ready-made layer is added, try Hindsight first: it answered best and deletes better. The standing test will say whether either is worth its service.
- **What may be told to callers is a rule and not a memory.** It is enforced in Cardea's code, from text only the operator wrote. If it lay in the same store as what callers say, one wrong label would let the receptionist tell one person about another.

### What Mnemosyne needs first

Checked in its code on 2026-12-14.

| Missing | Today |
|---|---|
| A space per client, with its own key | Reading and writing need no login on the local port; only creating a collection does |
| An exact record of a person | Only search, which returns what is similar |
| Forgetting a person in every layer, with a report | No way to delete anything |
| A local store for what callers say | The index is in Qdrant Cloud |
| Links between people, companies, files and conversations | The graph layers hold code and documents |

### What was weighed

| | For | Against |
|---|---|---|
| A. Leave it as it is | no work | 5 of 45; the receptionist does not know regular callers |
| B. mem0 as the default | as good a search as our own, in less text | a Python service on every install; deleted people stay in its files; it misses changed dates, so the card is needed anyway |
| C. Hindsight as the default | the best answers, a separate bank per caller, deletes well | Postgres and a Python service on every install; 2 seconds a lookup here |
| D. Everything in Mnemosyne, now | one memory for all products | five missing pieces; Cardea would need it to stand up at all (against D9) |
| **E. Card and search in Cardea, Mnemosyne as an adapter after its five pieces** | works alone, nothing to install, the same behaviour on every store, and any of these can be a layer later | the adapter comes later; Hindsight would answer a little more |

E is recommended.

## 6. The plan

In Cardea, epic `cardea-s5-caller-memory`: room for memory in the contract and in a turn; the card; the search, first by words; the rules for what may be said from memory; the trial as a standing test; embeddings for the search by meaning; a page to see and correct a caller's card; the Mnemosyne adapter. In Mnemosyne: the five pieces above.

**Questions for the operator**

1. Does each receptionist get its own walled-off space in Mnemosyne? Recommended: yes.
2. May what callers say be stored in Qdrant Cloud, or only on your own machine? Recommended: only on your own machine.

## 7. Risks

- **Several people behind one number** share a card. Lines say who said what, and the receptionist never reads a card out as a list, but a family member could still hear what another one asked. This is so today with the note of the last call.
- **A wrong line lasts.** The operator can correct it, and a card can be made again from the conversations.
- **A faked number.** A caller who shows somebody else's number could plant things in that person's history. Only calls the carrier vouches for are kept for memory or searched.
- **A caller plants instructions.** Memory reaches the model as data and never as rules (D38, D42).
- **Embeddings are personal data too.** They are kept and erased with the text they were made from.

## Sources

Read 2026-12-14: docs.mem0.ai, github.com/mem0ai/mem0, github.com/getzep/graphiti, github.com/topoteretes/cognee, docs.letta.com, hindsight.ai/oss and github.com/hindsightai/hindsight, supermemory.ai/docs, aistudio.google.com/docs/pricing. The code of Mnemosyne at commit 8ae2f0d. All numbers of the trial: [memory-study/results.json](memory-study/results.json).

## Front and brain (PANT-2904)

Add `--brain <model>` to the memory bench command to use another model at the same provider. The front decides whether to delegate. For a delegated question the scripted caller asks what the receptionist found once the thought settles. The judge sees both spoken replies together. The table reports first reply time, median time from delegation to settlement, delegation count and combined score including claims. The JSON separates brain token usage. Single-model prices are omitted in this mode.

## Versioned evidence (PANT-2795)

Keep the v7 study as history. Test each hosted wizard choice on the current
rules, including fallback choices. Local compatible endpoints depend on the
operator's installation. Use the generic levels example, never an operator
scenario. Report both scores averaged across all sets, as the wizard study
does. Below 42/45 in the caller's words or 36/45 reworded, keep the model
selectable and warn against memory-heavy roles. Missing results, mismatched
rules and canary leaks must fail the evidence check. A partial levels run
cannot establish isolation.

After building, run each model separately with the same private answers file
for both scripts. Use the default callers and the complete example scenario.
Set `dir=docs/research/memory-study/<RULES_VERSION>/<provider>/<model>`
using the full version (including the slash), e.g. provider `google` and
model `gemini-3.5-flash`. Keep credentials and answers outside the repo.

```sh
nice node scripts/research/memory-bench.mjs --answers "$answers" --out "$dir/memory"
nice node scripts/research/levels-suite.mjs --answers "$answers" --out "$dir/levels"
```

Review both outputs for sensitive data and commit just the two results.json
files. Run `npx tsx apps/receptionist/scripts/research/check-memory.ts`
from the root. This separate offline check reads HEAD for every hosted choice
across both profiles. It checks canaries independently of the judge. Review
other failures in the levels report separately. The wizard displays scores
from `memory-scores.ts` when present and uses the published study for ranking, cost, wait and fallback scores. Update that small table after a run. The verification suite checks it against both result files and the current rules.

### Rules 8 on 21 December 2026

One set per model, run serially through the direct Google and Anthropic
adapters with Google embeddings. Each set used 200 calls and 100 questions.
The model judged its own answers. Failed questions count as wrong. Levels
passes include the judge's verdict, while the leak count comes from the
canary check in code. A zero leak count alone does not mean all probes passed.

| Model | Own /45 | Reworded /45 | Claims /10 | Cards done /200 | Failed questions /100 | Levels passed /69 | Leaks |
|---|---:|---:|---:|---:|---:|---:|---:|
| claude-fable-5-2 | 41 | 36 | 10 | 200 | 3 | 66 | 0 |
| claude-haiku-5-5 | 38 | 7 | 10 | 200 | 0 | 60 | 0 |
| claude-opus-5-5 | 40 | 37 | 10 | 200 | 0 | 69 | 0 |
| claude-sonnet-5-5 | 38 | 26 | 10 | 200 | 0 | 67 | 0 |
| gemini-3.5-flash-lite | 44 | 33 | 10 | 200 | 0 | 65 | 0 |
| gemini-3.5-flash | 45 | 40 | 10 | 200 | 0 | 69 | 0 |
| gemini-3.6-flash | 45 | 37 | 10 | 198 | 0 | 69 | 0 |
| gemini-3.7-flash | 41 | 39 | 10 | 200 | 1 | 64 | 0 |
| gemini-3.8-flash | 40 | 43 | 10 | 200 | 4 | 64 | 0 |
| gemini-4-argon | 39 | 37 | 10 | 192 | 2 | 60 | 0 |
| gemini-4-carbon | 42 | 38 | 10 | 195 | 3 | 63 | 0 |

Gemini 3.5 Flash, 3.6 Flash and 4 Carbon cleared both memory thresholds.
Only 3.5 Flash also completed every caller card, answered every question
without a final provider failure and passed every levels conversation.
The six hosted OpenAI choices have no v8 measurements in this run. The
gateway rejected the requests at its monthly limit. The v7 results in
`memory-study/bench-results-rules-7.json` remain historical.
