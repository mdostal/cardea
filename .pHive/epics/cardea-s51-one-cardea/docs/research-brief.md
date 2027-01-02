# Research brief: one Cardea, every company inside

Source: the code of `dev` at cb5d91ec5, the decisions, and epic s35. No running install was opened or asked. Nothing was tried on a phone; what is not proven says so.
Paths: `R/` is `apps/receptionist/src/`, `U/` is `apps/operator-ui/src/`.

## What the operator has today

Three companies of one operator, three installs on one Linux machine. Each has its own service, home, databases, keys and loopback port, its own private address, its own code and its own app icon. From another device the menu shows one company only.

## How the operator listener lets somebody in

| Point | Today | Where |
|---|---|---|
| Kind of sign-in | A bearer token in the `Authorization` header. **There is no cookie anywhere**, and one that arrives is ignored | `R/http/auth.ts:113-126` |
| Where the browser keeps it | `sessionStorage`, or `localStorage` with "stay signed in", under one fixed name | `U/api/session.ts:43`, `:100-105` |
| Code | 8 characters, once, 30 minutes, a new one replaces the old; five wrong ones lock for a minute | `R/control/ui/pairing.ts:16-21`, `:53`, `:84`, `:105-124` |
| Life of a session | 12 hours, or 30 days with "stay signed in". Fixed at sign-in, use does not extend it | `R/home/token.ts:262-263`, `:348` |
| Reach | A list of receptionists; scopes read, read_sensitive, write; never admin | `R/home/token.ts:258`, `:343` |
| Taking it back | Read from the file on each request, so at once; an open event stream looks every 5 s | `R/home/token.ts:484-510`, `R/control/events-stream/plugin.ts:73` |
| After a restart | Holds: only the digest is stored, in a file of the home | `R/home/token.ts:255`, `:317` |
| No code on the same computer | Loopback peer, loopback Host, no header of a proxy, same account | `R/control/ui/this-computer.ts:59-69` |
| "Add a device", list of other companies | Only for such a browser | `R/control/ui/device-route.ts:54`, `R/control/ui/installs-route.ts:66` |
| Host | Loopback names, the bound address, the stored operator address, the names in the environment | `R/control/guards.ts:71-86` |
| Origin | Must equal the Host exactly, port included; `Sec-Fetch-Site: cross-site` is refused; all CORS headers are removed | `R/control/guards.ts:94-102`, `:240-258`, `:294-302` |
| CSRF | No cookie, so nothing is sent by itself; POST takes JSON only | `R/control/guards.ts:260` |
| Page rules | `connect-src 'self'`, no inline script, no frames | `R/control/ui/static.ts:20-22` |
| Limits | 960 requests a minute and 8 event streams per session, 20 failed sign-ins a minute per peer address | `R/control/guards.ts:24-30`, `:283`, `R/control/events-stream/stream.ts:66` |
| WebSockets (talk, dictation) | Same origin, then the token in the **first message** | `R/control/ui/voice-route.ts:115-121`, `:202-208`, `U/talk/voice.ts:174` |

## What takes for granted that an address holds one install

| Thing | Today | With several companies at one address |
|---|---|---|
| Calls to the API | `/api/v1/...` from the root. `client.ts` and `events.ts` have a `base`, which `U/main.tsx:37-39` does not give; `U/api/person.ts:9-20`, `:472`, `U/api/session.ts:42`, `:142`, `U/screens/JoinerSignIn.tsx:30` have none | They reach the wrong company or nobody |
| WebSocket addresses | `U/talk/voice.ts:13`, `:57`, `U/talk/dictation.ts:11`, `:40` | The same |
| "Is it there?" | `/health` at the root, any answer counts (`U/app/reachability.ts:10`) | A company that is down looks fine |
| Sign-in | `cardea.ui.session` (`U/api/session.ts:43`) | The last sign-in replaces the others |
| Who is worked with | `cardea-receptionist` (`U/app/App.tsx:33`), `cardea.scope` (`U/app/scope.tsx:84`) | Two companies can have the same short name, such as `front-desk`; the choice crosses over |
| Set-up begun | `cardea-first-five`, `cardea-first-five-place` (`U/setup/first/state.ts:81`, `FirstFive.tsx:19`) | **What was typed for one company shows up in the set-up of another** |
| Put away for one receptionist | `cardea.ui.next-steps.<slug>`, `cardea.first-call.<slug>` (`U/screens/NextSteps.tsx:16`, `Home.tsx:171`) | Crosses over |
| Harmless to share | theme, shortcuts, tone, install card, three words | May stay shared |
| Which tab gives alerts | One lock per address, `cardea:alerts-keeper` (`U/api/shared-stream.ts:19`) | The tab of one company holds it, **the others stay silent** |
| Pop-out | Window name `cardea-live` (`U/app/Shell.tsx:44`, `:206`) | Opening one replaces the other |
| Manifest | id, start and scope `/ui/` (`apps/operator-ui/public/manifest.webmanifest:2-7`) | Pages outside `/ui/` would show a browser bar in the app |
| Service worker | `/ui/sw.js`, scope `/ui/` (`U/app/service-worker.ts:42`); a page load is answered with the shell unless it begins with `/api/` (`apps/operator-ui/vite.config.ts:72`) | An answer page below a longer path, such as Google's return, is swallowed by the shell |
| Push | One subscription per worker, tied to one key (`U/screens/Devices.tsx:59-73` takes the one there is); each install has its own key pair (`R/push/vapid.ts:1-5`) | **The second company stores a subscription made for the key of the first. Its pushes are refused and nobody is told** |
| Click on a push | Opened from the scope of the worker (`apps/operator-ui/public/notify-sw.js:32`, `:71`) | Right as it is, with one worker per company |
| Text of a push | A fixed line, no company (`apps/operator-ui/public/notify-sw.js:8-23`) | Nobody can tell which company calls |
| Google's return address | Built from Host and Origin, at the root (`R/control/ui/google-consent.ts:122-134`) | Needs the company in it, and an entry at Google |
| Side panel in Meet | `/meet-panel`, loads a script of Google (`R/panel/passes.ts:16`, `R/control/ui/panel-route.ts:61-73`) | A foreign script at the address of all companies |

Already in our favour: `U/main.tsx:21-23` signs in with a stand-in token under `vite dev`, and a proxy puts in the real one. That is the same shape as a door.

## The address

- `tailscale serve` publishes one listener at the machine's name. Port 443 first; 8444 to 8446 only when 443 is on the internet (`R/operator-address/tailscale.ts:24-26`, `:321-326`). When 443 already serves something else inside the network, it stops with `serve_taken` (`:331-336`). So a further company at the same name is refused, and a door would be too.
- Only a handler at `/` is read (`:188`). Splitting by path is not known to the code.
- The address is an install setting, checked by a one-time answer of that same listener (`R/operator-address/service.ts:172-240`). A door has no install settings.
- Tailscale itself can put several services below paths of one name (`--set-path`, [command reference](https://tailscale.com/docs/reference/tailscale-cli/serve)). That it takes the path off before it passes a request on is said by [a guide](https://www.ssdnodes.com/learn/tailscale-serve-command-cheat-sheet), not by the reference. To be tried.

## The list, and services beside an install

- The list holds a name and a loopback address per install, in the account's config folder, and refuses to lie inside a home (`R/home/installs-list.ts:25-33`, `:70-76`, `:90`). No secret has a place in it.
- Units are found by `cardea*.service` (`R/where/service.ts:275-280`). An update stops, migrates and starts every unit that runs `<cli> start` from the same program folder (`R/update/services.ts:305-334`, `R/update/group.ts:29-94`). **A unit with another command is passed over**: it would run old code over a changed folder, which is what PANT-3854 mended for homes.
- An update stops all companies of one program folder together, then starts them. So all are away for that moment, as today.
- `cardea where service` removes the unit of one home. A door has no home, so it needs its own way out.
- A backup of a receptionist leaves secrets out (`R/lifecycle/backup-restore.ts:3`, `:105`). A door outside all homes is in no backup and no move.

## How the apps find their address

- The only installed app is the browser's: from the manifest, bound to the address it was added at. `Install Cardea.app` on a Mac installs and opens the browser (`docs/install-mac.md`); nothing else holds an address. So one new icon is added, and old ones cannot be pointed elsewhere.
- Safari clears what a script stored after seven days of Safari use without a visit; an app on the home screen counts its own days ([WebKit](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/)). A first-party cookie set by the server has no such limit ([WebKit bug 237350](https://bugs.webkit.org/show_bug.cgi?id=237350)). On an iPhone the app and Safari are taken as two devices.
- One worker registration holds one push subscription, and another key is refused until the first is given up ([MDN](https://developer.mozilla.org/docs/Web/API/PushManager/subscribe), [Chromium change](https://codereview.chromium.org/2436393002)). Several workers with push inside one iPhone app: **not proven**.

## API, MCP, approvals, sound

- API and MCP tokens are records of a home (`tokens.json`, `secrets.env`, `R/home/token.ts:512-516`). They stay per install, at the install's own address. A door that took an install's address over would cut its API clients off.
- A signed-in browser may approve and enter keys (D110); the check is session, scope and same origin (`R/control/ui/person-route.ts:388-393`). It works through a door that passes a real session. The list of what stays at the terminal is unchanged.
- One talk at a time per session (`R/control/ui/voice-route.ts:99`, `:209`) and limits per session: one shared session for all devices would block the second person who talks. A push subscription lives inside the session record (`R/home/token.ts:290-294`). So each device needs its own session in each company, and it must live as long as the device is signed in, or push stops.
- Phone calls, web hooks and meetings use the public listener or none. They never pass a door.

## One process for several homes

A process takes one home from `CARDEA_HOME` (`R/home/resolve.ts:21`), and state is kept per process: the hook of waiting approvals (`R/control/approvals/store.ts:144`), the salt of callers' channels (`R/channels/kind.ts:137`), the memory's host (`R/adapters/memory/builtin/index.ts:38`), the sign-up links (`R/adapters/sign-up-links.ts:67`). The second home to start would replace the first one's.

## What waits for PANT-4558

It makes stricter who counts as "this computer". Needed before the door may let anybody in **without** a code. Not needed when the door always asks for one. The later-outline of s35 calls it the first condition; for this slice that is too strict.

## Out of reach here

Real phones and a real tailnet; Google's console; push on an iPhone with several workers; what `--set-path` does to WebSockets and streams. The last story of the slice walks the first and the third.

## inconsistency_risk_signals

- **D10 and D58** say "a wall"; PANT-3636 says one page. The wall stays between processes and folders. In the browser one address has no wall between two companies. The plan must say so, not hide it.
- **D140 (3)** and **D210** say a browser elsewhere never learns of other companies and each asks for its own code. Both change for a device signed in at the door.
- **"never a cookie"** is written as a trust rule (`R/http/auth.ts:113-116`, `U/api/session.ts:3`). A door with a cookie changes it, for the door only.
- **All installs of one account can read each other's folders** already. "No answer mixes two" is about answers, not about a program that was taken over.
- **"Signed in for good"** against 30 fixed days in the code.
- **Sign out on the Devices page of one company** would be undone at once by a door that fetches a new session.
- **"This computer"** is decided by headers and by the account of the peer. A door is on the same computer and in the same account, so what it passes on must never count as local.
- **"Company"** on the page, "install" and "home" in the code, "organisation" in routes. The page says company (s35).
- **"No terminal"** (D133, D135) against a machine without a screen, where the first code can only come from a terminal.
- **D27**: a door is outside every install, so its commands are not operations. That needs written exclusions, as for `cardea where service`.
