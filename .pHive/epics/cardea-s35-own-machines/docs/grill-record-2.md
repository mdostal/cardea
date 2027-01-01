# Grill Record — cardea-s35-own-machines, second pass

**Source draft:** `.pHive/epics/cardea-s35-own-machines/docs/design-discussion.md` (third version, 30 December), with the 25 stories, D201 to D211 and the changed stories of `cardea-s41-test-first`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass, checked against the code)
**round_number:** 2
**unresolved_count:** 0 (20 when written)
**Generated:** 2026-12-30T12:55:00-06:00

Draft lines are lines of `design-discussion.md` unless a file is named. Code paths are below `apps/receptionist/src/` unless they start with another folder. Read only; nothing was run, no carrier, second machine or browser was asked. Findings are most serious first within each category.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 10 findings
- Unresolved tensions: 6 findings
- Convention violations: 1 finding
- Posture mismatches: 1 finding

## Vocabulary mismatches

- **V1** — LIVE as the mark of a machine contradicts "Live", which on the page already means a conversation going on now.
  - Draft location: lines 55-57, 73-78; `s35-machines-page.yaml:11`.
  - Reference: `apps/operator-ui/src/app/routes.tsx:83` (the screen "Live"), `apps/operator-ui/src/records/LiveRow.tsx:33`. The operator's own words were dev and prod. The page also says "calls: 8 measured", "meetings: 48 estimated" and "not guarded yet" (line 163), which do not say what is measured or what is not guarded.
  - Question for planner: which two words does the page use for the sides, so that "Live" keeps one meaning, and what full sentences stand behind "measured", "estimated" and "not guarded yet"?

- **V2** — One thing has four names: "company", "home", "install" and, on the page today, "organisation" or "separate Cardea".
  - Draft location: lines 22, 59, 66, 88, 111 ("Give Ada a Cardea of her own").
  - Reference: D140 ("Separate Cardeas", "Add an organisation"); `where/new-home.ts:1`.
  - Question for planner: which one word does the operator read in the menu, the switch, the command and the messages?

## Hidden assumptions

- **H1** — Who is asked for a sign-in code when a page is opened from another machine. Kept in ticket PANT-4558.

- **H2** — The draft assumes the "go" is received when it is sent. It is timed by the receiver's clock, so a late one still counts, and two machines can answer.
  - Draft location: lines 209-215; `s35-one-runs.yaml:15`.
  - Evidence: the sequence is `gone`, go sent, line cut, bytes held back in the connection, the old machine waits about three minutes, sees its own address at the phone company and answers again (line 220), the line heals, the go arrives. For the new machine it is seconds old. It points the numbers at itself and starts "all other work". The old one works until its next reading, up to a minute, and for a home without numbers there is no reading. The minute to spare covers a short delay only. A clock that stands still while a computer sleeps, as on a Mac or laptop, stretches the two minutes in the same way.
  - Why this matters: this is the one failure the design exists to rule out, and line 235 says "never two".
  - Question for planner: what ties a go to a moment the receiver itself began, and does the test of all orders include delayed and repeated messages and a sleeping computer, not only cuts and restarts?

- **H3** — The draft assumes that only whole homes cross between the sides. One receptionist crosses today with all its conversations.
  - Draft location: lines 80-93; `s35-test-copy.yaml:16`; `s41-role.yaml` (a home of the other side does not start).
  - Evidence: `receptionist.restore` and `where receive` put one receptionist into a home that exists, and the restore **writes this home's identity over the copy's** (`lifecycle/backup-restore.ts:416-436`). So line 88, "Cardea already refuses a database of another install", does not hold on this path. `where move` does the whole trip over SSH (`where/move.ts:1-14`), and a new server set-up uses it (`where/install-on-server.ts`). The home's side file is right in both cases, so the start check says nothing. No story names `where move`, `where receive` or a restore of one receptionist. The mark on backups comes with `s35-pack-whole` (line 14 there), in slice 3, two slices after the first test copy.
  - Why this matters: test talks can enter a live company, and a live receptionist with callers and memory can enter the test machine, by commands that exist and are documented.
  - Question for planner: which paths carry one receptionist or one backup, and which story of the **first** slice makes each refuse the other side?

- **H4** — "One sign-in" assumes that the operator's browser is on the first live machine. In the present set-up the live companies run on a small computer without a screen.
  - Draft location: lines 169-177; `s35-one-sign-in.yaml:9`.
  - Evidence: line 176 gives a local address "on the computer of the door" and otherwise the other machine's private address "if it has one". From a desktop or phone the first does not apply, and the test machine needs a private address of its own, which no story sets up. Sessions belong to one home (`home/token.ts`, research brief line 56), and the machine that is the door holds several homes. Nothing says which home shows the list of all machines, what happens when that home moves, or how the door is chosen again when that machine dies.
  - Question for planner: walk it through from a desktop that runs no Cardea: which address is opened, which program answers, and what serves the page after the company behind it has moved?

- **H5** — A pass is assumed to protect the live phone lines. By the plan's own rules it can be given without one phone call.
  - Draft location: lines 153-160; `s41-phone-check.yaml` ("no test number, then the pass says no phone call"); s41 design, "What is checked".
  - Evidence: a test copy has no phone, calendar, mailbox or meeting sign-in (line 109), so the first passes cover none of them. The phone company and put-through are stand-ins there. The live machine's own check after an update asks only whether the service answers. All homes of a program folder update together (`update/group.ts:1-9`), so a wrong pass reaches every company in one night. The same computer builds, judges and signs (line 155).
  - Question for planner: which kinds of failure can a pass not see, is that said on the page, and what keeps all live companies from taking a wrongly passed version at the same moment?

- **H6** — "A lost test machine is struck off, and live is untouched" assumes that nothing on it matters to live. The draft puts live keys there.
  - Draft location: line 180 against lines 128 and 385; line 371 speaks of a stolen Pi in general.
  - Evidence: the default copies the live keys of models and speech. Secrets are a plain private file on the card (`home/token.ts`, `secrets.env`), and no story encrypts the card or narrows a key. The thief can use the keys, spend the account's money and exhaust its limits, which stops live calls; replacing the keys interrupts live too. With a test connection, the phone keys reach every number of the account (research brief line 58), and "only our own code" (line 361) does not bind a thief. `s35-join.yaml:17` lists keys to replace only for a machine that runs a company, and that story comes in slice 4.
  - Question for planner: does a test machine get keys of its own by default, and what does the first slice show and do when a test machine is lost?

- **H7** — "The phone company is the witness" assumes that all numbers move together. They are pointed one after the other, each with its own application.
  - Draft location: lines 213-226.
  - Evidence: `phone/start-hook.ts` binds in a loop, and `adapters/numbers/plivo/adapter.ts` (`bind`) names one application per number and route. If the new machine dies between two numbers, rule 3 is false because one number has moved, and the new one has no `answers` record. Both stand back. The table has no row for it. Another row is missing: the check fails after the numbers moved **and** the line is cut, so the new one gives up, cannot say so, and the old one sees the new address and stays off (line 221). Then the whole company is silent until a person looks.
  - Question for planner: who answers which number in each of these two cases, and how does the operator learn that nobody does?

- **H8** — The first slice assumes that the other machine must fetch a program, tools, Chrome and a way in from the internet. A test copy that is talked to in the browser needs only a Cardea that runs.
  - Draft location: line 335; `s35-test-copy.yaml:8` depends on `s35-fetch`; `s35-fetch.yaml:9-18`.
  - Evidence: `scripts/install --release` already fetches a signed, compiled release for the machine it runs on. The rest of `s35-fetch` concerns moving a company: three free addresses, other homes there, Chrome, unpublished archives. In turn `s35-test-pi.yaml:9, 11` needs the card of PANT-4139, which is not merged and is in no `depends_on`.
  - Question for planner: what of `s35-fetch` does a test copy need on a Pi where Cardea was installed by the existing script, and is the card a condition of the first slice or not?

- **H9** — "Measured" assumes the load test finds how many fit. It tries fixed steps and stops.
  - Draft location: lines 55, 192-195; `s35-machine-facts.yaml:12` ("calls and meetings say measured").
  - Evidence: the parts are 1, 2, 4 and 8 calls and 1 and 2 meetings (`cardea-ops:scripts/load-test.mjs`, `PARTS`), against stand-ins for the phone company, listening, model and voice. "8 measured" can mean "the test ended there", and a figure such as 48 meetings can never become measured. A page could then show fewer after measuring than before.
  - Question for planner: does the page show "at least", "gave way at" or a limit, and does it say that the services were stand-ins?

- **H10** — Several tests would pass on a bad result.
  - Draft location: lines 351-356.
  - Evidence:
    - `s35-test-copy.yaml:11` searches files for marked words that must stay. An empty copy passes, and so does an identifier, a hash or an encoded value that leads to a live account. No line asks that every marked word that **should** go is there.
    - `s35-one-runs.yaml:18` asks only that no order lets two run. A module that never lets anybody run passes.
    - `s35-move-home.yaml:12` accepts "waits for a person" at every step without naming at which steps that is right, so a move that always gets stuck passes.
    - `s35-test-pi.yaml:12` wants the live data "byte for byte unchanged", while line 13 lets live calls arrive meanwhile. The two cannot be told apart.
    - `s35-one-sign-in.yaml:12` never opens the page without a ticket (H1).
  - Question for planner: what is the expected result for each row of the failure table, and which positive check stands beside each "nothing was found"?

## Unresolved tensions

- **U1** — The operator asked for a simple thing soon; the plan has 25 stories, 13 of them "high", and the first slice is 7 stories, 6 of them "high".
  - Draft location: lines 331-346; `epic.yaml:26, 29-160`.
  - Tension: useful after days against a finished page, one sign-in and general fetching first. Line 343 says it works by command after `s35-test-copy`, but that story already waits for all of `s35-machine-facts` (a key that can start nothing else, measuring, renaming, messages for a later adapter), `s35-fetch` and `s41-role`. `s35-test-copy` itself holds copying again with a comparison, several receptionists and the reverse refusals. A tunnel to a remote page exists today (`where/move.ts`, `TUNNEL_PORT`).
  - Question for planner: which acceptance lines of these seven stories are needed for the first talk with a copy, and which can move behind it?

- **U2** — The order does not follow the order of what was asked: install, link, see what the device is and what runs where, switch on.
  - Draft location: lines 12-14 against 333-340.
  - Tension: seeing what runs where is a page behind five other stories. "Switch on", a move between live machines, is behind six more. Three companies already moved by hand in an afternoon, so slice 3 (8 stories) replaces a rare task, while Mac, one token, standing copies and passing callers on (slices 4 to 6, 9 stories) answer nothing in the two orders except "one token". Yet they are part of the same `done_when` (`epic.yaml:27`), so the epic cannot end without them.
  - Question for planner: which slices belong to this epic's end, which become epics of their own, and can a list that only shows machines come before the switches?

- **U3** — Live is to take only passed versions, but a repair for a broken live line must not wait.
  - Draft location: lines 156-160; `s41-pass.yaml` (one day after the pass; set hours).
  - Tension: a fix that passes at 06:00 waits a day and then for 02:00, 44 hours in all. The only way past it, `--untested`, is described for a version without a pass, not for one that passed an hour ago. The day is counted by the live machine's clock against a date written elsewhere, and a Pi has no clock that runs without power.
  - Question for planner: how does a person put a passed repair on live at once, and what does a machine with a wrong clock do?

- **U4** — From the first slice there is a test machine, but nothing keeps an untested version off live until slice 2.
  - Draft location: lines 162-163, 336.
  - Tension: the page will show TEST and LIVE while live still takes every new version within the hour (`update/services.ts:270-273`), before or together with the test machine. The draft's answer is the words "not guarded yet". A setting that installs nothing by itself exists (`update.mode notify`, `operations/ops/update.ts:8`), and the plan does not mention it. Older versions, which `s41-try-release` installs on the test machine to update from, do not know the mark and load everything.
  - Question for planner: what do the live machines do about updates between the first slice and `s41-pass`, and what guards the test machine while it runs a version from before the mark?

- **U5** — Conversations stay on the test side, but the draft follows only copies that Cardea makes.
  - Draft location: lines 82-93, 113.
  - Tension: move, unpack, restore, standing copy, outside memory and "improve for others" are named. Not named: the scheduled copy of backups and recordings to outside storage (`lifecycle/storage-copy.ts`), beyond "backup place" in a list; what the model and speech companies keep under the **live** account whose keys are used; results and transcripts that `scripts/try-release` brings to the build computer; and a browser that keeps pages of both sides, where a local port freed by a removed test machine can be given to a live company and brings its stored sign-in and page data along.
  - Question for planner: is "stays on the test side" a promise about Cardea's files or about every place, and what is said about each of these four?

- **U6** — A test connection must ask the live side, and live must be reachable only from its own side.
  - Draft location: lines 138-143, 289-291; `s35-test-connections.yaml:11, 17`.
  - Tension: live calls every minute, and a missing answer means "wait and do nothing". It is not said whether the question is asked once at set-up or again at each start. Asked once, a number that later goes live is in use twice; asked at each start, the test line stops whenever live is away. A taken-over test machine may also ask about one number, address or calendar after the other and learn which are in use. `s41-phone-check` needs a test number, but names no dependency on `s35-test-connections`.
  - Question for planner: when is the question asked, how long does a yes hold, and how many questions may a test machine ask?

## Convention violations

- **C1** — The list of all companies on all machines is put into the Settings of one company, against D10, D58 and the narrow rule of D140.
  - Draft location: lines 52, 70-71, 183-185; D201, D210.
  - Convention: D140 (3) shows other installs only to a whole-install browser **on the same computer and account, with no proxy between**; every other caller gets the answer of a computer with no other install. The draft says D201 keeps to "where D140 shows them" and also shows the list to the one sign-in, which may be a phone. D210 says it amends D133 and D140, but not which condition falls. Since that session can open every company, whoever holds one paired phone of the first machine holds all of them, including companies that belong to somebody else.
  - Question for planner: which exact conditions of D140 (3) and D133 are dropped, must a person choose "for everything" when a device is paired, and can one company be kept out of the shared sign-in?

## Posture mismatches

- **P1** — Standalone first and easy to stand up (D9) is departed from without a reason: a general machine manager is built before the smallest form is tried.
  - Draft location: lines 278-291, 331-340.
  - Posture reference: D9, D29 (wrap what exists). The SSH in use runs one command, takes input and returns at most 64 KB of text (`where/host.ts:29-30`); the draft describes it as something "Cardea uses already" (line 29), while a private line in both directions with messages, a restricted key, file transfer and a forwarded page is new work. The plan prices the one-time key as "the largest single piece" (line 348) but not this.
  - Question for planner: which parts of `machine_link` does the first slice really use, and could the existing remote command carry a test copy until a second use needs more?

## Notes

- Claims checked and found right: every start points the numbers at itself (`phone/start-hook.ts`, `phone/line-keeper.ts`); Plivo's application has the same name on both machines and `boundTo` is not filled; `where.moved` lies in the database it protects (`settings/standing.ts`); a folder offers its highest version and a release page only its latest (`update/source.ts`); one fixed agent name on a Mac (`scripts/install`, `write_agent`); three free ports (`tunnel/tailscale-funnel.ts:11`); a pack drops approvals and keys (`lifecycle/install-pack.ts`).
- Writing the copy into an empty home from a list, and not by copying and deleting, answers the danger of live connections in the copy. H3 and H6 are what is left of it.
- What the first talk with a copy on the second Pi rests on, by the dependencies in the code and not by those in the stories: the mark with its short list of adapters and the start check (`s41-role`), a copy of one receptionist by command (`s35-test-copy`), and the trial (`s35-test-pi`). Everything else in slice 1 makes it more comfortable.
- `s35-read-line.yaml:15` tests the hour after a move, but the story is built before a move exists.
- Not checked: whether Google accepts the moved Chrome profile, how late Plivo applies a change, and the branch of the card beyond its file names.

## Out of scope (this pass)

No solutions, no scores, no gate. Each finding ends with a question; the planner revises the draft or records an accepted deviation before stories are written.
