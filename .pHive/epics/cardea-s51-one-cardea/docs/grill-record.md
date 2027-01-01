# Grill Record — cardea-s51-one-cardea

**Source draft:** `.pHive/epics/cardea-s51-one-cardea/docs/design-discussion.md` (first version, uncommitted, on top of cb5d91ec5)
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 1
**unresolved_count:** 0 (18 found; each is answered in section 13 of the second version of the design)
**Generated:** 2026-12-31T13:36:40-06:00

Read in the code. One thing was run: a bare Fastify was asked six odd paths (H4). Two public texts were read: the Service Worker specification and RFC 6265. No running install, phone or tailnet was touched. "Draft" is the design discussion, "brief" the research brief. `R/` is `apps/receptionist/src/`, `U/` is `apps/operator-ui/src/`.

## Summary

From most to least serious. The number is the rank; the letter is the category. Ranks 1 to 6 are serious, 7 to 14 medium, 15 to 18 small.

| Rank | ID | Finding |
|---|---|---|
| 1 | H1 | The door's cookie goes to every other port of the same name, and whoever receives it can use it from outside a browser |
| 2 | H2 | A click on a notification of company B, while the app shows A, stays in A or opens B's conversation id inside A |
| 3 | U1 | "Removed once" has no mechanism: the Devices page revokes inside one install, by an id in the body |
| 4 | U2 | Google cannot be refused by path: approving a calendar or mail change starts the consent by itself |
| 5 | C1 | The operator's own computer, which opens without a code today, needs a terminal and a code at the door |
| 6 | U3 | Nothing can be shown on another device before story 5, so the order does not give an early look |
| 7 | H3 | The checks "on every request" refuse ordinary requests, and what Safari sends on a socket is not proven |
| 8 | H4 | A list of path beginnings lets through what it means to refuse |
| 9 | H5 | The inventory test named as the guard does not see eight of the listener's routes or any new operation |
| 10 | H6 | Links in messages, briefs and notes go on opening the old address |
| 11 | H7 | Life of the install's session, its renewal and its number after a restart are not settled |
| 12 | U4 | A removed phone can go on getting notifications while the door is off |
| 13 | H8 | One page and three workers: which worker answers the first load of a company |
| 14 | H9 | Slow links, large bodies and memory at the door have no numbers |
| 15 | V1 | "The device's name in that company's record" is not what the record holds |
| 16 | U5 | The comparison with (e) leaves out the costs found here, and counts days to different ends |
| 17 | H10 | The address chosen on the first day is permanent, and it will probably not be 443 |
| 18 | P1 | The door's key opens what D41 and D110 give to a person, and nothing records its use |

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 10 findings
- Unresolved tensions: 5 findings
- Convention violations: 1 finding
- Posture mismatches: 1 finding

## Vocabulary mismatches

- **V1 (rank 15)** — "Name" of a device means a label in the draft and a session number in the code.
  - Draft location: line 82 ("with the device's name in that company's record").
  - Code: an approval is decided by `caller.id`, the session's `ui_…` number (`R/control/ui/person-route.ts:565`, `:603`), and the operation then runs as `actor: 'operator'` (`R/control/approvals/terminal.ts`, `approve`). The label lives only in the session record, which goes when the session is revoked or has expired (`R/home/token.ts`, `revokeUiSession`).
  - Why this matters: after a device is removed, its approvals name a number nobody can resolve. That is so today; the draft calls it "unchanged" and promises more. If the number changes when the door opens a new session, one device gets several.
  - Question for planner: is the label written into the record, or is the sentence corrected? Is the session's number the same for the whole life of the device?

## Hidden assumptions

- **H1 (rank 1)** — The draft assumes that `Sec-Fetch-Site` answers the problem of other ports.
  - Draft location: line 52 ("another port of the same machine counts as 'same site' and gets the cookie too"), line 43 ("no script can read it"), line 30 ("It cannot take the sign-in away").
  - Evidence: cookies are not separated by port, for reading or for writing ([RFC 6265, 8.5](https://www.rfc-editor.org/rfc/rfc6265#section-8.5), which advises against it for services that do not trust each other). The installs keep their own addresses beside the door (line 95), and the address adapter puts them at other ports of the same name (`R/operator-address/tailscale.ts:24-26`, `:321-326`). At `127.0.0.1` every local program with a port is such a neighbour.
  - Why this matters: a page at another port cannot use the cookie from the browser, and there the check holds. But the program behind that port receives the cookie in the request. It can then call the door itself, with any Host, Origin and `Sec-Fetch-Site` it likes, since these bind only browsers. It holds the sign-in to all companies. "No script can read it" does not help, because the server reads it. The same neighbour can overwrite the cookie. This removes the main advantage claimed over (e): a bearer token in storage is separated by port.
  - The attributes are nowhere named: `Secure`, `SameSite`, `Path`, a `__Host-` name. `Secure` keeps the cookie from plain-http ports; none of them separates two https ports. `Secure` over `http://127.0.0.1` is not accepted by every browser.
  - Question for planner: what second proof, separated by port, does the door ask beside the cookie, also for the two sockets and after a restart of the app? Or does the door get a name nothing else shares? Which attributes, and what holds on plain loopback?

- **H2 (rank 2)** — The draft assumes that one worker per company is enough for a click to open the right company.
  - Draft location: line 87 ("a click opens the right company"); brief, row "Click on a push" ("Right as it is, with one worker per company").
  - Code: the click takes `windows[0]` of all windows of the address, with `includeUncontrolled: true` (`apps/operator-ui/public/notify-sw.js:60-61`), so B's worker gets the window that shows A. For a push it focuses that window and calls `navigate(url)` (`:64`). The [specification](https://w3c.github.io/ServiceWorker/#client-navigate) rejects `navigate` with a TypeError when the window belongs to another worker. The person lands in A and nothing says so. For an alert of the open page it posts `cardea:open-live` with a receptionist and a session to that window (`:73-77`), and the page of A opens it (`U/notify/CallAlerts.tsx:103-105`).
  - Why this matters: the draft names this as solved, and it is the ordinary case: one app, open, on another company. Two companies may have the same short name for a receptionist, so A can open B's id under its own receptionist. This breaks "no notification mixes two" (line 9). "A caller asks for you" is one of these pushes.
  - Question for planner: how does B's worker choose or move a window it does not control, on Chrome, Safari and the iPhone app? Is this story 1, and which test holds it?

- **H3 (rank 7)** — The draft assumes every request carries what the door checks.
  - Draft location: line 52 ("on every request: ... Origin equals it ... `Sec-Fetch-Site` is `same-origin` for everything but loading a page ... the cookie").
  - Evidence: browsers send no `Origin` on a same-origin GET. The event stream, recordings, the camera, the room picture and character models are GETs. Today's guard therefore checks Origin only when it is there (`R/control/guards.ts:240-258`) and asks for it only on a person's routes (`:94-103`); `sec-fetch-site` may be missing (`:101-102`). The manifest is fetched without cookies unless the page says otherwise, and the sign-in page needs its files before there is a cookie. `Sec-Fetch-*` is sent only to trustworthy addresses. That Safari sends it on a WebSocket handshake is not proven here; Safari before 16.4 does not send it at all.
  - Also: the page's calls say `credentials: 'omit'` (for example `U/api/session.ts:146`, `:177`), so no cookie goes with them. Neither the draft nor the brief names it.
  - Why this matters: taken as written, the door refuses its own page. Loosened during the build, the rule that stands against CSRF is decided by whoever meets the first refusal.
  - Question for planner: which of the checks holds for each kind of request (page, file, manifest, worker, GET, POST, stream, socket), and what does a missing header mean in each? For a socket, is the exact Origin enough?

- **H4 (rank 8)** — The draft assumes a path means the same to the door and to the install.
  - Draft location: line 111 ("The door passes a list of path beginnings"), line 45 ("never passes sign-in, 'add a device' and the list of installs").
  - Evidence: the refused routes lie under the same beginning as the wanted ones: `/api/v1/ui/session`, `device`, `installs`, `google` beside `approval`, `key`, `voice`. Fastify decodes before it matches: `POST /api/v1/ui/%73ession` reached the handler of `/api/v1/ui/session` (tried, 200). `//api/...`, `%2F` for a slash, `;x` and a slash at the end gave 404. `/api/v1/ui/google` is also the beginning of `/api/v1/ui/google/return`.
  - What holds: the mark of a forwarded connection still refuses "this computer" on such a request (`R/control/ui/this-computer.ts:59-69`), so no way in was found. It removes the second wall. No route the door passes answers with a redirect; the redirects are `/` and `/ui` (`R/control/ui/static.ts`), and the draft refuses pages.
  - Question for planner: exact routes with their method, or beginnings? What happens to a path with a percent sign, a double slash or dots: refused, or decoded once and sent on in that form?

- **H5 (rank 9)** — The draft assumes the inventory test sees every route.
  - Draft location: line 111 ("the route inventory test fails when a route is neither passed nor refused"), line 109 ("every route of the inventory").
  - Code: `test/control/ui/route-inventory.test.ts` builds a listener without the event stream, recordings, the three live-media routes and character models; its own list shows none of them. They stand in another file, `test/http/operator-routes.snapshot.json`, together with `status`, `openapi.json` and `health`. The address check and the certificate question are mounted from outside (`R/http/operator.ts`, `addressCheck`, `certificateGate`) and are in neither list. All operations share one beginning, so a new operation passes unseen.
  - What was checked: files are fetched by the page and shown from memory (`U/records/Playback.tsx:77`, `U/live/MediaColumn.tsx:56`), no page address of an install is loaded in a tab, and no export by download was found. With the routes of both lists the page's calls are covered, except `/health` at the root (`U/app/reachability.ts:10`).
  - Operations that act on the machine and pass today: `where.service.install` runs at once, and `operator_address.set`, `where.move` and `update.apply` are asked for (`R/control/ui/browser-operations.ts:370-386`). `operator_address.set` can be approved in the page (`R/control/ui/person-route.ts:125`) and competes with the door for a port.
  - Question for planner: against which one list is the test written? Which operations are refused at the door or shown as "at the machine"?

- **H6 (rank 10)** — The draft assumes a person comes to a company only through the page or a push.
  - Draft location: lines 7 and 62; section 9 does not mention it.
  - Code: links are built from the install's own operator address: call and booking notices (`R/channels/notices.ts:169`, `:182`, `:235`), briefs (`R/core/briefs.ts:51`), the daily brief (`R/brief/daily.ts:283`), meeting notes (`R/meetings/notes-to.ts:411`), live calls (`R/core/main.ts:1067`, `:1329`, `:1727`).
  - Why this matters: on a new device that signed in only at the door, every link in a message opens the old address and its code screen. This is the complaint the epic answers. An install is meant not to know the door's address (line 83).
  - Question for planner: does the install learn an address to put into links, and does that stay within line 83? If it waits, where is it said?

- **H7 (rank 11)** — The draft assumes a session can be asked for again without loss.
  - Draft location: lines 44, 50, 64, 123.
  - Code: an install's session lasts 30 days from sign-in and is not extended by use (`R/home/token.ts:263`, `:348`). A push subscription goes with it (`uiPushSubscriptions` skips expired ones). Google Meet panels are withdrawn by the session's number (`R/operations/ops/ui.ts:88`).
  - On the question of old sessions: `createUiSession` has no upper limit, expired records are dropped at the next write, and the limits for requests, streams and talks are per number. So nothing fills up if the door gets the same record again, and up to 30 days of dead records with doubled pushes pile up if it does not. The draft says the first (line 44) but no "done when" holds it.
  - Open cases: the door runs longer than 30 days; a device is used daily but one company is not opened for a month, so its push stops without a word; a wrong answer 401 can mean restarted, expired, removed or key withdrawn, and only the first two may be repaired silently; repeated failures from the door count against one address, 20 a minute, and then come back as 429 (`R/control/guards.ts:24-30`).
  - Question for planner: who extends a session, and does it extend for companies that were not opened? How does the install tell "removed" from "expired", and how is a person let in again?

- **H8 (rank 13)** — The draft assumes the company's worker is there when its page loads.
  - Draft location: line 87; line 42 ("Inside it nothing changes for the installed app").
  - Code: the app's base is `/ui` for every path below it (`U/main.tsx:26-27`), and the worker's scope is that base (`U/app/service-worker.ts`). A worker at `/ui/` answers any page below it with its own stored page (`apps/operator-ui/vite.config.ts`, `navigateFallback`), also `/ui/c/<tag>/` until that company's worker exists, and again after a company is removed. The served page names its files from `/ui/` (`R/control/ui/static.ts`, `page`), which a worker at `/ui/c/<tag>/` does not hold in its store. `sw.js` below a longer path is answered with the page today (`TOP_LEVEL_ONLY`).
  - Why this matters: an old page after an update, once per company; an offline app that finds no files; the whole app stored once for each company and once for the start page.
  - Question for planner: does the start and sign-in page at `/ui/` have a worker? From where are files named under `/ui/c/<tag>/`? What removes the worker of a company that is gone?

- **H9 (rank 14)** — The draft assumes passing on costs nothing but delay.
  - Draft location: line 91 ("without being kept"), line 115, line 144 ("small in code").
  - Code: the install drops sound when its own socket is behind (`R/control/ui/voice-route.ts:248`) and resets a slow event stream at 256 KB (`R/control/events-stream/stream.ts`, `STREAM_LIMITS`). Behind a door the install always sees a fast neighbour, so the waiting moves into the door, where nothing says what is dropped. Bodies go up to 8 MB (`R/operations/ops/knowledge-facts.ts:408`), and chat imports and sounds are also above a web server's usual 1 MB limit.
  - Also: at a plain `http://127.0.0.1` address a browser opens six connections to one address. Today each company has its own six; at the door all companies share them, and each open company holds a stream. Behind Tailscale's https this may not count; not tried.
  - Question for planner: what are the limits per socket, stream, body and device? How much memory does the door use, idle and with three streams and a talk, and does it fit the smallest machine beside three installs? The measure in story 6 is about delay on a good link; who measures a bad one?

- **H10 (rank 17)** — The draft assumes the address can be settled by "443 when it is free".
  - Draft location: line 98, line 96.
  - Code: 443 goes to the first install that asked (`R/operator-address/tailscale.ts:321-326`), so on a machine with companies it is probably taken, and the present companies keep theirs. A fourth publisher may find none of the known ports free.
  - Why this matters: icon, storage, workers and push belong to the address with its port. Moving the door to 443 later, when the old addresses are removed, means a new icon and push again on every device.
  - On the day itself: old icons and sign-ins go on, as the draft says. A phone with push at both the old app and the door gets each message twice, because each session has its own subscription; the draft does not say it.
  - Question for planner: which address is the last one, and is it taken on the first day? What tells the person to switch off the old push?

## Unresolved tensions

- **U1 (rank 3)** — A device is removed "on the Devices page of any company", and "the door never reads a body to choose".
  - Draft location: line 70, line 54; brief, signal "Sign out on the Devices page of one company".
  - Code: the page calls the operation `ui.sessions.revoke` with the install's session number (`U/screens/Devices.tsx`, `revoke`; `R/operations/ops/ui.ts:70-92`). The page knows which row is itself from the number it stored at sign-in, which it no longer has with a stand-in. The list is the one of that install and shows its own direct sign-ins beside those of the door.
  - Tension: passed on, the call removes the device from one company. To do more, the door must read the body or the answer of an operation, or offer a route and page part of its own. No story has it: story 2 ends one session, story 5 says "removal" without the page, story 6 walks it.
  - Why this matters: it is the promise for a stolen phone, and the main row in which the door beats (a) and (e).
  - Question for planner: which call removes a device everywhere, what does the Devices page show, and in which story is it done? May one signed-in device remove another, as today?

- **U2 (rank 4)** — Google is "not through the door", and approvals are.
  - Draft location: line 102; line 82.
  - Code: `POST /api/v1/ui/approval` starts Google's consent itself for a mail channel or a Google calendar (`R/control/ui/person-route.ts:584-602`) and shows it before (`:524-533`). The return address is built from Host and Origin (`R/control/ui/google-consent.ts:122-134`). The door sets both to what the install expects (line 52). With loopback there, the check says "ready" and Google sends the phone to `127.0.0.1` on the phone.
  - Why this matters: refusing `/api/v1/ui/google` does not close it. The person approves, says yes at Google, and ends on a dead page; the change stays pending.
  - Question for planner: how does the install know that this approval came through the door, and what does the page say before the button is pressed? Which Host and Origin does the door set: loopback or the company's own address?

- **U3 (rank 6)** — "Three days" and "testable by itself" against an address that comes in story 5.
  - Draft location: lines 150-159.
  - Tension: stories 1 to 4 make a door on loopback. The operator's wish is the phone and the computer without Cardea. Without the private address there is no https, so no installed app, no worker and no push there. Stories 1 to 4 can be shown only on the machine itself, or with a listener put up by hand, which no story allows. Start after a restart is in story 5 too.
  - The numbers: story 5 holds a service, a third kind of publisher, start, group update with way back, doctor and removal in half a day. Story 1 changes the calls, two sockets, eight or more stored names, the lock, the worker, push, the click (H2), `credentials` (H3) and the pop-out in half a day. No earlier story is given as a measure. Removal everywhere (U1) and links (H6) are in no story. Story 6 finds the iPhone's answer on the last day.
  - Question for planner: what is the smallest thing the operator can hold on the phone, and on which day? Can the address come before the menu's finish and before push? Which parts may be missing then, and in which sentence is that said on the page? Can the worker and push question be tried on a phone before story 1 is built?

- **U4 (rank 12)** — "Its push subscriptions go" against a door that may be off, and an install that may be down.
  - Draft location: line 70, line 50, line 95 ("Going back is stopping the door").
  - Tension: an install sends pushes by itself; it needs no door. If a company was down at the removal, the door owes it a message, but "what the door keeps" has no such list. If the door is stopped or restarts first, the company comes back and sends to the removed phone. Stopping the door to go back leaves all its sessions and subscriptions alive in the installs for up to 30 days.
  - Question for planner: where is the owed removal kept and who carries it out when the door is off? Does stopping the door end what it opened?

- **U5 (rank 16)** — (e) is called the honest rival and is not measured the same way.
  - Draft location: lines 24-33, 37.
  - Tension: (e)'s days are to a working address; the door has one only after 2.5 of its 3 days. "It can take all tokens away" is counted against (e), while the cookie that neighbours receive (H1) is not counted against the door. The reasons that hold are the list of devices and the later machines; the first of them has no mechanism yet (U1). On the other side (e) is not free: one code for three homes is new, a page fault can take tokens for 30 days, the adapter reads only `/` (`R/operator-address/tailscale.ts:188`), and what Tailscale does to the path is not tried.
  - Also missing: a door that does less. The table compares whole ways, not a first door without push, without update handling and with removal at the command line.
  - Question for planner: does the door still win once H1 and U1 are answered, and what would show that it does not, before story 2 is built?

## Convention violations

- **C1 (rank 5)** — The computer Cardea runs on needs a terminal again.
  - Draft location: lines 58, 60, 119; D254 (line 138); brief, signal "No terminal", which the draft does not answer.
  - Convention: D133 (locked, by the operator): whoever opens Cardea on its own computer is in, without a code. D135: a further device is added from the page on that computer. D151: no terminal and no code in the full release.
  - What the draft does: five kinds of command to begin, and `cardea door code` for the first and for every further device. The Devices page of a company at its own address could still make a code, but only for that company.
  - Why this matters: line 9 says a one-company install stays as today; with several companies the operator loses what was locked for them. That the door must not guess who is local is well argued. That the only other way is a terminal is not.
  - Question for planner: can a page that is already trusted as this computer make the door's code or let the browser in? If the terminal stays for this slice, is D133 amended in writing and asked of the operator?

## Posture mismatches

- **P1 (rank 18)** — One key opens a person's session, and nobody sees that it did.
  - Draft location: line 48, line 50 ("its log has method, company tag, status").
  - Posture reference: D41 and D110: a person decides, and an AI client only asks; D27: exclusions are written.
  - What the draft does: whoever has the key opens a browser session for any device name in that company, and such a session approves and enters keys. Programs of the same account can already read a home, so the wall does not get lower. But a code is used once and leaves `ui_session_created`; the key works for good. The draft names no audit row for joining, for a session opened by the door, or for taking the digest away.
  - Question for planner: which rows does the install write, with which device, and does the Devices page mark a session as opened by the door?

## Notes

Observations, not counted.

- **DNS rebinding** is answered by the Host check, as today (`R/control/guards.ts:75-92`), if the door's list holds only its own names.
- **This computer:** all four routes that ask go through one function (`R/control/ui/mount.ts:123`, `:130`, `:186`; `this-computer.ts:59`), and any `x-forwarded-…` header refuses. The door sets Host to a loopback name and runs in the same account, so that one header is all that is left. Two independent signs would be better than one; the draft's "anything that came with it" (the key) could be the second.
- **Admin:** a session's scopes are fixed in code and never admin (`R/home/token.ts:258`, `:343`). Nothing was found that would raise them through the door.
- **A one-company install** stays the same as far as read: with no other home the group update returns the first target itself (`R/update/group.ts:25`), and the paths under `/ui/` are kept. The promise deserves a "done when" of its own: the stored names, the lock, the worker's address and the existing push survive the update to story 1.
- **Versions:** one program folder means one page version in this slice. During an update the door serves files from a folder that is being replaced; it goes last, so it should stop first.
- **A door's unit** named `cardea-…service` is found by the listing (`R/where/service.ts`, `LIST_UNIT_FILES`) and skipped, as it names no home (`R/update/services.ts:323`). The brief says so.
- **iPhone:** that the app and Safari are two devices, and that several workers with push are unproven, is said honestly. H2 stands on top of it. A year is within what browsers allow a cookie; "30 days from the last use" needs the cookie to be set again on use.
- **Sockets:** `parseHello` refuses a first message without a token (`R/control/ui/voice-route.ts:84-85`), so page and install change together. An open talk is not looked up again by the install; only the door can end it.
- The draft begins its decisions at D250 while the decisions file ends at D215. Say what the numbers between are kept for.

## Out of scope (this pass)

Grill does not propose solutions, score quality, gate work or decide the order of repair. Each finding ends with a question for the planner; the draft is revised, or a deviation is accepted in writing, before the stories are built.
