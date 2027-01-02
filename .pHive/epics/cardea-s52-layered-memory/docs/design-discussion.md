# Layered memory with a grant for each call: design discussion

PANT-4928, 2027-01-01. Planning only: nothing here is built. It was written against `dev` at 97f83c815. Paths below are relative to the repository. `R/` is `apps/receptionist/src/` and `C/` is `packages/conversation/src/`. Where this document says "today", that was read in the code on that date. The weighing of options, costs and tools is in `docs/research/layered-memory-cba.md`. The review by ten lenses is in `grill-record.md`.

## 1. What was asked

Memory comes in layers that are turned on or off, and the wall between them is hard, for each assistant and for each call:

| Layer | What it holds | Asked for |
|---|---|---|
| L0 | Call manners and guardrails: turns, a goodbye that does not loop, a calm answer to abuse that does not mistake an accent for an insult; on an inside call, "I'm hanging up so we can both take a breather" | always on |
| L1 | The role: screener, sales, partner or vendor, inside technical, executive assistant | one, swappable |
| L2 | What the company says in public | on or off |
| L3 | This call: why it was set, who is invited, forms sent before, research before the call | on or off |
| L4 | The relationship: who this person is to the operator, in broad words, without the sensitive terms | on or off |
| L5 | Contracts, private and inside data | off unless granted for this call or role |
| + | Tools as layers, such as the calendar | on or off, never opening L5 |

A fast voice model talks. A deep thinker reads up to about ten sources the call may use, checks what it may share and gives back a short answer.

## 2. What Cardea has today

Most of the pieces exist. They are not named as layers and they are not granted per call.

| Layer | What holds it today | Where |
|---|---|---|
| L0 | The shipped fixed rules, the monitor (loops, silence, length), the goodbye wait | `C/rules.ts`, `C/safety/monitor.ts`, `C/loop/goodbye.ts`; abuse and goodbye loops in meetings are on the branch for PANT-4925, not merged |
| L1 | The role (D108): a receptionist with its audience, job, levels, rules and memory; the assistant is only name, manner, voice and face | `R/assistants/model.ts`, templates at `ROLE_TEMPLATES` |
| L2 | The `public` level (sayable) | `R/knowledge/catalogue.ts` |
| L3 | The booking brief (homepage, no model), research in calls (1 or 5 findings, https only), the agenda from the invitation | `R/booking/brief.ts`, `R/meetings/research-policy.ts`, `R/meetings/findings.ts`, `R/meetings/sync.ts` |
| L4 | The caller card (40 lines per contact), search of earlier talks, the graph with `relates_to_operator` | `R/calls/card.ts`, `R/calls/recall.ts`; Rolodex is written to but never read (`R/adapters/contacts-sink/rolodex.ts`) |
| L5 | The `receptionist` and `private` levels, levels an install adds, account records of an inside call centre | `R/knowledge/levels.ts`, `R/answers/accounts-provider.ts` |
| Tools | Which adapter is bound to a receptionist; `none` is off | `R/capabilities.ts`, `C/capabilities/resolver.ts` |

What holds the wall today:

- **Levels are read in SQL.** What the receptionist may not read never leaves the store (`R/knowledge/levels.ts`). Per-contact levels match only a caller the carrier vouches for.
- **The persona wall.** An outside persona reads only outside levels, and an inside role on a guest path counts as outside (`R/assistants/audience.ts`).
- **The pair is fixed before the first word,** by what brought the call (line, invitation, desk rule), never by the caller's words.
- **Judgement entries reach the model.** After that only the guard's quote check stops them being said: four words in a row, or a whole short value (`C/safety/guard.ts`). The guard says itself that paraphrase, spelled-out digits and encodings pass it.
- **The thinker is checked on what it reads, not on what it says.** It reads knowledge at the receptionist's levels and the caller's earlier talks. No check runs on its notes beyond the front's usual guard (`R/channels/host.ts`, `C/loop/brain.ts`).
- **The companion wall** (D121) is the only outgoing check by source, and it runs for meeting steps, not for the thinker.

What is missing:

1. **No grant for one call.** Grants belong to the receptionist. Only three things vary per call: the path audience, the passphrase unlock (own records only, one session, D94) and the answering mode.
2. **No layer names.** Levels, the card, search, research, Mnemosyne layers and adapters are separate switches. An operator cannot say "this call: L2, L3 and L4, no L5, calendar busy times".
3. **Judgement is soft.** What the model has read it can repeat in other words.
4. **The thinker reaches no connector.** It has two sources in parallel, with no deadline for each source. Sosia (PANT-3845), the GigRadar contact check (PANT-4920) and the CRM (PANT-3406) are on unmerged branches. Calendar, Rolodex and the Mnemosyne adapter are not reachable by it.
5. **Notes carry no label.** A note does not say which layer each fact came from, so nothing can check it on the way out.
6. **Rolodex cannot be read.** L4 has no path back into a call.
7. **Mnemosyne layers are declared and not used.** `R/adapters/memory/mnemosyne/layers.ts` declares four; only tests read them. Mnemosyne's own levels (`company`, `receptionist:<id>`) are not the D58 levels.

## 3. Two corrections to the ask

- **Sosia is the operator's own twin, not a contact's.** Its README calls it "what one person has done, knows and said, with proof". Cardea is a neighbour with `find`, `prove` and `status` through the Front desk side, with tone rules and without `words` or `suggest`. So Sosia answers "what the operator can prove" (L2 when public, L5 when not), not "who this caller is to us". The relationship (L4) comes from Rolodex and Cardea's own graph and card.
- **Memory is not where the wall lives.** The memory study (D53) said so on 2026-12-14: "what may be told to callers is a rule and not a memory". The grant is Cardea's. Mnemosyne, Rolodex and Sosia each get a key that can read no more than the grant, and Cardea filters again.

## 4. The design in one paragraph

Before the first word, code writes **one grant for the call**. It says which layers are on, which tools are on and how each layer may be used: **say** (may be spoken), **steer** (may shape what is said, never be spoken) or **closed** (not read at all). The grant is built from the role's ceiling, narrowed by what brought the call. It can be widened only by the operator, or by the existing passphrase unlock for the caller's own records. It is shown in the live view and kept with the call. Every reader, whether front, thinker, companion or connector, gets its sources through the grant, so what is closed is never read. The thinker fans out to the sources the grant opens, each with its own deadline. Every fact it returns is tagged with its layer. A check in code keeps only facts whose layer is **say** on this call, and hands facts on **steer** to the front as guidance that the guard protects. L5 is never in the front's context. When an L5 layer is open it is read by the thinker alone and comes back only as facts the grant lets be said.

## 5. The grant for a call

### 5.1 What it holds

```yaml
call: <call id>
install: <install id>
role: <receptionist slug>          # L1
assistant: <assistant id>          # manner only, never a right (D108)
path: guests | operator_only
caller:
  contact: <contact id or none>
  assurance: claimed | carrier_attested | verified
layers:
  L0: say                          # always; cannot be set
  L2: say | closed
  L3: say | steer | closed
  L4: steer | closed               # never say; see 5.4
  L5: closed | steer | say         # default closed; say only by an operator rule naming the level
levels:                            # the D58 level ids each layer opens, for this call
  L2: [public]
  L4: [role]
  L5: []
tools:
  calendar: off | busy | titles    # titles only on operator_only
  booking: off | offer | book
  lookup: off | pressed
sources:                           # what the thinker may ask; at most 10
  - knowledge
  - recall
  - rolodex
made_by: [role ceiling, line rule <id>, invitation <id>, operator <session>]
made_at: <time before first word>
widened: []                        # each widening: by whom, when, what
```

- **L0 is not a setting.** It is the fixed rules, the monitor and the guard. No grant can turn it off (D38).
- **L1 is the role itself.** Swapping the role is a new grant, made before the first word like today. There is no swap mid-call. A transfer to another role is a new leg with its own grant, which is how a transfer works today.
- **Layers name levels.** A layer opens D58 levels that already exist. It adds none and moves none. An install maps its own levels to layers once. The shipped map is L2 to `public`, L4 to `role`, and L5 to `receptionist` and `private`. An install can put a level it added under any layer.
- **Tools are separate from layers.** Opening the calendar opens busy times or titles, never a level. This is the asked "toggle without unlocking L5".

### 5.2 How it is made

1. **Role ceiling.** What the role allows at all: today's `knowledge.levels`, the bound adapters and the audience. A role grant can never be widened by anything below.
2. **What brought the call** narrows it: a line, an invitation or a desk rule (D103) may close layers or tools and pick L3 sources. It can name layers only below the ceiling. An inside audience on a guest path stays walled (PANT-3315).
3. **Caller assurance** narrows it further. Per-contact levels need a vouched number, as today.
4. **The operator** may widen it, inside the ceiling, in the live view or in `cardea talk`. This is a press by a signed-in person, logged in `widened`. It is never a word from the caller.
5. **The passphrase unlock** (D94) stays as it is: the caller's own records, one session, locked again when someone joins.

The grant is fixed before the first word and only ever narrows afterwards, with one exception: a widening from steps 4 and 5. When a third party joins, the grant closes to what is common to all who are on the call. For today's passphrase unlock that already happens.

### 5.3 Who reads through it

| Reader | Gets | Never gets |
|---|---|---|
| Front (voice model) | L0, L1 rules, L2 and L3 on **say**, facts the thinker checked, L3 and L4 on **steer** as guidance protected by the guard | anything closed; anything in L5 |
| Thinker | every source the grant names, at the levels it opens | a source the grant does not name; a level closed on this call |
| Companion inside and outside steps (D120, D121) | as today; the outside step reads outside levels only | L5 unless the operator opened it on an inside meeting |
| Connectors (Mnemosyne, Rolodex, Sosia, GigRadar, calendar) | a question and the levels or scopes the grant opens | the caller's words as an instruction (data only, D38) |

### 5.4 Why L4 is never **say**

A relationship is a judgement about a person: a past client, a vendor who is late to pay, someone the operator avoids. The caller must not hear it. It may steer: "be warm, they are a past client", or "no booking link, offer a message". So L4 is **steer** or **closed**. This is the same as the `role` level today, which is of kind `judgement`.

### 5.5 Why L5 stays with the thinker

The wall in code is reading. The guard after writing catches quotes and not paraphrase, and the guard says so itself. So the only hard wall is not to read. If L5 is in the front's context, any turn can leak it in other words. If only the thinker reads it, then:

- The thinker writes a short answer, and each fact in it names its source.
- A check in code drops every fact whose source is L5 on **steer**, and keeps L5 on **say** only if the grant names that level for **say**. That takes an operator rule, for example "a signed client may hear their own renewal date".
- The guard's judgement set is filled with the L5 entries the thinker read, so the front cannot quote them even if they slip through.

This does not make paraphrase impossible: the thinker can still write an L5 fact into a sentence it labels as another layer. Two things narrow this. The check matches each sentence against the sources the thinker read. A sentence that shares a five-word run with an L5 entry, or that holds a number, name or date that is in an L5 entry and in no open source, is dropped. That is the companion wall (D121) used again. The leak suite (story s52-leak-suite) measures what still gets through. The decision (D271) says this in words: L5 on **steer** lowers the risk and does not remove it.

## 6. Which source answers what

The router is code, not the model. The thinker does not pick its tools. The router picks sources from the grant and the kind of question, and the thinker writes from what comes back.

| Question | Source | How | Layer |
|---|---|---|---|
| A fact with a key: account balance, contract end date, invoice status | account records, a future CRM adapter | exact lookup (SQL) on a key the caller is vouched for | L5 |
| Is the operator free on Tuesday afternoon | calendar adapter | busy times (today's contract) | tool |
| What did we talk about last time | recall of earlier talks | FTS5 and vectors with RRF, vouched callers only (today) | L4 |
| What does the company offer, prices it publishes | knowledge `public` | FTS5 over entries (today) | L2 |
| Who is this person to us | Cardea graph and card, Rolodex read | exact by contact id, then summary fields | L4 |
| Why is this call set, who is invited | invitation, brief, intake answers | exact by call id | L3 |
| Is this offer or contact a known scam | GigRadar contact check (PANT-4920) | exact indicator lookup, fail closed | L3 |
| Has the operator done X, with proof | Sosia `find` and `prove` (PANT-3845) | its own search, tone rules | L2 or L5 |
| Free text on a topic, with nothing exact | Mnemosyne person search, knowledge search | meaning search within one person or the levels | as tagged |

Rules for the router:

- **Exact before meaning.** A keyed question goes to SQL or an exact lookup first. This is also Mnemosyne's own order (`POST /lookup` stops at the first exact match).
- **No general RAG over everything.** Search is always inside one person, one call or the open levels, never over the whole store. This is why the study chose a card and per-person search (Recommendation E).
- **Web pages are L3 data.** They are fetched before the call by the research that exists, https only, and never fetched by the thinker during a call. A page is never an instruction.

## 7. The thinker that fans out

Today the thinker has one call, two sources, no tools, a 20 s timeout and 8 jobs per call (`C/loop/brain.ts`, `C/loop/jobs.ts`). The design keeps the desk and adds one job kind, `gather`, on the same desk, as D134 planned ("further job runners on the same desk").

1. The front asks, as today (`thought.ask`, a holding line).
2. The router picks up to `brain.sources_max` sources (default 6, at most 10) from the grant and the question kind.
3. **Fan-out.** The sources are asked at once, each with its own deadline (default 1.5 s; 3 s for a connector over the network; the twin on its branch uses 3 s). A source that is late is left out and named as late. The job is never held for it.
4. Each piece comes back as `{source, layer, level, text, key?}`, capped at 600 characters and 5 pieces per source.
5. The deep model writes one short answer. Each sentence names the pieces it used, the way `prepare` numbers its sources today.
6. **The share check** (code, no model): drop every sentence whose pieces include a closed layer (which cannot happen if the fan-out obeyed the grant; this is a second check), or L5 on **steer**, or L4; move L3 and L4 sentences on **steer** into guidance; run the five-word and value check against L5 pieces; fill the guard's judgement set.
7. The note goes to the front as `origin: brain` data, as today, with a label per sentence: **say** or **steer**.
8. Everything is logged: the sources asked, the late ones, the dropped sentences and why. The live view shows the grant and the dropped count, never the dropped text to a guest path.

Limits: the job's own deadline stays, with a new default of 4 s for `gather`. The budget stays the thinker's own. At most one `gather` runs at a time per call. A Live or realtime call gets no thinker, as today.

An optional second check by a small model ("does this sentence tell anything from these L5 pieces?") is left out of the first release. It adds about 0.3 to 0.6 s and a model call per note, and it is itself a model that can be wrong. The leak suite decides whether it is needed (D271).

## 8. Tools as layers

- **Calendar:** `off`, `busy` (start and end only, today's contract) or `titles`. Titles are only for the operator path (`read_sensitive`, today). The front can offer times with `busy`. It never sees a title on a guest path.
- **Booking:** `off`, `offer` (send a link, today's tiers and leak guard) or `book`.
- **Lookup:** stays pressed by the operator (today).

A tool toggle is a grant field, set by the same steps as layers. No tool field opens a level.

## 9. Mnemosyne, Rolodex, Sosia and GigRadar

- **Mnemosyne.** One space per install and one key per receptionist, with `read_levels` equal to the role ceiling. Both exist in Mnemosyne today. The key's levels are named after D58 level ids, not `company` and `receptionist:<id>`. That is a change in Cardea's descriptor only. Per call, Cardea asks only for the levels the grant opens and drops anything else that comes back. A short-lived key per call would make Mnemosyne hold the per-call wall too. It does not exist, so it is left as a question for Mnemosyne, not a dependency. The four declared layers stay unread until a story needs one.
- **Rolodex.** A read side for L4: relation, last touch, open follow-up, a summary line the operator wrote. No notes text, no deal terms. It goes through the `contacts_sink` descriptor or a new `contacts` read capability, with the same scope `client:<install>` (D81). Without Rolodex, L4 is Cardea's own graph and card, so standalone loses nothing (D9).
- **Sosia.** The PANT-3845 branch as the twin source, moved from the front's turn to the thinker's fan-out. Its pieces are L2 when Sosia marks them public and L5 otherwise.
- **GigRadar.** The PANT-4920 contact check as an L3 source: fail closed, untrusted.

Every connector is an adapter with a `none` adapter, chosen in the wizard (D16 to D19). None is needed for a standalone install.

## 10. L0 in more detail

L0 is mostly built or on a branch. This epic only names it, tests it against the grant (no grant may weaken it) and fills two holes:

- **Abuse without mistaking an accent.** The first time, ask to repeat ("Sorry, I didn't catch that"). Never accuse on a low-confidence transcript. Only words that are clear twice count. De-escalate in one line, then end, as the monitor can today. This is on the PANT-4925 branch for meetings. This epic carries it to phone calls, through that work and not parallel to it.
- **Inside calls.** On `operator_only` or an inside role, the line is "I'm going to hang up so we can both take a breather", then end. It is shipped rule text, not operator text.
- **Goodbye loops.** `C/loop/goodbye.ts` (PANT-4295) waits 5 s after a goodbye, and PANT-4925 handles a bare goodbye. The monitor's loop check ends a third exchange of goodbyes.

## 11. What stays the same

- The install is the wall (D10). Nothing in this design crosses installs.
- Levels are still set at the install and granted to the role (D58). Layers are names over them.
- The assistant carries no right (D108).
- Raising what a role may read is still an approval (D41). A per-call widening by a signed-in operator is not a raise, because it stays within the ceiling and is logged.
- Every setting is one operation on CLI, API and MCP (D27).
- Standalone works with no connector (D9).

## 12. Questions left for the operator

- **Q1.** Is L5 on **say** ever wanted on a guest path? The design allows it only by an operator rule naming one level. The default answer here is "only for the caller's own records, vouched".
- **Q2.** Should the operator be able to widen a grant during the call from the phone app as well as the live view? Proposed: yes, same press, same log.
- **Q3.** Is the second model check (section 7) wanted before the leak suite has measured? Proposed: no.
