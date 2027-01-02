# Design discussion: one Cardea, every company inside

Second version, 31 December 2026, changed after the [grill](grill-record.md); the answers are in section 13. Nothing is built. The evidence with file and line is in [research-brief.md](research-brief.md).

## 1. Goal

One address, one sign-in, one app icon. The page opens with every company of the operator, and the company is changed in the page: no new tab, address or code. A new device types one code once. It is still signed in after a restart of the app, of an install and of the machine.

Each company keeps its own service, folder, databases and keys. No answer, page, stream, notification, search or token mixes two. An install with one company looks and works as today.

First slice: three companies of one operator on one Linux machine, opened from a computer without Cardea and from a phone over Tailscale. **Not in it:** other machines and moving (s35), one drop-down and one face per person (PANT-4288), the design rounds, accounts and prices (D8).

## 2. What is so today

- A browser holds a bearer token per install in its own storage. There is no cookie in Cardea.
- The page asks `/api/...` at the root of its address, and keeps its choices under fixed names. Two companies at one address would write over each other.
- From another device no company learns of another (D140 (3)).
- The address adapter publishes one listener per name and port, and refuses a second one at 443.

## 3. The ways compared

Days are days of the build thread, one story at a time. The writing itself is under two hours for the whole slice. The days come from the full local check, review, repair and the walk on real devices. They are estimates, not measurements.

| | Proposed: the door | (a) Several addresses, one page | (b) One install is the door | (c) One process, several homes | (d) Door gives tickets, browser keeps one cookie per company | (e) No service: Tailscale splits paths |
|---|---|---|---|---|---|---|
| **What it is** | A small service forwards to each company | The page of one talks to the others | As the door, inside company A | One program opens three homes | The door signs in, the browser then talks to each | One name, a path per company, one code written into all three homes |
| **Breaks today** | Page paths and storage names; push; update passes the unit over | The page rules allow only its own address; no CORS; Origin and WebSocket checks; an answer of two companies in one page | The same as the door, and D10: A's process holds the way into B and C | State kept once per process (approvals, channel salt, memory, sign-up links); one unit, one port, one update | At three addresses the app leaves its own scope. At one address it needs the door's forwarding anyway | Page paths and storage names; push; the adapter knows only `/`; no path split without Tailscale |
| **Days until the operator can use it on a phone** | 2 to 2.5 | 2 to 3 | 2.5 | 10 or more | 3, or 2 with three addresses | 1.5 to 2 |
| **Stolen device reaches** | All companies it was added to, until removed **once** | All; removed three times | All; removed once | All; removed once | All; the door must take back each cookie | All; removed by a command that writes three files |
| **Fault in one company's page reaches** | The others: it holds the door's token, as an install's page holds its own today | The others: it holds all tokens | As the door | As the door | At one address the others; at three nobody | The others: it holds all tokens |
| **An install restarts or is down** | The others go on; the page says which one is away | The others go on, but the page itself is gone if it came from that one | **A down: no company opens** | **All down, phones too** | As the door | As the door, with an empty error page |
| **Update** | The door must join the group update | Nothing new | A's update shuts the door | One update, one risk for all | As the door | Nothing new |
| **Later, other machines** | The door forwards there | Every page needs every address | Breaks when A moves | Does not help | As the door | One machine only |

**(a)** gives up the page rules that keep caller text harmless. **(b)** saves half a day and makes one company the landlord of the others; it dies when A is moved or removed. **(c)** throws away the wall that exists. **(d)** has the only real advantage in one place: three addresses are three walls in the browser. The operator asked for one address, so that wall is given up in every way that meets the goal.

**(e) is the honest rival.** It is about half a day quicker and nothing new can fail. In the browser it is as safe as the door. It is not taken for three reasons: no list of devices and no single removal, a company added later needs a new code on every device, and it ends at this machine. It stays the way back: the first story is the same for both. If the door cannot pass the mixing test of story 3 by Sunday evening, (e) is built instead.

## 4. The recommended way: the door

A small service of its own, outside every company. It shows the page, asks for one code, and passes each company's calls on.

1. **It serves the page itself.** Installs only answer calls. From an install it passes API answers, streams and sockets, never a web page.
2. **`/ui/c/<tag>/`.** The app's manifest is bound to `/ui/`, so the installed app stays one app. The tag is random, never the name, never used again. **Only the path chooses the company**: no header, no stored choice, no body.
3. **A bearer token, no cookie.** The device keeps one token of the door in the browser's storage and sends it as the page sends an install's token today. Storage is separated by port, a cookie is not: a neighbour on another port would receive it (H1). So the rule "never a cookie" stays, and no new protection against forged requests is needed.
4. **One session per device and company.** The door opens it in the install under the device's own number, and puts it in place of its own token. That number stays the same for the life of the device.
5. **Nothing it passes on is "this computer".** Two independent signs say so: a forwarding header, and a mark in the session that the door opened it. Either one is enough to refuse.
6. **A new page load on every swap.** Nothing of the first company survives in the second.
7. **No notifications and no offline page at the door in this slice.** No service worker is registered there. That takes away the wrong click (H2), old pages after an update (H8) and doubled messages. The page says: "Notifications still come from each company's own app."

**Joining.** `cardea door add <company folder>` makes a key of 32 random bytes. The install keeps its digest, the door the key, both in private files. The key opens and ends browser sessions with a device's name, whole install, never admin. Nothing else. Deleting the digest ends every session the door made.

**What the door keeps:** companies (tag, name, loopback address, key), devices (digest of the token, number, label, dates, tags), removals still owed to a company that was down. Company sessions are in memory only. No caller, conversation or setting. Its log has method, tag, route name and status.

### What is checked, by kind of request

| Request | Host is its own | Origin | Token of the door | Then |
|---|---|---|---|---|
| Page, files, manifest | yes | not asked | no; they hold nothing | from the door's folder |
| Code typed (`POST`) | yes | must be there and equal | no | 5 wrong ones lock for a minute |
| `GET`, streams, recordings, pictures | yes | equal if it is there | yes | session put in, passed on |
| `POST` and other changes | yes | must be there and equal | yes | the same |
| Sockets | yes | must be there and equal | in the first message, within 5 s | the door replaces the token in that message, then passes frames |

`Sec-Fetch-Site: cross-site` is refused wherever it is sent; a missing one decides nothing, as in an install today.

**Which calls pass** is a list of exact routes with their method, not beginnings. A company path with `%`, `//`, `\`, `;`, `.` or `..` as a part is refused before it is matched. A test builds the full listener of an install, takes every route of it, and fails when one is neither on the list nor on the list of refusals. Operations pass by name against a list of refusals.

**Refused at the door, with a sentence where it is done:** sign-in, "add a device", "this computer" and the list of installs of an install; Google consent, also when an approval would start it: the install knows the session came from the door and says so before the button; the Meet side panel; API and MCP tokens; `where.move`, `where.service.install`, `operator_address.set`, `update.apply`.

**Limits.** A request body is passed on as it comes, at most what the install takes. Streams and sockets hold back the sender when the receiver is slow, so an install sees a slow phone as it does today and its own limits hold; at most 256 KB wait per connection. 32 streams and sockets per device. Target: under 120 MB of memory idle and with three streams and a talk; measured in story 5.

## 5. The flows

**First device.** On the machine: `cardea door add` per company, `cardea door start`, `cardea door address`, `cardea door code`. Open the address, type the code, name the device. All companies are there. On an iPhone: first the icon, then the code inside the app, because app and Safari are two devices. The page says so before the code.

**Second device.** `cardea door code` again. A signed-in device cannot make a code.

**The computer Cardea runs on.** Nothing is taken away: each company's own page opens there without a code, as today (D133), and its list of the companies on this computer stays (D140). The door is one more address beside them and always asks for a code. A code from the page of that computer comes with slice 2.

**Swap.** Press the company at the top, choose another. Same window, same part of the app. While a talk or a half-written answer is open it asks first. The app opens next time with the company used last on that device.

**Restart.** App: the token is in its storage. Install: the page says "Example Studio is starting again" and goes on by itself; the others notice nothing. Door: devices are in its file; it asks for a session again at the first call. Machine: the services start by themselves.

**One install down.** Its row says "Not running". Its page opens, says so and offers the others. The door answers with a code of its own, so the page does not take it for the company's answer.

**How long.** 30 days from the last use, a year at most. On use the door renews the sessions of all companies of that device that end within 7 days. A 401 from an install is repaired once, silently; "removed" has an answer of its own and is never repaired.

**Removing a device.** On the page at the door, "Devices" is the door's own list, with calls of its own: list, rename, remove. Remove refuses the token at once, closes streams and talks, and ends the session in every company. A company that is down goes on the list of what is owed; the door tries again until it is done. Nobody can use that session meanwhile: only the door had it. The same by `cardea door devices remove`. One signed-in device may remove another, as today. A device removed on a company's own page stays out of that company only, and the door shows it as such.

**Removing a company.** `cardea door remove <company>`: key and digest go, its sessions end, its row goes. Its service and data stay.

**Going back.** `cardea door stop --for-good` ends every session it opened, then stops and gives the address back. The companies' own addresses never changed.

**One company, no door.** Same address, code, storage names, worker, push and menu as today. A test of story 1 holds this. A door with one company shows no menu.

## 6. Trust boundaries

- **Between companies on the machine:** the walls of today: processes, folders, databases, keys. All run under one account, so a program that was taken over could already read all three. The door is one more program that could be. It has no route on a public listener and does not start when Funnel is on for its port.
- **Between companies in the browser: no wall by the browser.** One address is one origin. A script that got into the page could ask for every company and take the token. Against that stand: one page program, from the door's folder; no inline and no foreign script; the page may talk to its own address only; caller text shown as text; no page from an install. This is the price of one address (D256).
- **A stolen, unlocked device** can read, answer, approve and enter keys in every company until removed, once. It cannot read a key, add a device or get admin rights.
- **The key of a company at the door** lies in a file of the same account that can read that company's folder already. Its use is written down: the install records joining, each session opened by the door with the device's label, each removal and the end of the key. Its Devices page says "through the shared page".
- **Approvals** are made and decided inside one company. The record names the device's number and label, and the label is kept there also after the device is removed.
- **Who hears of other companies:** only a device signed in at the door. An install's page and API do not know that a door has others.

## 7. What carries over

- Nothing is switched off. Each company's address, code, icon and push go on until the operator removes them.
- **The address is chosen once and is meant to last:** name and port of the machine. The door takes the first free port of 443 and 8443 to 8449, or the one given with `--port`, and says before it takes it that icons belong to it. It never moves by itself.
- Links in messages, briefs and notes go on opening the company's own address and its sign-in. Said on the page at the door, mended in slice 2.
- One new icon and one code; the old icons go by hand.

## 8. Risks

| Risk | Against it |
|---|---|
| The door counts as "this computer" | Two signs, and a test through a real forwarded connection for each route that asks |
| Two companies mixed | Two installs with the same receptionist name and marked words in each: every route, both streams, both sockets, storage |
| The door dies | Phones, meetings and bookings go on. systemd starts it again. The companies' own addresses work |
| A new route passes unseen | The list test above |
| An update leaves the door behind | It stops first and starts last in the group update; a test updates and takes back |
| Delay of live sound | Measured with and without the door; more than 20 ms more is a fault |
| Slow phone line | A test with a slow reader: the install drops as it does today, memory at the door stays flat |

## 9. PANT-4558

Not needed while the door asks every device for a code. Needed before it opens for anybody without one.

## 10. Questions, with the default taken

1. **How long is a device signed in?** 30 days from the last use, a year at most.
2. **May one address stand for all companies, knowing section 6?** Yes. Whoever needs a harder wall leaves that company out.
3. **Does every device get every company?** Yes in this slice; the list per device is stored from the start.
4. **May a signed-in device add another?** No.
5. **Which company opens first?** The one used last on this device.
6. **What is it called on the page?** Nothing. The operator reads "companies" and "devices".

## 11. Decisions to record

The numbers D216 to D249 are kept for two other plans.

- **D250** One page for all companies of one operator, through a door outside every install. The wall of D10 and D58 stays; no answer spans two. Amends D140 (3) and D210 for a device signed in at the door.
- **D251** The door holds no data of a company: a list, a key per company that opens a normal browser session, the devices.
- **D252** The door's sign-in is a bearer token, as an install's. No cookie. 30 days from the last use, a year at most.
- **D253** The company comes from the page's path alone. Changing it loads the page anew. Storage and locks are per company.
- **D254** The door always asks for a code, and nothing it passes on counts as this computer. D133 holds for each company's own page.
- **D255** API and MCP tokens stay per company and are refused at the door. Door commands are excluded from both in writing (D27).
- **D256** At one address the browser puts no wall between companies. Accepted, with the conditions of section 6.

## 12. Order

What the operator can hold in the hand comes as early as it can.

| # | Story | Done when | Needs |
|---|---|---|---|
| 1 | `s51-page-knows-its-company` | Under `/ui/c/<tag>/` all calls, sockets, storage names, lock and pop-out belong to that company, and no worker is registered; under `/ui/` nothing changed | none |
| 2 | `s51-install-knows-the-door` | A key opens, renews and ends a session per device; a removed device stays out; nothing from the door is this computer; Google consent is refused before the button | none |
| 3 | `s51-door` | On a private address: one code, one token, forwarding, sockets; the mixing test and the list test pass | 2 |
| 4 | `s51-swap` | The menu, the last company, "Not running", the question while talking, Devices with one removal | 1, 3 |
| 5 | `s51-door-stays-up` | Start after a restart, group update and way back, doctor, going back, sound and memory measured | 3 |
| 6 | `s51-walk` | From a computer without Cardea and from a phone-sized browser: one code, all companies, back and forth, each restart, a device removed | all |

1 and 2 are built side by side. After 4 it can be shown over the private address. Built from Thursday 31 December; for the operator Monday 4 January in the evening, at the latest Wednesday 6 January.

**Slice 2:** notifications of all companies at the door with one worker that knows them all, tried on a real iPhone before it is built; links in messages open the door; connecting Google; a code from the page of the computer it runs on; adding a company from the page; a count beside each company, never a text.
**Slice 3, machines:** the list and the switch of s35, then a company on another machine behind the same door (D205).
**Slice 4:** one face per person (PANT-4288), then the three design rounds.

## 13. Answers to the grill

| Finding | Answer |
|---|---|
| H1 cookie and ports | Changed: a bearer token in storage, no cookie |
| H2 click on a notification | Changed: no push at the door in this slice |
| U1 removed once | Changed: the door has its own device list and calls, on the page and by command (stories 3 and 4) |
| U2 Google through an approval | Changed: the install knows the door's session and refuses before the button (story 2) |
| C1 a terminal at the own computer | Kept and bounded: each company's own page there opens without a code as today; the door is an addition. A code from that page is slice 2 |
| U3 order and days | Changed: the address comes with story 3, push and update are not in its way |
| H3 checks refuse ordinary requests | Changed: the table in section 4 |
| H4 beginnings of paths | Changed: exact routes, odd paths refused |
| H5 the inventory misses routes | Changed: the test takes the routes of the full listener; operations that act on the machine are refused |
| H6 links in messages | Accepted for this slice, said on the page |
| H7 life of a session | Changed: one number for life, renewal for all companies, "removed" apart from "expired" |
| U4 owed removals | Changed: kept in the door's file; going back ends what it opened |
| H8 which worker answers | Falls away with push |
| H9 slow lines and memory | Changed: holding back, limits, a measure in story 5 |
| V1 name of a device | Changed: the label is kept in the company's record |
| U5 comparison with (e) | Corrected in section 3, with the day on which (e) is taken instead |
| H10 permanent address | Changed: chosen once, asked before, never moved |
| P1 the key leaves no trace | Changed: the rows in section 6 |

## 14. Scale

Large for the page and the listener, small in code. One new service, two new routes in the install for the door, no database migration, one new private file per joined install, two for the door. No change to phone, meetings or public listener.
