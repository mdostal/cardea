# Grill record: linked reviews

**Draft under review:** first version of `linked-reviews.md` (27 December 2026; not kept, its statements are quoted here)
**round_number:** 1
**reviewer:** the author, as a hostile reader; no independent review has been made
**result:** 20 findings: 8 high, 10 medium, 2 low. 19 changed the design; 1 is accepted as a limit (H7)

"Read" means seen in code, "measured" means asked of a running service with a read request.

## Vocabulary
- **V1 (medium)**: "Votum's adapter lists the votes that wait."
  - Evidence (read): Votum's README says it includes Human Review; its own `KICKOFF.md` and code keep two programs, and Human Review fetches Votum's requests and shows them (`src/votum.ts`, `/api/queue`).
  - Why this matters: every request would appear twice, with two ids, and be asked twice.
  - **Changed:** no Votum adapter. Its requests come through Human Review.
- **V2 (medium)**: "The operator approves it in the call."
  - Evidence: V1 of the first grill already bans the word. In Human Review an approval is a signature over a hash.
  - **Changed:** `settles: here` or `there`; "approve" is said only for the act on the source's own page.

## Hidden assumptions
- **H1 (high)**: "Human Review first, since the operator named it."
  - Evidence (read): no sending app is connected, app tokens see only their own requests, and passkeys need an unmerged Portunus change.
  - Why this matters: days of work for an empty list.
  - **Changed:** slice 5. Slice 1 uses lists that are full today.
- **H2 (high)**: "About 30 items will wait."
  - Evidence (measured): a real install had a few hundred, most of them blocked tickets, some untouched for months.
  - Why this matters: at one a minute that is five hours. The store's limit of 50 would refuse most.
  - **Changed:** five in a call, ten held for each source, the rest counted. Choosing became a story of its own.
- **H3 (high)**: "A tap on Cardea's page settles all of them."
  - Evidence (read): Pantheon refuses a verdict from any relay, a liaison included, on purpose; only the operator's token is taken.
  - Why this matters: the draft would have needed that token inside Cardea, and with it everything else the token opens.
  - **Changed:** such decisions are `there`. Open decision 1 states the cost.
- **H4 (high)**: "A spoken no can go through, since a no is harmless."
  - Evidence (read): refusing in Human Review takes the passkey as well. Elsewhere a no is an answer that wakes an agent, which then does the other thing.
  - **Changed:** a no from a linked item is treated like a yes. The reason is kept and can be copied.
- **H5 (high)**: "New items send a push, as in `s30-when-to-call`."
  - Why this matters: linking a source would send hundreds at once. The first thing the operator would do is switch notices off, and then miss the real one.
  - **Changed:** linked items send no notice and never ring.
- **H6 (medium)**: "Unblocking a ticket is only information, so effect none."
  - Evidence (read): the call that answers a blocked ticket also sets it to be worked on.
  - **Changed:** no stated effect means an effect, and it is left out of Confirm all.
- **H7 (medium)**: "The source tells the truth about effects."
  - Why this matters: an agent may write "none" on something that costs money.
  - **Accepted**, as in the first plan: the page shows what was declared. Cardea cannot check it.
- **H8 (medium)**: "One item, one question."
  - Evidence (measured): one waiting item held four questions, two of them answered already. The source refuses to submit until all are.
  - **Changed:** `parts`. Only the open ones are asked, and nothing is sent before the last.
- **H9 (medium)**: "The source sends the link to its page."
  - Why this matters: an item could then send the operator to a copy of the review page and collect a passkey sign-in there.
  - **Changed:** the adapter builds the address from the setting. Links in the text stay text.

## Tensions
- **U1 (high)**: "exactly once" against programs that can go silent.
  - Evidence (read): answering a blocked ticket is a comment, a field and a status, one after the other, without a key for repeats.
  - Why this matters: sending again posts twice; not sending loses an answer the operator believes was given.
  - **Changed:** the promise is now look, write, look, and an honest "not sure". P2 closes the rest.
- **U2 (high)**: one page for everything against walls between organisations (D58).
  - Evidence (measured): the ranked list mixed two organisations, and decisions named none.
  - **Changed:** each source is held to one organisation; items without a name are off until a person switches them on; P3.
- **U3 (medium)**: explaining a review against telling a stranger's mail to a model, a voice provider and a carrier.
  - **Changed:** the message is never fetched. Access requests are only counted.
- **U4 (medium)**: "Ticket systems need nothing in Cardea" (first plan) against an adapter that reads tickets.
  - **Changed:** both hold. An agent can still put a question in. The adapter is optional and exists for lists nobody carries. Issue trackers get none.

## Conventions
- **C1 (medium)**: a contract of its own, `reviews`, beside `questions_source`.
  - Why this matters: two capabilities for one list; the job-search story creates the second one.
  - **Changed:** one contract, made in slice 2. The job-search story now waits for it, and that is the only change to an existing story.
- **C2 (medium)**: linked items in `operator.questions.list` for every client.
  - Evidence (read): an agent with access to the whole install reads that list. It may have no access at the source.
  - **Changed:** source, id and state only, with the reason written down (D27).
- **C3 (low)**: product names in the core's list of kinds.
  - **Changed:** the core knows `here` and `there`; an invented adapter in the tests keeps it so.

## Posture
- **P1 (high)**: the smallest slice was the contract, two adapters and a page, while the operator asked to hear about it "tomorrow".
  - **Changed:** slice 1 is a guide on top of the call that is being built now. It gives nothing back by itself and says so.
- **P2 (low)**: "poll each source every minute".
  - **Changed:** they are asked when the page opens and before a call.

## What a fresh reader should attack next
1. Can the operator tell by ear whose recommendation they are agreeing to?
2. `revision` is a hash of what was told. Is a change in what was *not* told, such as a new commit on a pull request, noticed? Only if the source gives a revision of its own; the adapter then adds it to the hash. A source without one leaves this open.
3. Slice 1: does the agent leave out something important because its list was cut?
