# Linked reviews: decisions that wait elsewhere, answered through Cardea

Second version, 27 December 2026, after [the grill](linked-reviews-grill.md) of the first. It extends [the design discussion](design-discussion.md); where the two seem to differ, that one wins. Everything below about other products was read from their code or asked with read requests on that day. Nothing was written to them.

**Corrected 28 December 2026 (PANT-3808).** The owner decided that a yes or no by chat, text or call counts for Human Review once the person has been authenticated (D158). The proof comes from Portunus, Human Review decides whether it is enough, and Cardea only carries. Where this plan said that speech never stands in for a source's own proof, that no longer holds for Human Review; it still holds for every other source. The changed places are marked *(D158)*. How Cardea carries the answer is in [docs/approval-channel.md](../../../../docs/approval-channel.md).

## 1. Goal
Work stops in several places until the operator decides: a review page, a decision list, blocked tickets, a job-search tool. The operator should hear about them in the assistant's call and see them on one page in Cardea. The answer should reach the place that asked, **once**.

Done means:
- the call says how many wait, tells the few that matter most, and explains each from what its source supplied;
- a spoken answer never does more than its source allows. For Human Review it counts only with a verifier's proof that Human Review accepts, never on Cardea's word *(D158)*;
- an answer given once is not asked again, in Cardea or at the source;
- with no source linked, Cardea works as it does without this plan (D9).

Words: a **source** is a place where decisions wait. A **linked item** is one of them, shown in Cardea. To **carry back** is to give the answer to its source. "Question", "answer" and "confirmed" keep the meaning they have in the design discussion.

## 2. Today: what is there, and what is promised

| Product | Works today | Promised or missing |
|---|---|---|
| **Human Review** 0.1 | A service and page on port 7806. An app files a request; a person approves or refuses with a passkey over a hash of the exact request, reason included. One use, then a recorded result. Hash-chained log, stop switch, push without text, a page for each request at `/r/<id>` | Its README is open about the gaps: passkeys need an unmerged Portunus change, no real phone has been tried, **no sending app is connected**. An app's token reads only that app's requests, so **no program can list what waits**. *(D158)* Since 28 December a connected **channel** lists what it may carry and answers with a proof (`guide/channels.md`, a proposal until Portunus, Cardea and Votum agree) |
| **Votum** | `main` holds documents only. `dev` has a log, N-of-M counting and `open`, `status`, `history`; nothing there records a yes or a no | The README says "Votum includes Human Review" and, below it, "None of this is built yet". Both are out of date: an open pull request (#13) has ballots, seats, tokens, a service on port 7807 and signed human decisions. Its three policies are all in **shadow** mode, so nothing may act on a result. "Includes" means that Votum's requests can be shown on Human Review's page. The two stay separate programs |
| **Consus** | Runs. `GET /api/decisions` lists open decisions with options and a recommendation. A verdict takes the operator's token | The API has no revision for a decision, and a second verdict replaces the first without a warning |
| **Pantheon's core API** | Runs. Agents' questions (`/api/feed/questions`), Consus decisions, and one ranked list of everything blocked on the operator, tickets included (`/api/blockers`). A question takes one submit; a later one changes nothing. An "answer surface" contract lets several places ask the same question | A caller of kind *liaison* may pass on answers to questions and blocked tickets. It is **refused for Consus decisions**, on purpose. Cardea is not a known caller |
| **Job-search tool** | `list_needs_answer` and `answer_needed`. A second answer to the same item is refused | Planned already in `s30-job-search-questions`. Saving an answer can put applications back in the queue |
| **Issue trackers** | An agent there can use `operator.questions.add` once `s30-questions` is built | Nothing more is needed (design discussion, 3.2) |

What follows from this:
1. **The core API already joins three of the lists and ranks them.** One adapter for it covers Consus, tickets and agents' questions.
2. **Human Review would be empty if it were started today**, because nothing files requests there. It is not the first slice.
3. **Votum needs no adapter.** Its requests for a person show in Human Review's list.
4. **The lists are long.** A busy install has a few hundred items, not thirty. Choosing matters more than linking.

## 3. Design

### 3.1 One capability, several sources
The capability is `questions_source`, the one `s30-job-search-questions` names. Unlike `crm`, several can be on at once. Default: none.

| Adapter | Reads | May carry back |
|---|---|---|
| `questions_source.pantheon` | the ranked list, agents' questions | answers to questions and blocked tickets; never a Consus decision |
| `questions_source.human-review` | what waits there, Votum's requests included | **nothing**: the adapter has no such function. An answer goes back only through the approval channel, with a verifier's proof *(D158)* |
| `questions_source.gigradar` | open questions, openings | as its own story says |

An adapter has three functions: `list` (the first few, the total, and whether the list is complete), `read` (one item now) and, only where it applies, `deliver`. An item has:

| Field | |
|---|---|
| `ref`, `revision` | the source's id; and a hash made by Cardea over everything the operator is told, plus the source's own revision where it has one |
| `title`, `why`, `options`, `recommended`, `parts` | as in `s30-questions`. `parts` when one item asks several things that must be answered together |
| `settles` | `here`: the answer may be carried back. `there`: it is decided only on the source's own page |
| `effect` | what the source says. Not said counts as an effect |
| `needed_by`, `weight`, `since` | when it is too late, how much work it releases, how long it waits |
| `organisation` | whose it is |
| `aloud` | `full`, `title` or `count`: the most that may be spoken |

The address of the source's page is not a field that a source sends. The adapter builds it from the address set in Cardea and the item's id.

The items join the list of `s30-questions`, marked as linked. Core code knows no product; the names above live in the adapters' own files. Something shaped differently (a ranking, more than five options, pictures) is `there`.

Sources are asked when the page opens and just before a call, not all day. A tool that prefers to push uses `operator.questions.add`.

### 3.2 What a spoken answer may settle

| The item | Said in the call | What makes it count | Carried back |
|---|---|---|---|
| `here`, and the source says it has no effect | a choice, a fact, yes or no | the read-back, once the call ends | yes |
| `here`, with an effect or none stated | the same, also a no | a tap on Cardea's page | after the tap |
| `there` | "yes", or "no, because ..." | **only the source's own page**, with its own proof | never |
| Human Review, where its settings allow this channel *(D158)* | "yes", or "no, because ...", read back and confirmed | a proof from the verifier (Portunus) that Human Review accepts | by the approval channel, after the proof |

- **The proof never comes from Cardea** *(D158)*. For Human Review the assistant reads the full text, asks for the answer, repeats it, and passes the code or key the person gives straight to Portunus. Human Review checks the proof and decides by its own settings. Where the settings do not allow this channel, the text does not fit, or no verifier is set up, the assistant says: "You decide this one on its own page. I have put it on your phone." Cardea sends its notice; the page shows **Open it to decide**.
- **A no needs the proof too.** "No, because ..." goes with a proof like a yes. Without one it is kept word for word and shown beside the link with **Copy my reason**, and nothing is sent.
- **A tap in Cardea does not decide a Consus decision.** Its rules want the operator directly and refuse a relay.
- Nobody declares effects today, so at first every answer carried back takes a tap. Items that do not say what they lead to are left out of **Confirm all**, like money and sending.
- "What does that mean?" is answered from what the source supplied. Otherwise the assistant says it does not know and the question is kept as a note.
- A recommendation is said as the asker's: "They recommend the first."

### 3.3 Back to the source, once and only once
No program can promise "exactly once" alone when the other side can go silent. So: one record in Cardea, one writer, and a look before every write.

1. The answer that counts is stored with the item's revision before anything is sent.
2. One worker claims it, as `dispatch/service.ts` does. The attempt is used up before the request goes out.
3. It reads the item again. Gone or answered: closed as **answered elsewhere**, and nothing is written. Changed: back to the operator as **changed since you answered**.
4. It writes, then reads again. Only a source that shows the answer makes it **delivered**.
5. No reply, or a crash in between: **not sure**. It is read again, never sent again blindly. If the source cannot tell, the page asks the person.

| Source | What helps | What is left |
|---|---|---|
| Agents' questions | first submit wins; a repeat changes nothing; it is refused until all parts are answered | none known |
| Blocked tickets | refused once the ticket is no longer blocked | three writes at the other end: a crash there can leave a comment without the unblocking. Project ticket P2 |
| Job-search tool | refused once answered | none known |

A change made between the look and the write is still possible. The same project ticket closes that gap.

### 3.4 Which come first, and how to get past them
Code chooses; the model only words it.

- **Opening:** "About 300 things wait for you. I picked five. Two need a word from you, three a tap on your phone." Over 20, numbers are rounded.
- **Order:** agents' urgent questions, then whatever is too late soonest (both from `s30-questions`), then the sources in turn, each in its own order. No more than two in a row from one source. Weights of different sources are never compared.
- **How many:** five, then "Shall I go on?", then five more. Cardea holds ten items of a source at most and counts the rest, so the limit of 50 stands.
- **"Next"**: stays open and is not asked again in this call. **"Later"**: tomorrow, or the day that was named. **"Not on the phone"**: that item stays on the page only. **"No more from this one"**: that source is silent until switched on again. **"That's enough"**: ends the questions.
- **Ringing and notices:** a linked item never makes the phone ring and sends no notice of its own. The sources have theirs. A switch for each source, off, lets one that is too late today count as urgent.

### 3.5 When something is not as it was
| Case | What happens |
|---|---|
| A source is down | It gets 5 seconds; the others go on. "I could not reach the review page. It had four at nine this morning." Old items are not asked, and it never says "nothing waits" |
| The source says its list is incomplete | "At least 40", and the page says which part is missing |
| Answered elsewhere before it is asked | It is left out |
| Answered elsewhere during the call | "That one has just been answered." |
| Changed after the answer | Not sent. The page shows both versions |
| A yes waited three days without a tap | It has run out, as in `s30-yes-on-the-page`; the item is open again |
| The call dropped | As in `s30-questions` |

### 3.6 Trust and privacy
- **Text of an item is data.** An outsider may have written it: a review can quote a stranger's mail. It goes to the model as quoted data, to API and MCP clients only under `untrusted`, and to the page as text. The model has no tool in this call. Code matches the answer to an option.
- **A link inside an item is never sent or made clickable.** Only an address built by the adapter is.
- **Nothing before the code.** Titles, counts and names of sources are said only after the keyed code of 3.3 in the design discussion. A notice holds a kind and an id.
- **Less is fetched.** The Human Review adapter gets kind, app, title and reason, not the message, the conversation or the addresses. *(D158)* Carrying an answer is different: the person must get the full text, so the approval channel fetches it and sends or speaks it word for word. It reaches Slack, or the carrier and the voice provider in a call, never a language model. The owner chooses per kind in Human Review's settings which channels may carry it. What is not fetched cannot reach a model, a voice provider, the carrier or a record. Requests for access or passwords are `count`: "One request for access waits."
- **Walls (D58).** Every source is set to one organisation. Items of another are dropped in the adapter and counted nowhere. Items that name none are left out until the person switches them on.
- **Other agents** see of a linked item its source, id and state, not its text. An agent with access here may have none there.
- **Tokens.** Reading needs none where the source allows that on the same computer. Carrying back is a second switch with its own token, held to those few calls. Cardea never holds the operator's own token of another product, a Human Review session, or a passkey. *(D158)* It does hold the channel token (`hrc_…`) that Human Review gives once when the owner connects Cardea with the passkey. That token works only on Human Review's channel routes: it cannot ask, use an approval, resume after a stop or change settings.
- **Choosing a source, its organisation, and carrying back** each wait for a person's approval (D41, D110).

### 3.7 What was considered and left out
- **Each product puts its items into Cardea.** Cleaner for Cardea, and Pantheon's answer-surface contract fits. But it covers agents' questions only, the shortest list, and needs work in each product. It stays possible.
- **An adapter for each product.** Consus, tickets and questions would show the same item twice.
- **The passkey in Cardea's page.** Two pages that may ask for the same passkey teach the person to approve on either.
- **Cardea files its own mails in Human Review.** That is the other direction, and worth a plan of its own. It would also give Human Review its first sending app.

## 4. The slices

| # | Story | Useful because | Needs |
|---|---|---|---|
| **1** | `s30-waiting-in-the-update` **(first)** | The first status call already tells the five things that matter most. No program is written | `s30-status-call` |
| 2 | `s30-linked-list` | One page shows what waits everywhere, with a way to each | `s30-yes-on-the-page` |
| 3 | `s30-linked-in-the-call` | The assistant goes through them, with next, later and enough | 2 |
| 4 | `s30-linked-answers-back` | Tapped answers unblock work by themselves | 2, project tickets P1 and P2 |
| 5 | `s30-linked-review-page` | Human Review and Votum in the same list; answers go back through the approval channel with a proof *(D158)* | 3, Human Review running, project ticket H1, the approval channel (PANT-3808) |

`s30-job-search-questions` uses the contract of slice 2 and waits for it.

**Slice 1 in practice.** A guide for the agent that prepares the call: read the lists it may read, choose five by 3.4, write them into the update with "waits for you", and call. Afterwards read what was said and report it to the operator as *heard in the call, not confirmed*. The agent answers nothing at a source, and puts nothing on a ticket that could wake work.

## 5. Running Human Review and linking it
Nothing here has been done. **(person)** marks what only the operator can do.

1. Portunus with passkeys. Merge its pull request 346, which conflicts at the moment, then add the `fido2` library. If it cannot wait, install that version in an environment of its own; do not replace the Portunus that other tools use.
2. A private https address for its page. Passkeys belong to the name, so choose it for good. Tailscale gives a computer one name, which Cardea's own page may use already (D92): give Human Review another port.
3. Write that address into Portunus's `passkey-config.json`.
4. **(person)** `portunus approval enroll`: an authenticator app. Without it, any program that can open a terminal could make itself a passkey.
5. `human-review init` with the owner, the address and the full path of Portunus; then run it as a service, with `HUMAN_REVIEW_HOME` on the data disk.
6. **(person)** Open it on the phone, choose **Set up a passkey**, run `portunus passkey enroll-code` in one's own terminal, and type the code on the phone within ten minutes. Then switch on notifications.
7. Something that files requests: a sending app with its own token. **(person)** adds it with the passkey. Without this the list stays empty.
8. The reader of project ticket H1. **(person)** makes its token with the passkey and pastes it into Cardea's page.
9. Try a yes, a no and an edited request with a harmless message.

About 15 minutes of the operator's time for 4, 6 and 8. A program that runs as the same system user can still change Human Review's files; its SECURITY.md says so. A user of its own is the only real fix.

## 6. What must change in the other products
Texts are ready to file, outside this repository.

| | Where | What | Blocks |
|---|---|---|---|
| H1 | Human Review | A `reader` token: list what waits, Votum's included, without message text | slice 5 |
| H2 | Human Review | The asking app can withdraw its own request | nothing |
| P1 | Pantheon | Cardea as a liaison, held to the answer calls | slice 4 |
| P2 | Pantheon | Answering a blocked ticket: safe to repeat, and refused when the ticket changed | the last gap in 3.3 |
| P3 | Pantheon | Questions state their effect; decisions name their organisation | spoken answers that count at once |
| C1 | Consus | Refuse a second verdict; give each decision a revision | nothing here |
| C2 | Consus | Show "heard in a call" beside the buttons | nothing |
| V1 | Votum | Merge or split pull request 13, then correct the README | Votum's requests in slice 5 |
| S1 | Portunus | Merge and release the passkey commands | slice 5 |

The job-search tool needs nothing (D119).

## 7. Risks
- **High: a tap becomes a habit.** Five items a call, an unknown effect is never in Confirm all, and the page shows the words as heard.
- **High: planted text talks the operator into a yes.** The asker is named, a recommendation is said as theirs, and the tap or passkey shows the item itself.
- **High: an answer unblocks something expensive.** Unblocking starts agents. Without a stated effect it takes a tap.
- **Medium: the wrong organisation is read out.** Filter in the adapter, a test with two, and items without a name left out.
- **Medium: "not sure" piles up.** The page shows the count, and a source with three of them stops carrying back until a person looks.
- **Medium: names and addresses of the other APIs change.** The adapters are tested against recorded shapes. A shape that does not fit counts as "could not reach it".
- **Medium: slice 1 leans on an agent choosing well.** The guide gives the rules, and the total is always said.

## 8. Decisions to record (proposed; none is locked)
- **D145, one list, several sources.** `questions_source` may have several adapters on. Off by default; choosing one waits for a person.
- **D146, a source sets its own proof.** Speech and a tap in Cardea never stand in for it. What a source decides only on its page stays there. *Replaced for Human Review by D158 (locked 2026-12-28): an authenticated yes or no counts when the verifier's proof is one Human Review accepts. It still holds for every other source.*
- **D147, answers go back once.** Look, write, look; an unsure delivery is never repeated blindly.
- **D148, a few at a time, quietly.** Five in a call, one organisation for each source, no ringing and no notices for linked items.

## 9. Open decisions, with the default used
1. **May a tap on Cardea's page decide a Consus decision?** Default: no. Pantheon refuses a relay for these on purpose, and allowing it would mean giving Cardea the operator's own token or changing that rule. The cost: such a decision is answered on its own page, one tap more.
2. **May a harmless answer count without a tap?** Default: yes, when the source says it has no effect, as `s30-questions` decided for agents. No source says so yet.
3. **How many in one call?** Default: five, then it asks.
4. **May an item elsewhere make the phone ring?** Default: no. A switch for each source.
5. **How much of a review is read aloud?** Default: who asks, the title and the reason. Never the message.
6. **Start Human Review now?** Default: after a sending app exists for it. Which one comes first is the operator's choice; outgoing mail is the natural one.
7. **Show items that name no organisation?** Default: no, with the number shown on the card, so the person can switch them on.

## 10. Checks
A second, invented adapter keeps the contract generic. Fakes for each source: long, empty, half, slow, broken, changed, answered elsewhere. A crash at every step of 3.3. The adversarial set with an item that gives orders, one with a link, and one that claims "the operator already agreed". A boundary test that the Human Review adapter has no way to write. Browser walks at phone width. Live: reading first; one harmless answer carried back only with the operator's OK.

Not checked: Votum's pull request was read, not run. No Consus verdict and no answer was sent anywhere. Human Review was not started.
