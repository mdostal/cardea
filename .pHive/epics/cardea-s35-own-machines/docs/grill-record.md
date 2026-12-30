# Grill Record — cardea-s35-own-machines

**Source draft:** `.pHive/epics/cardea-s35-own-machines/docs/design-discussion.md`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass, checked against the code)
**round_number:** 1
**unresolved_count:** 16
**Generated:** 2026-12-29T15:55:00-06:00

Code references are relative to `apps/receptionist/src/` in the `who-calls` worktree unless they start with another folder. Decisions are in `docs/deep-dive/02-decisions-and-open-questions.md`. Read from the code only; nothing was run. Findings are most serious first within each category.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 8 findings
- Unresolved tensions: 6 findings
- Convention violations: 1 finding
- Posture mismatches: clean

## Vocabulary mismatches

- **V1** — "Her numbers" has two meanings in the code, and the draft does not say which one moves. A line has an `account` (the receptionist whose phone company account and keys hold it) and a `target` (the one who answers), and they can differ.
  - Draft location: line 32 ("a receptionist moves as a whole, with all her numbers"); also lines 44 and 74.
  - Reference: `phone/lines.ts:25-28`. Numbers are pointed per **account**, not per answering receptionist (`phone/start-hook.ts:251-254`). A target without her own voice runtime, listener or voice borrows the account's (`phone/stored.ts:139-151, 220`).
  - Why it matters: if Ada holds the number and Ben answers it, moving Ben needs Ada's carrier and speech keys and Ada's settings on the Pi while Ada stays on main. Moving Ada takes Ben's line with her under today's binding rule. Either way, two machines work from one receptionist's account.
  - Question for planner: when account and target differ, which machine points the number, whose keys and settings go to it, and is such a move allowed, refused, or does it move both receptionists?

## Hidden assumptions

- **H1** — Rule 3 assumes every phone company says where a number points. Plivo, the default carrier, does not through Cardea's adapter.
  - Draft location: lines 46-48 ("it asks the phone company where the number points now").
  - Evidence: `boundTo` is optional (`contracts/numbers.ts:68-73`). The Plivo `list()` returns only the number id and E.164 (`adapters/numbers/plivo/adapter.ts`, `list`). Its `bind()` reads the application and overwrites `answer_url` when the application name matches (lines 317-348). That name is a hash of number and route path, which are the same on both machines, so the second machine silently rewrites the first one's application. The SIP trunk has no working `bind` (`adapters/numbers/sip-trunk/descriptor.ts:41`). Bandwidth has one application per location, "every number in it rings the same place" (`adapters/numbers/bandwidth/adapter.ts:248`), so two receptionists there cannot answer on two machines at all.
  - Why this matters: rule 3 is the only guard against an old machine that cannot reach the others.
  - Question for planner: what does each carrier have to offer before a receptionist may move, and what happens on one that cannot say where a number points, or cannot point two numbers at two places?

- **H2** — Rule 3 also assumes a stable, shared "address it knew", and that checking and then pointing is safe. Neither holds.
  - Draft location: lines 46-47 ("neither its own address nor the one it knew").
  - Evidence: a quick tunnel gets a new address at each start and whenever it is replaced (`phone/start-hook.ts:51-55`, `phone/line-keeper.ts:184-189`). It is stored as the one install setting `public_base_url` in the registry (`phone/start-hook.ts:323-326`), which the draft says only main writes and everyone else copies. The pack code treats that key as belonging to one machine (`lifecycle/install-pack.ts:88-90`).
  - Why this matters: (a) a copied registry can replace the Pi's own address with main's, and `line-keeper.ts:171-176` then binds the numbers to it. (b) If the Pi restarts while main is away and then dies, main does not know its last address, so rule 3 blocks "Answer here" exactly when it is needed. (c) Two machines can both read the old address and then both write; no carrier call here is compare-and-set.
  - Question for planner: where is each machine's current address kept and who writes it, how does "Answer here" pass rule 3 when the dead machine's last address is unknown, and what settles two machines that check at the same moment?

- **H3** — "Registry: written by the main machine, always" is not true of the code. A machine that answers calls writes `instance.db` during normal work.
  - Draft location: lines 22-27.
  - Evidence:
    - Each call writes `phone_lines.last_call` (`phone/lines.ts:181-185`, called from `phone/stored.ts:347` and `core/stored-voice.ts:272`).
    - Each start and repair writes `bound` and `problem` (`phone/lines.ts:135-144`); the missed-call check writes `missed_checked_at` (`phone/lines.ts:168`).
    - Opening a receptionist's file writes her public knowledge into the registry (`store/receptionist-store.ts:132`), and a load changes her `state` (`store/receptionist-store.ts:256-263`).
    - Operations, denials and approvals write there (`control/audit.ts:19-39`, `control/approvals/store.ts`), as do value feedback and suggestions (`value/feedback.ts:113-155`, `value/suggest.ts`) and operator calls (`operator-call/store.ts`).
    - The install desk keeps received mail, call decisions, leases and mailbox cursors there (`desk/intake.ts:1-30`), and it decides a live call against a time limit.
  - Why this matters: either the Pi writes its copy and the next copy erases that, or each write needs main during a call.
  - Question for planner: for each registry table written outside main, is it moved to another file, sent to main, kept local, or lost, and which of them may a live call wait for?

- **H4** — The draft assumes a copy is passive. A second running Cardea opens, changes and acts on every receptionist it holds, and the draft guards only phone numbers.
  - Draft location: lines 16 ("It answers nothing"), 28, 44.
  - Evidence: loading opens and migrates each receptionist's file (`store/receptionist-store.ts:128-139, 242-259`), which writes to the copy. For all receptionists the service then watches meetings and joins those that are due, runs retention, and fetches recordings from the phone company (`core/main.ts:1523-1543`). Fetching a Plivo recording deletes the carrier's copy (`recording/paths.ts:36-37`). Mail, text channels, booking, the daily brief and card updates left waiting (`calls/card-queue.ts:39`) have no carrier address to check.
  - Why this matters: two machines can join one meeting, answer one mail, send one brief twice or erase data in a copy. A signed-in Meet browser profile is on one machine only, and copies leave it out on purpose (`lifecycle/paths.ts:80-82`), so a moved receptionist may not be able to join at all.
  - Question for planner: which jobs may run on a standby machine, what fences meetings, calendars, mail and text channels for a receptionist that moves, and which of her sign-ins have to be repeated by a person?

- **H5** — The data table covers three databases and "keys". Other state is not listed, and copying the registry whole copies secrets.
  - Draft location: lines 25-30, 37-38, 74-75 ("A machine that only stands by has none").
  - Evidence: the registry holds `approval_secrets`, values in plain text (`store/migrations/registry/0008_approval_secrets.sql`), and the pack code deletes them and the approvals first because "secret values never travel" (`lifecycle/install-pack.ts:79-86, 103-109`). It also drops per-machine settings (`LOCAL_SETTING`, line 89). SQLite's page copy does neither. Outside the databases there are `tokens.json`, `ui-sessions.json`, the character library (`character/library.ts:64`), `personas`, `room-sound`, exports, backups and adapter folders. Adapters also write keys while running (`adapters/phone-agent/plivo/descriptor.ts:155`, `meetings/companion/slack-destination.ts:194`), so main is not the only writer of keys. Keys in the `_install` scope belong to no single receptionist.
  - Question for planner: for every table and file, does it travel, stay or get filtered; how is a filtered registry reconciled with a page copy; and who owns a key that the Pi creates or changes?

- **H6** — "Only the changed pages" is assumed to come from SQLite's own online copy. No evidence is given that `node:sqlite` offers it.
  - Draft location: lines 37-38; the research brief says nothing about it.
  - Evidence: the only copy the code makes is `VACUUM INTO` (`store/sqlite.ts:63-64, 274-285`), which rewrites the whole file. SQLite's online backup copies a whole database and starts again when another connection writes to it, and Cardea opens one file through several connections (`store/file-lock.ts:1-6`). The driver runs in the same process as live calls (`store/sqlite.ts:50-52`).
  - Why this matters: a whole-file copy every 10 seconds during calls is a load on the call itself, on the disk of a Pi and on a slow home link. The receiver also has to swap a file that its own service holds open.
  - Question for planner: which mechanism finds the changed pages, how is the received file put in place atomically under an open service, and what was measured on a Pi with a call running?

- **H7** — TLS between self-made keys is assumed to be available without a certificate step. `node:crypto` can make key pairs and read an X.509 certificate, but has no function to create one, and a Node TLS server needs a certificate to present.
  - Draft location: lines 64-65 ("a key pair each machine makes for itself", "no home-made encryption").
  - Evidence: no package manifest contains a certificate library, and the research brief records "no TLS on any listener, no pinning" (its line 16).
  - Why this matters: the choices are a new dependency, a bundled or system `openssl`, or hand-written certificate encoding, which strains "no home-made encryption". Clocks count too: a Pi has none that runs without power (`packaging/pi/first-boot:218` in the `pi-kit` worktree), and certificates have dates.
  - Question for planner: what creates the certificate on Linux, macOS and Windows, what exactly is pinned, and has mutual pinning been shown to work in Node 24 with a wrong clock?

- **H8** — "The newest number it knows" is assumed never to go backwards. A restored backup takes it back.
  - Draft location: lines 43-45 and 89-90 (changing main is left to pack and unpack).
  - Evidence: the move number would live in the registry, which pack and unpack copy (`lifecycle/install-pack.ts:275-300`). A copy has the same `instance_id`, so it counts as the same install. Today's guard is a separate hold on numbers (`settings/standing.ts:20-39`), and `where answer` releases all held numbers at once (`settings/standing.ts:71-77`).
  - Why this matters: a main restored from last week believes she answers on main, and the next move can issue a number the Pi has already seen with another meaning. It may also have forgotten a removed machine's removal, or a joined machine's key.
  - Question for planner: how does a restored main find out that moves happened after its backup, how do `numbers.held` and `where answer` fit the new rule, and can a removed machine get back in this way?

## Unresolved tensions

- **U1** — The move says the old machine takes no new calls, and also that new calls ring there as usual.
  - Draft location: lines 49-50 against 53-54.
  - Tension: under step 5 a busy line may never become empty; under step 4 callers are refused for up to two hours. After ten minutes new callers "are being connected", but the numbers move only after the last call ends, so for up to 110 more minutes there is nowhere to connect them. The existing drain does not fit: it works only for a receptionist being removed (`core/live-removal.ts:42-55`), new callers get the missed-call path (`adapters/channel/phone-plivo/adapter.ts:284, 849`), and a phone that the operator picks up for a put-through is hung up while draining (same file, line 1035), which breaks a running call. Work after the call, such as notes and the caller's card, also writes after hang-up.
  - Question for planner: minute by minute, which machine answers a new caller, what does the caller hear, may running calls still be put through, and which event marks the file as finished for the last copy?

- **U2** — After "Answer here" her file has two histories, and the draft says only that the old machine stays off the numbers.
  - Draft location: lines 22-23 and 55-57.
  - Tension: "has not answered for 3 minutes" can mean that only the link is down. The Pi may still be in a call and go on writing her file while main starts to write its own copy. That is the merge the design is built to avoid. Rule 2 does not help, since the Pi does not know the newer number; and the line keeper binds again only when a number is not bound (`phone/line-keeper.ts:174-176`), so nothing tells the Pi that it lost the line.
  - Question for planner: when the Pi returns with calls, messages, bookings and recordings that main never had, are they discarded, shown, or brought over, and how can the page tell a dead machine from an unreachable one before a person presses the button?

- **U3** — Callers' memory is written only by main, but a call elsewhere reads and rewrites it. "Added once, by its id" describes an append, and the central record is not one.
  - Draft location: lines 29 and 39.
  - Tension: a caller's card is read, sent to a model, changed by line number and written back whole (`calls/card-queue.ts:96-113, 134-141`). Contact levels and handovers are updated in place (`handover/store.ts:144, 172-181`), and the last receptionist is overwritten (`store/install-memory-store.ts:107-115`). While main is away, the second call on the Pi does not know the first, unless it also reads its waiting list. A level that was lowered on main is still the old one on the Pi, and the level is what the policy looks up for a known contact (`policy/identity.ts:89`, for mail senders).
  - Question for planner: what exactly is sent to main (transcript, card changes or whole card), in what order do late changes apply, does a call read what is still waiting, and is a stale contact level acceptable while main is away?

- **U4** — Erasing a person and retention are promises about the whole install, and the draft adds copies, a waiting list and removed machines without mentioning either.
  - Draft location: lines 28-29, 39, 69-70; the word "erase" does not appear.
  - Tension: erasure runs on one receptionist's file and the install memory of one machine, then clears that write-ahead log (`data-handling/erase.ts:93-149`). A person erased on main can come back from an addition waiting on the Pi, because the check for an erased person reads the receptionist's own file (`calls/card-queue.ts:72, 102, 109-112`). An offline standby keeps everything, including recordings that travel separately. A removed machine keeps it for good. D157 (1) says the caller's number is in the receptionist's file "on the operator's machine, and nowhere else".
  - Question for planner: when may the page say a person is erased if a machine is offline or removed, how are waiting additions blocked, how are deleted recordings removed from copies, and does D157 need amending?

- **U5** — Copies need equal data versions, and standby machines update first. Every update with a data change therefore stops copying until main has updated too.
  - Draft location: lines 79-81.
  - Tension: once the standby is newer, main is the older one, and the draft says only what an older joining machine does. Migrations are forward-only and an older program refuses a newer file (`store/migrate.ts:68`). The new standby migrates its own copies when it loads them (`store/receptionist-store.ts:128`). If the Pi is answering, main and the Pi hold live files that each has to write, and a rollback on one side splits the versions again. "Never moves anyone to a machine of another version" also blocks moving away from a machine whose update went wrong.
  - Question for planner: what is the order when the Pi answers some receptionists and main others, how long may copying be off before the page warns, and does "Answer here" work during a version difference?

- **U6** — The key lives 15 minutes, but the device file is written well before the machine first asks for it.
  - Draft location: lines 14-15 and 66-68.
  - Tension: writing the card, carrying it, and the first start with packages, a network and a clock (`packaging/pi/first-boot:218-219` in the `pi-kit` worktree) come before the join. A longer life for exactly this case is a longer life for a plain-text secret on a removable card. It is also the case where the second person step is left out, so whoever reads the card first joins and receives a copy of all conversations, with nobody asked.
  - Question for planner: what life does a device-file key have and from when does it count, what limits it if the card is read by someone else, and what does the person see and do when it has expired on a device without a screen?

## Convention violations

- **C1** — The draft does not say who may approve what, and where, once there are two machines. The approval rules are written for one computer.
  - Draft location: lines 14-18, 35-36, 66-68.
  - Convention: D41 (changes of adapters, tokens and entering keys need a person), D110 (a signed-in person approves in the browser; AI clients only ask), D133 (a browser on the computer Cardea runs on opens signed in), and the control-surface rule D27 (every operation on the CLI, API and MCP).
  - Tension with it: joining, moving, removing, "Answer here" and sending keys beforehand are not classed as approval-required or not. Skipping the second step gives a machine all conversations on a credential alone. A Pi runs its own operator listener, so under D133 any browser on it could open signed in, with its own approvals table, while main has another. A change "passed to the Pi, done there" arrives as a machine's request, and nothing says how the Pi knows that a person on main approved it. API tokens and browser sessions are per machine (`home/token.ts:488, 706`).
  - Question for planner: which of these operations are approval-required on each surface, does a joined machine have a page and approvals of its own, and what proof of a person's approval travels with a change sent to another machine?

## Posture mismatches

Clean. Accounts, prices and other people's machines are outside the draft (D8, D89), it keeps one walled install (D10, D58), and it puts the connection behind an adapter. D140's list of separate Cardeas on one computer is not touched by it.

## Notes

- D132 (proposed) says two machines cannot see each other, so who answers is the person's word. This draft replaces that for joined machines and does not list D132 as amended.
- The planned test with two installs in separate network rooms on one computer cannot show H1 (real carrier behaviour), H6 (a Pi's disk and link) or a wrong clock (H7).

## Out of scope (this pass)

No solutions, no scores, no gate. Each finding ends with a question; the planner revises the draft or records an accepted deviation before stories are written.
