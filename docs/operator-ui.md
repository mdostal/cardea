# Operator UI

`apps/operator-ui` (`@cardea/operator-ui`) is the browser app for the operator: live calls, call
history, messages, the talk page, settings and approvals. It is a static React bundle that the
operator listener serves (default `127.0.0.1:8752`); it talks only to that listener's operator API
(`/api/v1/operations/<name>` and `/api/v1/events/stream`). The plan is
`.pHive/epics/cardea-s1-conversation-calls/docs/operator-ui-plan.md`; this page covers working on it.

## Commands

From the repository root (Node 24.15 or newer):

| Command | What it does |
| --- | --- |
| `npm run build` | Builds the packages, then `vite build` for the UI into `apps/operator-ui/dist` and the demo into `apps/operator-ui/dist-demo` |
| `npm test` | Every Vitest project, including `operator-ui` (happy-dom) |
| `npx vitest run --project operator-ui` | Only the UI tests |
| `npm run ui:e2e` | Browser smoke (see below) |
| `npm run ui:e2e:service -w @cardea/operator-ui` | The live controls, and calls to receptionists that are not chosen, in a browser against the real service (see below) |
| `npm run ui:e2e:phone -w @cardea/operator-ui` | The phone path end to end: address, sign-in, push, handover (see below) |
| `npm run ui:e2e:demo -w @cardea/operator-ui` | The browser demo walked through set-up (see [demo.md](demo.md)) |
| `npm run ui:e2e:site -w @cardea/operator-ui` | The built website under `/cardea/`: first screen, install cards, contrast, links and the demo at 390 and 1440 wide, light and dark (see [launch.md](launch.md#building-the-website)) |
| `npm run videos -w @cardea/operator-ui` | Records the browser and terminal set-up videos (see [demo.md](demo.md)) |
| `npm run tokens -w @cardea/operator-ui` | Regenerates `src/styles/tokens.css` |
| `npm run icons -w @cardea/operator-ui` | Regenerates the app icons in `public/` from the logo files |
| `npm run dev -w @cardea/operator-ui` | Vite development server with the API proxy |

## Layout

```
apps/operator-ui/
  scripts/tokens.mjs      brand tokens -> src/styles/tokens.css (generated, do not edit)
  scripts/icons.mjs       the Doorway Voice mark -> the icons in public/ (generated, checked in)
  public/                 icons, manifest.webmanifest and notify-sw.js, copied into dist as they are
  src/styles/base.css     base classes from the approved samples; tokens only, no literal values
  src/components/         Button, ConfirmButton, UntrustedText, Transcript, StatusLine, EmptyState, Mark
  src/api/                session, operations (types), client, events (stream and store)
  src/app/                App, Shell, routes (one line per screen), services, media, the offline screen
                          and the install card
  src/notify/             notification permission, the call-start notification, the banner, the switch
  src/screens/            screens; placeholders until their story lands
  test/                   Vitest tests; test/support has the fakes and render helpers
  e2e/                    fake operator listener and the browser smoke
```

## Design tokens

`.pHive/brand/tokens.json` is the source. `scripts/tokens.mjs` turns it into CSS custom properties:
`--color-*` (light, and dark under `prefers-color-scheme: dark`), `--font-*`, `--scale-*`, `--role-*`,
`--weight-*`, `--lh-*`, `--space-*`, `--radius-*` and `--touch`. The output depends on the input only,
so two runs give the same bytes; `test/tokens.test.ts` fails when the checked-in file is stale. The
generated file is excluded from Biome so formatting never changes it. Styles use `var(--...)` only.

## Motion

Motion is in `src/styles/motion.css`, inside `@media (prefers-reduced-motion: no-preference)`; a person who asked
for less motion sees none of it. What needs a script (when to start, how long to wait) is in `src/app/motion.ts`,
and it asks `wantsMotion()` first: with less motion asked, or a browser that cannot say, nothing waits for an
animation and nothing is marked to move. `test/app/motion.test.tsx` covers the moments below (PANT-3618).

- **Loading lines** wait 150 ms (`HOLD_BACK_MS`), so an answer within that draws none. The status text for a
  screen reader is there at once. Calls, people and conversations load as rows: a round mark and two lines.
- **A decided approval** stays for four seconds so "Approved" can be read. Once the pointer is still, it folds
  shut in 240 ms (`CLOSE_MS`) and the rows below move up into its place. Meanwhile the leaving row is inert and
  its list takes no press, so a finger can't land on the row moving up under it. With less motion asked it
  simply goes.
- **"Nothing waits for you"** on Home (one line, PANT-3648) arrives after the last decision instead of just being there.
- **Setup** (the first five minutes) slides in from the right going forward and from the left going back. The
  step just finished gets its check.
- **A sheet** (a confirmation, More) goes back down the way it came up before it closes, and its backdrop fades.
  It takes no second press on the way back and answers once. If the end of the animation is never reported, it
  closes after 400 ms anyway.
- **"New lines"** in a live transcript fades in, and pressing it glides the log down. Part links ("On this page")
  glide to their part.
- **A count in the menu** pops when it goes up. It does not pop when it goes down or when the app first loads.

## Shell

At the design width (360 to 420 px) the shell is one column: the top bar (mark, "Install", "Pop out"), with several
receptionists a bar that says whose page this is ([below](#whose-page-it-is-pant-3817)), the screen, and the bottom
bar. On a phone the top bar is one line, no taller than 56 px; with one receptionist it shows that one's name, and the
business name is left to screen readers (PANT-3645). The
bottom bar sits in the shell's last row, so the end of every page stays above it. From 700 to 1023 px the menu is a
rail on the left (`data-layout="rail"`): each entry its icon with its name under it, and no "Find a page" button
(Ctrl K still opens it). From 1024 px it is two panes, with the full menu on the left.

The menu (PANT-3419) has eleven entries, in plain words: Home, Talk, Conversations, Meetings (PANT-3659), Calendar,
Contacts, Insights (PANT-3892), Knowledge, Assistants, Phone numbers and Settings. `src/app/routes.tsx` lists them as sections, each with its screens:

| Entry | Screens (tabs) |
| --- | --- |
| Home | Home, Approvals |
| Talk | Talk |
| Conversations | Conversations, Waiting, Live, Messages, Mail threads, Waiting replies, LinkedIn |
| Meetings | Meetings (coming and past; a past meeting's page at `/meetings/:id/notes`) |
| Calendar | Calendar (today's meetings and the bookings) |
| Contacts | Contacts, Contacts outbox, Levels |
| Insights | Insights |
| Assistants | Assistants, Faces, Compare assistants, Interviews |
| Settings | Settings |

An entry with more than one screen shows them as tabs under the top bar (`nav` named "<entry> screens"). Every
address that worked before still opens its screen (`/live`, `/messages`, `/meetings`, `/approvals`, `/inbox`,
`/replies` and the rest), and an unknown one goes to Home (`/home`), the first screen after sign-in. Home shows
what waits for you with the action in place (booking requests, approvals, held replies, new messages), today's
meetings, and the last conversations with a one-line summary. It has one main thing to do (PANT-3645): while "Get it
ready" shows, its next step is it, and the title adds no "Switch answering on", which stays the list's last step.
With nothing waiting, "Waiting for you" is one line, "Nothing waits for you", with no picture; with something waiting it
is the first card, as before (PANT-3648). While "Get it ready" shows, it comes right after it, and the separate "No phone
number yet" card is left out, since "Give it a phone line" is one of its steps; once the list is hidden or done, the card
is back. So the list's title and first open step are on the first screen at 1440 x 900, 1280 x 720, 800 x 900 and
390 x 844 (`e2e/home-layout.e2e.ts` measures it).
"What it does for you" and adding the app sit below both columns, closed. One line above says whether it answers, today's conversations, what is
booked ahead, and the last seven days as small bars. From 1200 px it is two columns. Its entry carries one count of what waits;
Conversations carries the unread messages.

**Conversations** is one list of the phone calls, meetings and typed conversations of everyone, with their types as buttons on
the page ([Conversations](#conversations-and-messages)). Messages, mail threads, waiting replies and LinkedIn keep a
list of their own, for the receptionist worked with. Meetings is an entry of its
own in the menu ([Meetings](#meetings)); on a phone it is under More. Mail threads appears for a connected Gmail or IMAP
account. See Settings → Connections and the [channels guide](channels.md) to add one. LinkedIn works by paste.
Direct links still select a record, including `/messages/:id`, `/calls/:id`, `/live/:id`, `/meetings/:id`
and held bookings at `/inbox/:id`, even when the mailbox is disconnected.

**Waiting** has one meaning in the whole app (PANT-3615): approvals that have not expired plus the selected
receptionist's held booking requests. One hook, `useWaiting` in `src/app/waiting.tsx`, gives the list and the number;
Home's menu entry (`WaitingBadge`), the count beside Home's "Waiting for you" and the Waiting heading in
Conversations (`/waiting`, which opens approvals and held bookings) all read it, so they always say the same number. A decision
updates all three without a reload: an approval leaves the list at once, and a booking sends `cardea:bookings-changed`.
Held replies and new messages are listed on Home beside it but are not part of the count.

After setup, the ready card quotes the assistant's first words beside its name and initial.
On Talk, choose a sentence under **Things to try** to start a typed test and send that sentence.
Home links to the first completed phone call once per receptionist in this browser. It asks
`calls.list` for `include_first_phone` so the link works even when the call is older than the
recent list. Test talks and meetings do not count. Clearing browser storage resets the notice.

### Several companies at one address (s51, PANT-4907)

The same page is served at two kinds of address. `/ui/` is the page of one install. `/ui/c/<tag>/` is the page of one
company of several behind one address (12 characters a-z and 0-9 for the tag). Only the path says which company it is
(D253), and `src/api/place.ts` is the one file that reads it:

- **Every call** goes below the company's path: `address('/api/v1/...')` for calls, the event stream, recordings and
  pictures, `address('/health')` for the offline question, `socketAddress(...)` for the two sockets.
- **Every stored name** ends with `@<tag>` through `own`: the receptionist chosen last, the scope, what setting up
  gathered, put-away cards. So does the lock of the tab that keeps the alerts and the name of the live window
  (`ownName`). Through `shared` go only the colours, the shortcuts, the tone and the app card, which are the person's.
- **The sign-in** is one for all companies of the address, kept as `cardea.door.session`.
- **No service worker** is registered and no notification is offered: the page says "Notifications still come from
  each company's own app." No page there counts as this computer (D254).

Under `/ui/` and in `vite dev` each of these is what it always was. A call or a stored name written around the helper
would mix two companies, so `test/build/one-company.test.ts` fails for one, `test/app/one-company.test.tsx` asks every
method of the clients at both addresses, and `e2e/one-page.e2e.ts` has two companies open in one browser.

### Changing the company there (s51, PANT-4910)

`src/api/door.ts` asks the address itself for its companies and devices; `src/app/companies.tsx` draws from it.
Without the address's mark, or with one company, none of this is drawn. Not proven live: so far it ran against a
stand-in of the address (`e2e/fake-door.ts`).

- **The menu.** The company's name opens the chooser, which has the companies of the address on top. A press loads the
  same part of the page in the other company, in the same window and without a code. The record that was open stays
  behind, because it belongs to one company. Back returns. The address without a company opens the one used last
  (`cardea.door.last`), else the first that runs.
- **Asking first.** With a talk open, a call taken over, or words typed or spoken and not sent, the row asks before it
  changes (`src/app/holding.ts`). It looks only at whether a box changed, never at what is in it.
- **A company that is not running** says so in its row and on its page, with the others below it. The page asks again
  every few seconds and goes on by itself. What was half written stays; otherwise the page is drawn anew. No answer of
  one company signs the device out of the others: only the address's own `door_signed_out` does.
- **Signing in and out** is once for all companies. The page there ignores the date kept with the sign-in, because each
  use makes it last longer.
- **Devices** is the address's list. Remove ends a device in every company; one that is not running is named and told
  when it is back. The page says that notifications and links in messages still open a company's own page.
- **Google** sends nobody back to this address, so an approval that needs it says where it is done instead of offering
  Approve (`google_consent.not_here`).

### Whose page it is (PANT-3817)

`src/app/scope.tsx` holds one choice for the whole app: a company, and who of it. **Who** is Everyone, a group
(Front desk, Screeners, Sales, For your team) or one receptionist. It is read from the address (`?co=`,
`?who=`), then from this browser (`cardea.scope`), then it is Everyone, so Back and Forward work and two tabs can show
different people. The groups come from each receptionist's job and the side it works for; no name is guessed from.

- **On a wide screen** the company stands at the head of the menu, and right of it is a row of faces
  (`src/app/ScopeRow.tsx`): Everyone, then each receptionist with its own still picture, or its initials in its own
  colour. With eight or more, the row shows the groups, the chosen group opens its faces, and **Find** opens the
  chooser. The row is one Tab stop with the arrows inside it.
- **On a phone** one bar under the header says the same and opens the chooser as a sheet.
- **The chooser** (`src/app/Chooser.tsx`) has the companies on the left and the receptionists of the chosen one on the
  right, with a search over all. Renaming, adding another receptionist and the separate Cardeas of this computer are
  there ([receptionist-names.md](receptionist-names.md)).
- **With one receptionist** none of this is drawn. Its name in the top bar opens the chooser.

Conversations and Insights follow the whole choice. Every other page still shows one receptionist, the one worked with last: the
same faces stand there without Everyone, after "Showing" and the name. The pages about the whole Cardea (Assistants,
Faces, Phone numbers, Devices, Install) have no row; choosing somebody in the chooser there opens Conversations. In the
shortcuts `w` goes to the row, `e` to Everyone and `g i` to Insights.

### The focus is never lost (PANT-3620)

After a change of page the focus is on the new title. When the control somebody used goes away, because a change was
decided or a question took its place, the focus goes to the heading of the nearest part still on the page
(`src/app/useKeptFocus.ts`). A screen that puts the focus somewhere itself always wins. The five main paths are walked
with the keyboard only in `e2e/keyboard-walk.e2e.ts`; what was found is in `docs/research/keyboard-walk.md`.

### Who answers: one home each (PANT-3614)

Who does a role is set on the Assistants page (`/roles`), and only there: one assistant, several sharing the calls,
or several taking turns, a week each, changing every Monday. While turns run, the page lists them. Who answers one
number is set on that number's card under Phone numbers. Customize says in one line who answers for the role and
links to the Assistants page; it sets nothing about who answers. A number answered by somebody other than its role
says so in words, for example "Bo answers this number, while for Front desk the role says Ada answers", with
a link to the Assistants page at that role (`/roles?role=<slug>`).

### One word for each thing (PANT-3613)

Every screen uses three words the same way. A **receptionist** is the desk: its numbers, rules and knowledge. An
**assistant** is who answers there: a name, a voice, a manner and a face. A **role** is what the assistant does
there. On screen a part of an assistant is its **manner** and its **face**, never its "persona" or "character";
operation names, stored fields, paths and commands keep their names (`character.*`, `persona`, `/characters`,
`cardea character`), as D108 decided. The Faces screen is the one at `/characters`; Customize shows Voice, Manner and
Face. The first time the Assistants page opens, one sentence says what the three words mean; **Got it** puts it away
in that browser (`cardea.ui.three-words` in local storage). The setup helper is Cardea, never an assistant: its
lines in the setup chat are labelled "Cardea", and its fixed rules give it that name. An approval the service writes
uses the same words and names a receptionist, assistant or face by the name people know, never by a slug or an id; a
face is named by who wears it, because a face's own name comes from outside and stays out of approval sentences.
`test/words/screen-words.test.ts` reads the text of every screen in `src` and fails on "persona" or "character"
naming a part of an assistant; a path, a lookup key and a count of letters ("500 characters at most") are left out.

The bottom bar (PANT-2739) holds Home, Talk, Conversations and Calendar, each marked `bar: true`. The fifth
item, "More", opens a sheet from the bottom (`src/app/MoreSheet.tsx`, a native modal dialog) with the other
entries of the menu. A shortcut to "Add another receptionist" lets the operator
reach setup in two taps, just as through Settings on desktop. With the bar, sheet and tabs together,
every entry is at most two taps from any screen, and nothing scrolls sideways. Choosing an entry closes the
sheet, and so do Close, Escape and a tap outside it. More is marked when the open screen is under one of the
sheet's entries. Its name stays "More", so a screen reader, or a crawler replaying a press, finds it the same way
every time. Every control of the bar, the sheet and the tabs is at least 44 px (`--touch`).
`npm run ui:e2e` with `CARDEA_UI_E2E_MEASURES=1` prints the bar's measures. `test/app/phone-nav.test.tsx`
walks from every screen to every entry and its tabs at 390 px. Every screen that lists receptionists takes the name from `src/app/receptionists.tsx`. The first one starts selected. "Pop out" opens the live panel in a 400 x 720 window. On a
phone the four less used actions (Install, Devices, Pop out, Sign out) sit in one row under the mark. The screen is the same element in both layouts, so turning a tablet loses nothing typed.

Caller text keeps its marking: one quiet mark per card, read to a screen reader as "Said by the caller", and
always rendered as text (D46-D48). Channels and outcomes are in plain words ("Test talk", "Finished"); the
technical details of a call (channel and adapter ids, the runtime text, models, rule hashes) sit in a closed
"Technical details" part of the call.

A screen story replaces its placeholder by changing its own line in `src/app/routes.tsx`. The install
page (`/install`, `src/screens/InstallHint.tsx`) is outside the navigation, reached from "Install".

### No page sends a person to a terminal (PANT-3649)

Nobody needs a terminal to use Cardea (D133, D135; browser approvals in D110). A sentence on a page, an operation's
answer that reaches the page, a wizard help line and an error name the page and button that does the same thing,
never `cardea <command>`, "in the terminal" or another program's command. Where a one-time code is needed, the
sentence points to **Add a device** on the Devices page of the computer Cardea runs on. The CLI keeps its own
wording: an operation called from a page (`via: api`, or an approval that came from the API, see `readOnPage` in
`operations/context.ts`) answers with the page's form, and the same operation at the terminal or over MCP keeps
its command. A wizard step's help reads whole at the terminal; on the page its lines with a command, or that say a
change is made at a terminal, sit closed under **At a terminal** (`pageHelp` in `src/wizard/StepForm.tsx`). The
wizard's `review` is the terminal's text; the page shows `review_sections`.

A command stays on a page only where no page can do it yet, or where the change is decided at a terminal on
purpose ([browser-approvals.md](browser-approvals.md)). Nothing about what is allowed changes. Such a command sits
under a closed **At a terminal** line (`src/components/AtATerminal.tsx`), after a sentence that says which of the
two it is. The kept cases:

- `cardea approve <id>`: a change decided at a terminal on purpose (ApproveHere, the Approvals details, Where it
  runs, a setup note that waits for one).
- `cardea ui pair`: the first device, before any device is signed in to make a code on the Devices page.
- `door code`, after the name of the program: the one code for all companies of an address, made on the computer itself
  (Sign in, Devices). It comes with the service for that address (PANT-4909).
- `cardea mcp`, `claude mcp add`, `command -v cardea`: With your AI; the AI's own program adds the server.
- `cardea doctor`, `status`, `try`, `start`, `talk`: checks and the service beside the page that does the same.
- Where it runs: `cardea where answer|pack|unpack|service`, `cardea-server unpack`, `cardea host
  quote|rent|release`, `cardea receptionist remove|restore`, `cardea storage connect|backups`, `cardea update
  mode`: moving, renting, removing, backups and updates are decided at a terminal on purpose.
- `cardea receptionist list`: the names of the receptionists, which the finished page does not show yet.
- `cardea settings wizard|set|rules`: a key typed for an adapter, a protected setting (D41), Gmail autonomy and
  never-say rules no page changes yet.
- `cardea meetings joiners`, `setup chrome`, `channels connect`, `trust promote`, `replies show`, `assistants
  set`: meeting joiners, Chrome, channels, trust promotion, held replies and an own-words manner.
- `cardea setup model`: a protected value's command, closed beside the box that takes the key on the page.

`test/build/no-terminal-commands.test.ts` builds the page, reads its text and the wizard script the demo replays,
and fails on a command that is not on this list, or on a kept case no page shows any more. A request for a missing
file under `/ui/assets/` answers 404; any other unknown `/ui/` address still opens the app
(`apps/receptionist/test/control/ui/static.test.ts`).

## Install it

`public/manifest.webmanifest` names the app Cardea, with `start_url` and `scope` `/ui/`, `display:
standalone`, Threshold Teal as theme colour and Paper as background, and the 192, 512 and maskable 512
icons. `vite-plugin-pwa` generates `sw.js`, which precaches the built shell (HTML, scripts, styles,
icons, manifest) and nothing else: it has no runtime caching rule, so an `/api/` request always goes
to the network. The operator listener also sends `Cache-Control: no-store` for every `/api/` response,
including errors. The worker serves
`index.html` for navigations outside `/api/`. A new version is downloaded in the background and takes
over the next time the app is opened. The bundle registers it (`src/app/service-worker.ts`, as the CSP
forbids inline script) as `/ui/sw.js` with scope `/ui/`, named from the app's base rather than the
page's address, so a page opened at a deep link such as `/ui/settings/setup` registers the same worker.
The listener answers such a page's relative requests for the manifest and icons
(`/ui/settings/manifest.webmanifest`) with the top-level file.

Only the operator listener serves any of it: the manifest, the icons and `sw.js` are
files of the shell under `/ui/`, so the worker's scope is `/ui/` and the public listener answers its
fixed 404 for every one of them. The listener sends `index.html`, `sw.js` and the manifest with
`cache-control: no-cache`, so a browser checks them with the install on every open and an
update of the install reaches the installed app; the hashed assets keep the default.

**Offline.** The installed app opens from the worker's copy of the shell with no network, but nothing
it shows was ever stored, so it shows the offline screen (`src/app/Offline.tsx`) over the app: it
names the install by the address the browser reaches it at (an install has no other name the app could
know without asking it), says that calls, messages and approvals are never kept on the device, and
tries again every 15 seconds or on "Try again". The app counts as offline when the browser says so, or
when a request to the listener gets no answer at all; it then asks `GET /health` (no token, status and
version only), and any answer, even an error, means the install is there (`src/app/reachability.ts`).
The screen is a modal dialog over the app, so the page under it, and anything typed there, is as it was
when the install answers again.

**On the dashboard.** Until Cardea runs as the installed app, the live panel carries an install card
(`src/app/InstallCard.tsx`) with the steps for the device it is on (computer, Android or iPhone), the
browser's install offer as a "Add the Cardea app" button on a secure page, how to get it on a phone from
a computer, and a link to the install page. "Not now" puts it away in that browser (a flag in
`localStorage`, nothing about any call).

The install page explains installing for the device it runs on, and turns Chrome's and Edge's install
offer into a "Add the Cardea app" button. Browsers install apps and allow notifications only in a secure
context: loopback (`127.0.0.1`, `localhost`) qualifies, so a desktop browser on the same machine can
install. For a phone, choose **See Cardea on your phone** under **Where it runs** in setup.
Use Tailscale or your own private HTTPS address with a certificate your phone trusts.
Over plain http the page says so, shows no install button, and everything else works,
including the in-page alert.

The icons come from `.pHive/brand/logo/doorway-voice.svg` and `doorway-voice-on-dark.svg` through
`scripts/icons.mjs` (rasterised with `@resvg/resvg-wasm`, so the bytes are the same on every machine).
The geometry is copied, never redrawn. `test/pwa/icons.test.ts` fails when a checked-in icon differs
from a fresh run, so after changing a logo file run `npm run icons -w @cardea/operator-ui`.

Tests: S12.01 in `test/app/pwa-manifest.test.ts` (the real build through the real operator listener)
and `apps/receptionist/test/http/pwa-listener.test.ts` (the running service with both listeners up:
installable from the operator listener, nothing from the public one), with the dashboard card in
`test/app/install-card.test.tsx`; S12.02 in `test/app/service-worker.test.ts`, which runs the generated
worker and its workbox runtime in a stand-in worker scope (`test/support/service-worker.ts`) and checks
that the cache holds the shell only, that no API answer is ever stored, and that offline the app opens
and shows the offline screen, with the screen itself in `test/app/offline.test.tsx`.

## Call alerts

`CallAlerts` (in the shell, above every screen) hears every receptionist this device may reach, chosen or not.
On `session.started`:

- **In-page alert, always**: an accent banner ("A call has started on Ada, front desk.", with that face, and the company when
  there are several; one line for each receptionist with a call; a link that opens that call with its
  receptionist chosen, `/live/<session>?of=<slug>`; Dismiss) and the tab title prefixed with "Call started · ". Both clear when the call's
  `session.ended` arrives. No permission is needed. While the live panel shows a call, its own line is
  only read out, because the panel itself says it. The operator's own test talk raises no alert.
- **Notification, when allowed**: "Cardea: a call has started", the receptionist's name as the body,
  the app icon and the single-colour badge. Nothing from the event's `untrusted` field is read, so
  caller text never reaches a lock screen. One per call: a repeated `session.started` for the same
  session shows none, and a call older than two minutes (a replay on load) lights the banner only.
  Clicking it opens that call in the window. Where the page cannot construct a notification
  (Chrome on Android) the service worker shows it, and `public/notify-sw.js` handles the click.
- **Tone, optional**: a short chime made with Web Audio (no audio file), off until turned on.

The browser's permission prompt opens only from the "Turn on call notifications" button
(`src/notify/AlertSwitch.tsx`, on the install page; the settings screen and the empty live panel embed
it when their stories land), never on load. Denied, plain http and no Notification API each show a
line saying why, and the banner still works. Alerts arrive while the app is open or in the
background with its stream connected; a closed app is reached by web push (below).

## Web push

The own browser's card on Devices has "Turn push on" (s12-push). It asks for notification permission,
reads the install's public VAPID key (`ui.push.key`), subscribes with the browser's push service and
stores the subscription (`ui.push.subscribe`); "Turn push off" drops it (`ui.push.unsubscribe`). The
key pair lives in the secrets backend.

A push body is exactly `{kind, id}`, so the lock screen shows a fixed line per kind and never caller
text. `public/notify-sw.js` checks the kind and the id and opens the screen for the kind with the item
selected:

| Kind | Opens |
| --- | --- |
| `approval` | `/approvals/<id>` |
| `handover` | `/live/<session>` (stays on screen until tapped) |
| `booking` | `/calls/<id>` (until a bookings screen exists) |
| `message` | `/messages/<id>` |
| `notes` | `/calls/<id>` (the call's notes and action items are written) |
| `cover` | `/live/<meeting id>` (people wait in a meeting you are late for; the meeting bar shows the ask and its answers) |
| `request` | `/inbox/<request id>` (a booking is held for your yes; the Inbox shows it first with **Approve** and **Turn it down**) |
| `companion` | `/live/<meeting id>` (the internal assistant wrote you a private note; the push says "New note" and never holds the note) |
| `missed` | `/calls/<id>` (a caller got nobody: put through and nobody answered, hung up before a word, a busy line, or a call Cardea never saw; see `docs/phone.md`) |

Each kind is switched on or off in settings (`push.approval`, `push.handover`, `push.booking`,
`push.message`, `push.notes`, `push.cover`, `push.request`, `push.companion`, `push.missed`). When a call's notes are written, the operator's own channels also get
a notice with the counts of topics, requests and complaints and a link to the call, never a line of the notes. On Live, a handover shows a note while the caller waits and another when nobody took
the call in time and the phone rings or the receptionist took a message instead (see `docs/takeover.md`).
Whether this app is asked at all is `handover.ring`, under Your rules, "Where a caller is put through"; by
default the phone rings. Settings, **Put through** (`/settings/put-through`, `src/settings/PutThrough.tsx`) sets who gets
through, the phones and their order, how long they ring and what happens when nobody answers; each change waits for a
signed-in person's yes on the same page.

## Approvals

Some changes take effect only after a person approves them (D41, D110): turning on responding, raising the
level, changing adapters, the fixed conversation rules or the recording default. Asked from the browser, the
API or MCP, such a change answers HTTP 202 with a pending approval and changes nothing. The signed-in person
then decides it in the browser, or at a terminal with `cardea approve <id>`. What stays at a terminal is in
[browser-approvals.md](browser-approvals.md).

- The Approvals screen (`src/screens/Approvals.tsx`) lists what waits with `approvals.list`, the
  operation behind `cardea approvals list`: the id, the described change, which surface asked and a
  countdown to its expiry. It fetches on load, every ten seconds while the page is visible, when the
  page becomes visible again and on window focus; an entry leaves the list when its expiry passes.
- When one helper asked for several changes, the screen lists them again with a tick box each and one
  **Approve** button (`ApproveTogether`, `POST /api/v1/ui/approval` with `approve_all`); each is applied and
  recorded on its own (PANT-3542).
- Requests that ran out in the last 30 days (`approvals.ran_out`) sit under **Ran out**, each with one button,
  **Ask again** (`ask_again` on the same route), which makes a new request that still needs approving.
- When what a change would touch was changed since it was asked, `ApproveHere` shows both values and asks the
  person to confirm they saw them before Approve applies it.
- Wherever a change waits (Approvals, the setup chat, the wizard's review, Settings, a face's images, the
  contacts outbox, an inbox card, the try) `src/app/ApproveHere.tsx` shows what it changes with **Approve** and
  **Turn it down**, through `src/api/person.ts`. Each change takes its own click, apart from approving together below. A change for the terminal
  shows the exact command `cardea approve <id>` instead; the Approvals screen keeps it for every entry, with a
  Copy button.
- Home's menu entry carries the count of what waits, approvals included (`WaitingBadge` in `src/app/waiting.tsx`).
- Every operation call goes through `withPendingNotices`: any 202 `pending_approval` answer becomes a
  notice (`src/app/PendingNotice.tsx`) with what waits and a link to the Approvals screen.
- A described change the API marks as outside text (`untrusted["approvals[<i>].summary"]`) is shown
  through `UntrustedText`, labelled "Described change, untrusted data".

Tests: `test/screens/approvals.test.tsx` (list, countdown, badge, deciding in
place, the command and the Copy button, inert outside text), `test/api/pending-notice.test.tsx` (a 202 becomes a notice) and
`test/build/no-approve-call.test.ts` (no approve operation in the source, the client's
operation list or the built bundle, and only `ApproveHere` decides). Run them with `npm test -w @cardea/operator-ui -- approvals`.

## Outside text and safety rules

- Text that came from outside (callers, the receptionist's replies, summaries, translations) arrives
  in the API's separate `untrusted` field and is shown only through `UntrustedText`: a React text node
  in the dashed block with its label ("Caller, untrusted data" and so on).
- No raw HTML anywhere: `test/build/no-raw-html.test.ts` rejects `dangerouslySetInnerHTML`,
  `innerHTML`, `eval` and the other HTML sinks in `src`.
- The bundle is self-contained: no inline script or style, no source maps, nothing loaded from another
  address. `test/build/dist-scan.test.ts` builds the app and checks this. The listener serves it with
  `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' data: blob:;
  frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.
- The bearer travels in the `Authorization` header only, never in an address or a cookie (see
  "Signing in" for where the browser keeps it). A 401 signs out; a `confirm_required` answer shows the exact text and
  sends the call again with it once accepted; HTTP 202 is a pending approval to finish at the terminal
  with `cardea approve <id>`.

## Signing in

The operator listener serves the built app under `/ui/` (any path below it falls back to
`index.html`, so a reload on `/ui/calls` works) with the CSP above plus `X-Content-Type-Options:
nosniff` and `Referrer-Policy: no-referrer`. When `apps/operator-ui/dist` is missing, `/ui/` is a plain
page naming `npm run build --workspace @cardea/operator-ui`. The public listener never serves it.

- **On this computer (PANT-3561, D133).** A page opened at `127.0.0.1` or `localhost` asks to be let in and
  is, with no code. The server decides (`apps/receptionist/src/control/ui/this-computer.ts`): the page is
  its own, the connection and the Host are loopback, no proxy or tunnel header is there and, on Linux, the
  browser runs as the same account as Cardea. Otherwise the code screen shows. After "Sign out" the page
  waits for a press on "Open Cardea". `CARDEA_UI_SIGN_IN=code` in the service's environment asks for a code
  here too; set it when several people use the computer, and on macOS and Windows also when a proxy of your
  own runs under your account and rewrites the Host header, because the account check does not help there.
  A program running as you on the same computer can open the page as well, as it already could run
  `cardea ui pair`.
- **Signing in from another device.** Signed out, the app shows the sign-in screen (`src/screens/SignIn.tsx`). In the
  browser on the computer that runs Cardea, press **Add a device** on the Devices page (`src/screens/AddDevice.tsx`,
  PANT-3603): it shows the address, a QR code of the address only, and the code. It answers only there, never to a
  session on another device, and makes no code until an operator address is set. Or run
  `cardea ui pair` at the terminal of the machine running Cardea (`--receptionist <slug>`, repeatable,
  limits the receptionists; `--name <label>` names the device); it prints the address and an
  eight-character code once. When an operator address is set (see "A phone on the network" below),
  it also prints that address for a phone and a QR code of the address only, never of the code: scan
  it, then type the code on the phone's sign-in screen. Without an address the printout is unchanged.
  On a brand-new install, `cardea setup browser` (PANT-3320) is the one command: it prepares the
  home with no receptionist, starts Cardea in that window, and prints `<address>/ui/start`
  with a code that reaches the install's receptionists (none yet). It runs only at a terminal, like
  `cardea ui pair`. Signed in with no receptionist, Live sends the browser to the start page once, which
  opens the first five minutes ([first-five.md](first-five.md)) and offers a talk by voice or typing ([intake.md](intake.md)), the setup chat ([setup-chat.md](setup-chat.md)) and the wizard; the wizard's `receptionist.add` creates the first receptionist and extends the session to it, and
  the receptionist list is read again on each move until one exists. The model's key is given in
  the browser (`ModelKeyForm.tsx`); for other keys the wizard shows the terminal command.
  The screen posts `{code, device, remember}` as JSON to
  `POST /api/v1/ui/session`, the one route without a bearer. That route accepts only a same-origin
  JSON request with a Host the listener answers to, is rate limited, and answers every failure with
  a fixed message. The code is used once and lasts thirty minutes; five wrong codes in a minute lock
  pairing for that minute. The answer is `{token, id, expires_at, scopes, receptionists}`: a `ui`
  token with `read`, `read_sensitive` and `write` for the paired receptionists. The code never goes
  in an address; `test/screens/sign-in.test.tsx` (UI.34) checks it. An app opened from the home
  screen also sends `installed: true`, which the Devices page shows and nothing else uses. A phone is
  a browser session like any other: there is one pairing model and no separate device operations
  (`test/operations/one-pairing-model.test.ts`).
- **Staying signed in.** `src/api/session.ts` keeps the token in memory and in `sessionStorage`
  (12 hours, gone when the tab closes). With "stay signed in on this device" ticked it uses
  `localStorage` instead and the token lasts 30 days. The server re-reads the token's record on every
  request, so expiry and revocation take effect at once.
- **Revoking a device.** "Sign out" in the top bar calls `ui.sessions.revoke` for this browser's own
  session, then forgets the token. The "Devices" page (`/devices`, linked from the top bar;
  `src/screens/Devices.tsx`) lists the signed-in browsers and phones (`ui.sessions.list`), each as
  "Installed app" or "Browser tab" and with or without notifications, and signs any of them out after
  the exact confirmation text. At the terminal: `cardea ui sessions list` and
  `cardea ui sessions revoke <id>`. Revoking a session, or its expiry, deletes its push subscription
  in the same write, so a signed-out phone gets no further notifications.
- **A phone on the network.** The default is this computer only. To connect over Tailscale,
  join the phone to the same tailnet and choose Tailscale in setup. Cardea finds the client
  or downloads a verified Linux x64 or arm64 CLI. The Tailscale daemon must be running.
  Follow the terminal sign-in link and enable HTTPS certificates. The machine name appears
  in public certificate logs. Serve forwards only to the operator port, and Funnel must not lead
  to it. When Funnel has port 443 for the calls, this address is at port 8444.
  For your own HTTPS proxy, preserve the Host header and use only private DNS answers.
  Cardea checks a one-time response through the address before accepting its host.
  `CARDEA_UI_HOSTS` still adds extra trusted hosts. Never publish this listener to the internet.
  Run `cardea operator-address show` for the address and `cardea doctor` to check it again.
  On the page, **Add a device** and Settings, "Where it runs" ask for it with **Use Tailscale** or an address of your
  own, approved in place (`src/screens/PrivateAddress.tsx`, PANT-3606).
  At a terminal, change it with `cardea operator-address set --provider tailscale`, `--provider own_url --url
  https://desk.home.example` or `--provider none`. The API and MCP expose `operator_address.get`
  and `operator_address.set`. A change needs approval, by a signed-in person or at the terminal. Once an address is set,
  `cardea ui pair` prints `<address>/ui/` and its QR code; pairing itself stays on the
  computer Cardea runs on and is never offered over the API or MCP.
- **From the shared page of several companies (s51).** `POST /api/v1/door/session` opens a session for a
  device that signed in at the shared address. It is marked `via: door` in `ui.sessions.list`, never counts as this
  computer and cannot connect Google, approve machine-level changes or open the Meet panel. See
  [one-page-for-all-companies.md](one-page-for-all-companies.md).
- **What a signed-in browser may call.** The operations these screens use and nothing else, for the
  paired receptionists only; the list is `apps/receptionist/src/control/ui/browser-operations.ts` and
  [control-surfaces.md](control-surfaces.md#browser-sessions) explains it. A screen that needs another
  operation adds it there. A browser never approves a change, never sends or receives a secret and
  never handles a token.

## Event stream

A tab holds one connection, `/api/v1/events/stream?receptionists=all`, however many receptionists there
are: `shareStreams` (`src/api/shared-stream.ts`) hands each part of the page the events of the receptionist
it asked for, or of all. The service decides whose events come. `LiveNowProvider` (`src/app/live-now.tsx`)
keeps who is in a conversation now, for the alert, the faces and the list. After a break it asks for what
it missed of each receptionist; the `live` frame then says which conversations still go on.

`openEventStream` reads `/api/v1/events/stream` with a fetch-based reader so the bearer
can go in the header. Given a `slug` it reads that one receptionist. On `reset`, or when the connection drops, it
reconnects with `Last-Event-ID` set to the highest `seq` seen of each receptionist. `createEventStore` keeps one entry per
`seq` in order, however the frames arrived; `useEvents` reads it from React.

Besides `data`, `untrusted`, `at` and `sessionId`, a frame may carry `channel` (`phone` or `message`)
and `stored` (`false` when the line is not kept, for example after recording stopped).

## Live panel

`/live` (`src/screens/LivePanel.tsx`, pieces in `src/live/`) shows the call that is happening now.

- **Reducer**: `reduceEvents` (`src/live/reduce.ts`) is a pure function from the stored events to one
  view per session: sorted by `seq`, one copy of each, unknown event types ignored. A resume after a
  drop therefore never doubles a line.
- **Header**: a running timer (`role="timer"`, stopped at the call's end), the caller through
  `UntrustedText` inline, the short call id, the channel and the monitor line ("monitor ok" or the last
  verdict in words). Once the call ended it also says how it was recorded. A conversation on a text
  channel is shown like a call, with `message on` and the channel's id where a call says `phone`; so is
  its line at the top of the call list.
- **Transcript**: an `ol` with `role="log"` and `aria-live="polite"`. Caller lines go through
  `UntrustedText` ("Caller, untrusted data"); Cardea's and the operator's lines are plain text nodes.
  Decisions, forwards, messages, recording and takeover changes show as short event lines. A line the
  stream marks `stored: false` carries a "not stored" tag. The log follows new lines while it is at the
  bottom; once the operator scrolls up, a "New lines" button brings it back.
- **Labels, never numbers**: forward progress names the target by its label ("putting through to
  front-desk"). A target that looks like a number is shown as "the forward target"; internal scores
  are never shown. The words for each server code live in `src/live/text.ts`.
- **Outcome card**: when the call ends, a card says how: forwarded (and whether it was answered),
  message taken (with why and a link to the message) or ended.
- **Quiet**: with no call live, the panel reads `calls.list` (limit 1) and shows the last call's time
  and outcome, or "No call in progress.", with a link to the talk page.
- **Several calls**: when two or more are live, a "Live call" select switches between them.
- **Translations** (optional, off by default; [translation](translation.md)): a `translation.ready`
  event attaches to the line it names (`ofSeq`) and shows under it through `TranslationLine`, marked
  "Translation (language), untrusted data". Once a call has translated lines, a "Show translations"
  switch hides or shows them.

### The controls of a live call

Under the transcript of a call in progress (`TakeoverBar.tsx`, `SayBox.tsx`, `ConfirmSheet.tsx`). The
call fills the window: the transcript scrolls and the controls stay under it.

| Control | Operation | Asks first |
| --- | --- | --- |
| Type a line for Cardea to say, Send | `calls.live.say`: the caller hears the line word for word | no |
| Take over | `calls.live.take`: Cardea stops answering; the caller hears only your lines | yes |
| Release | `calls.live.release`: Cardea answers again | no |
| Put through | `calls.live.forward`: the call goes to the first configured target, named by its label; with two or three phones a menu picks which | yes |
| End | `calls.live.end`: the closing line, then the call is closed | yes |

- **Keys.** Enter sends the line, Shift and Enter makes a new line, Escape clears it. Taking over puts
  the cursor in the box, so it is three taps from the panel to a spoken line: Take over, the
  confirmation, Send. In a confirmation, Escape is Cancel; "End" opens on Cancel.
- **The panel follows the events.** Pressing a control changes nothing on the screen by itself. Who
  answers comes from `takeover.state`, and a typed line joins the transcript, labelled "Operator", when
  `reply.spoken` says the caller heard it. Two devices therefore always show the same. The
  `operatorSessionId` in the event tells the panel whether you hold the conversation or "another
  device" does; the other session is not named.
- **Call-length warning.** While somebody holds the call, `takeover.time_left` puts a warning on the bar
  a minute before the call-length limit ends the call, with the time left counted down from when the
  server sent it. The sentence is announced once; the ticking time is a `timer`, not a live region. A
  release takes it away.
- **Confirmations** show a short question, what will happen, and the operation's own text, which is sent
  back word for word. Cancelling sends nothing.
- **The line** has at most 500 characters. After a send the box is empty and off for two seconds, the
  server's limit, and keeps the cursor so a phone keeps its keyboard. A line that was refused comes back
  into the box.
- **Recording** (`RecordingToggle.tsx`) has its own line above the transcript: "Recording: on", "transcript
  only", "stopped by the caller" or "stopped by you". "Stop recording" (`calls.recording.stop`) and "Start
  recording" (`calls.recording.start`) both ask first. Start is there only on a call that can record
  audio, and never after the caller asked to stop; a stop the carrier has not confirmed is a warning; the caller hears the announcement before it starts
  ([recording.md](recording.md#the-operator-can-stop-it-and-start-it)).
- **What is off says why**: "not available on this channel" for a control the call does not list in
  `controls`, no forward target set up, or a put-through that already failed. The target's label comes
  from `forward_target` and `forward_targets` in `calls.live.list`; a label that could be a number is shown as "the forward
  target". No control has a field for a number.
- **Refusals** (`already_taken`, `not_live`, `unsupported_by_runtime` and the others) are fixed
  sentences in `src/live/text.ts`, chosen by the code the server answers with; the server's own text is
  never shown.
- **Going back by itself.** After two minutes without a line Cardea answers again, and the transcript
  says so. [takeover.md](takeover.md) has the rules of the service.

Tests: UI.50 to UI.54 in `test/live/takeover-*.test.tsx` and `test/live/say-box.test.tsx`, over the real
operations client and the schemas of the real operations; `test/contract/takeover-ops.test.ts` (UI.55)
checks every name and input sent against the registry. `test/contract/browser-access.test.ts` checks
that the list of operations a signed-in browser may call is exactly what the screens call.

The UI imports the receptionist's event types only as types, and only in tests
(`test/support/recorded.ts`, which replays the recorded fixtures). `test/live/contract.test.ts` checks
that every handled type is a server type and that the fixtures parse with the server schema;
`test/build/no-server-import.test.ts` checks that nothing in `src` imports server code. The metric
`ui.live_event_to_paint_ms` (`test/live/paint-metric.test.tsx`) reports the p95 from an event arriving
to its line painting over 200 events; the target is 100 ms.

## Shortcuts and colours

On a wide screen "?" lists the single-key shortcuts (`src/app/Shortcuts.tsx`): `g` and a letter goes to a
screen, `j` and `k` step through the list on it, `/` goes to its search box. They do nothing while someone
types or a dialog is open, and can be switched off in that list.

Rows (PANT-3644, `src/app/rows.tsx`): Conversations, Messages, People and Home's "Waiting for you" mark each
row with `data-row`. `j` and `k` move a visible focus ring from row to row (a row that is one link focuses the
link), and Enter opens the row: its own link, or the record named in `data-row-href` (an approval or a held
booking opens `/approvals/<id>`, a message its conversation). While a row has the focus, its buttons show their
key beside the label and answer it: `y` Approve, `n` Turn it down (or Remove it), `x` tick a message, `r` Mark
read. The key works only in the row in focus, a key held down presses once, and a disabled button stays
disabled, so every approval-required change still takes its own press; no key approves several at
once. In Messages several unread ones can be ticked and marked read with "Mark N ticked read"; when that is
done one status line says how many were marked, once. The filters of Conversations (type, line, time, search) stay
in the address, so a reload or a shared link shows the same list. `e2e/keyboard-walk.e2e.ts`
walks Home's waiting list in a real browser after the PANT-3620 walk.

The menu's Colours
choice (`src/app/theme.ts`) is light, dark or as the device says; it switches the design tokens' own dark
rules, so no colour is written twice.

## Insights

`/insights` (`src/screens/Insights.tsx`, PANT-3892) says what each receptionist did, from one read of `insights.show`. It
has the same row of faces, chooser, phone line and When as Conversations, and starts with the last 7 days.

- **Four large numbers**: calls, missed, people and open follow-ups. Under each stands the difference from the time
  before in words, and a line says which days that is. More or fewer has no colour, because neither is good by itself.
- **Who did what**: a bar for each receptionist (answered, missed, meetings, typed), then a table with a line for each
  and one for all together. The head of a column sorts by it, most first, then least, then the usual order.
  **How it went** is a second table: calls taken, callers who hung up, unread messages, follow-ups, your ratings, score.
  On a phone each line is a card.
- **Every number is a link** to Conversations with the same people, line, time and filter, and the list there says the
  same number. What it is narrowed to stands beside When ("Put through ×"); a press takes it off.
  `src/insights/figures.ts` has the filter of each figure, and `test/contract/insights.test.ts` holds it to the service.
- **One receptionist** gets its own figures as a list, with no bars and no line for others.
- **Calls over time and missed calls by hour** are pictures with their numbers as a table under them. Every kind has a
  pattern besides its colour. The pictures are hidden from a screen reader and never a Tab stop, since the tables say
  the same.
- **A score** shows from 20 scored conversations on; below that it says how many there are ("11 of 20").
- **Not on this page** names what is not counted yet or not recorded. None of it is shown as 0. Tests on the Talk page
  are left out; a test made by ringing the number is a call like any other.
- A new Cardea reads what will be here. `e2e/insights.e2e.ts` presses every number of a company of five and compares
  it with the list it opens.

## Conversations and messages

`/calls`, `/calls/<id>` and `/messages` (`src/screens/Calls.tsx`, `CallDetail.tsx`, `Messages.tsx`;
wording helpers in `src/records/text.ts`) show what the receptionist did while nobody was watching.
They show only what the operations return.

- **The list** (`conversations.list`, PANT-3817): the calls, meetings and typed conversations of everyone chosen,
  newest first, 50 at a time with "Load more". One row, one link: who and from which number, what about, who handled it
  with their face (when several are listed), how it ended, and when. A missed call says "Missed" and why, for example
  "Line busy". A call the operator's agent at another service took says so ("Answered at Retell").
- **Types** are buttons with their counts: All, Calls, Missed, Messages (a call or talk that left one), Meetings, Typed
  and Tests. Tests are left out of All, and a line under the list says how many there are. Spam and Archived
  (PANT-4926) show only when there are some; they are left out of All too.
- **Phone line, When and search** narrow it. When is any time, today, yesterday, 7 or 30 days, or two dates, in the
  days of the browser. The line shows only when there are two or more. The filters live in the address
  (`/calls?type=missed&when=yesterday&line=<id>`), so a view can be kept as a bookmark, and addresses from before
  (`outcome=`, `sort=`) still open. A search with three digits or more may be a phone number, so it stays out of the
  address and is kept for that tab's history entry only.
- **What was said** (`conversations.search`, PANT-4255, `src/records/SaidLines.tsx`): with words in the search box, the
  lines of transcripts and notes that hold them stand over the list, each with who said it, when, and the time in the
  conversation. Five at first, then "Show more lines". A line opens its conversation at that line
  (`/calls/<id>?of=<receptionist>&at=<line>`), which is marked and brought into view; no sound starts. A line of the
  notes opens the conversation. A device without `read_sensitive` sees only the list.
- **People** (`conversations.people`, `src/screens/People.tsx`), the other half of the switch: everyone who called, one
  line each for a company, with the number, the names they gave, how many times, who answered and the last time. The
  phone line and the time narrow it. Callers without a number are one line at the end. Pressing one opens their
  conversations.
- **A receptionist that could not be read** is named above the list; the others are still shown.
- **Going on now**: a conversation in progress of anyone listed is a row on top, marked "Live", with the caller's
  last words and the time so far. It opens the live view. When it ends it says "Just ended" until its finished
  row is in the list. In the row of receptionists and in the chooser, a face in a conversation has a ring and
  the word "live"; a company says how many.
- A row's link says whose conversation it is (`/calls/<id>?of=<receptionist>`), so it opens whoever is chosen, and Back
  returns to the same list. An address with the id alone asks `conversations.find` who holds it
  (`src/app/ForHolder.tsx`). A device without `read_sensitive` sees "Hidden for this device" and no summary.
- **Call detail** (`calls.show`): the outcome and why, channel, runtime, model, the rules hash
  shortened to eight characters (the full value in its tooltip), the counters and the recording state.
  The transcript goes through the shared `Transcript`, each turn in its own labelled block, and the
  summary is marked "Summary written by Cardea from the call, untrusted". The caller's name and number
  come from the linked message (`messages.show`), marked. Event lines (forward attempted and its
  result, takeover, recording) come from `calls.events` when the server has it; until then, or on any
  error, the list is hidden. A forward names its target by id, never by number.
- **Mark and archive** (`calls.label`, `calls.archive`, PANT-4926, `src/records/Tidy.tsx`): on the call page,
  Real, Test and Spam mark the conversation; pressing the mark it has clears it. A test or spam one leaves All and is
  under its own button. Archive takes it out of every list but Archived, and "Put back in Conversations" undoes it.
  Nothing is deleted: the recording, notes and memory stay. The same is `cardea calls label <id> <real|test|spam|none>`
  and `cardea calls archive <id> [--undo]`, and the operator API and MCP.
- **How callers are told** (`src/settings/RecordingWords.tsx`, on a receptionist's settings): short, long or own
  words, each with the exact first words from `settings.recording`. A change is an approval ([recording.md](recording.md#the-announcement)).
- **Recording on the call page** (`src/records/Playback.tsx`): a call recorded with audio has a
  "Play recording" button and a play button beside each line's time. The first play fetches the audio
  from the operator listener's playback route with the token in the header, keeps it in a `blob:` URL
  (which the CSP's `media-src` allows) and shows the `<audio>` player. A line plays from its `at_ms` less
  the call's `audio_lead_ms`, and the line playing is marked (`aria-current`). A line with no time has no
  button. A call kept as text only says "Transcript only" and has no player
  ([recording.md](recording.md#play-a-recording)).
- **Contacts** (`contacts.list`, `src/screens/ContactList.tsx`): the people the receptionist has talked to,
  newest first, with the names they gave, how to reach them, how many conversations and their level. The
  search runs on the server over name, number and email. A row opens the person's card
  (`/contacts/<id>`); looking a card up by id, number or email is one step further.
- **Messages** (`messages.list`, up to 500): unread first, newest first within each group. Name,
  callback number, reason and note each sit in their own caller block, and the summary in its own
  "Summary written by Cardea" block. "Mark read" calls `messages.mark_read` and moves the message below
  the unread ones.
- **Unread badge**: `UnreadProvider` (`src/app/unread.tsx`) asks `messages.list` with `unread: true`
  for the selected receptionist, and the messages screen updates the count after it loads or marks one
  read. The navigation shows it next to "Messages"; a device that may not read messages shows none.
- **Scopes**: `calls.list` and `calls.show` need `read`; `messages.*` reads need `read_sensitive`, and
  `messages.mark_read` needs `write`. A device without `read_sensitive` sees "This device may not read
  transcripts" in place of the transcript and the messages, while the outcome, counters and facts
  still show (from `calls.show` with `sensitive_withheld`, or from `calls.list` when `calls.show`
  itself is forbidden).

`test/contract/calls-messages.test.ts` renders the three screens and checks that every operation they
call is registered, every input parses with its input schema, every answer they read is one the output
schema accepts, and every untrusted field they read is one the schema marks. The metric
`ui.calls_list_render_ms` (`test/screens/list-metric.test.tsx`) reports the median of ten renders of
200 calls; the target is 100 ms.

## Meetings

`/meetings` (`src/screens/Meetings.tsx`, pieces in `src/meetings/`) lists the meetings of the selected
receptionist and lets the operator decide, join and leave. [meetings.md](meetings.md#in-the-operator-ui)
says what it shows.

- **The list** is `meetings.list`, read when the screen opens, after each `meeting.state` event, when the
  window comes back and every 30 seconds. `meeting.state` events are live only and are not replayed.
  When Cardea does not answer, the last list stays with the time it was read.
- **Actions** are `meetings.approve`, `decline`, `join`, `leave`, `open` and `sync`. What asks first shows
  the operation's own text, sent back word for word. The server's refusal of an action is a fixed sentence
  without a link, a number or text from the invitation, so it is shown as it is. When the pressed button goes
  with its row, the focus moves to the line that says what happened.
- **The way in is never in the page.** `meetings.open` goes straight to a new tab (no opener, no referrer)
  or to a `tel:` address; only an `https:` link is opened. The join form empties its one field after
  every answer and puts nothing into the address or any storage.
- **On the live panel** (`src/live/MeetingBar.tsx`) the meeting comes from the events the panel already has,
  and from the list when the panel opens in the middle of one. It needs no stream of its own.
- **Notifications** (`src/notify/meeting-state.ts`): `held`, `operator_asked` and `missed`, each once per
  meeting. Clicking one opens `/meetings`.
- **Coming and past** (PANT-3659): Meetings is its own menu entry, no longer a tab under Conversations. The
  list has two groups: Coming (Held, Now, Upcoming) and Past. Each past meeting links to its page with
  "Notes and actions".
- **A past meeting's page** is `/meetings/:id/notes` (`src/meetings/MeetingPage.tsx`); `/meetings/:id` alone
  still opens the list with that meeting's Details. The page reads `meetings.show` for the time, platform and
  the invitation's title, and with its `call_id` shows the notes (`calls.notes`, through the call page's own
  `src/records/Notes.tsx`) in this order: summary, decisions, action items, topics, then the transcript
  (`calls.show`). Ticking an item is `calls.items.tick`, kept by the service, so it shows after a reload and
  on another device. **Copy** writes the notes as plain text (`src/records/notes-text.ts`): any address of
  this install (its origin and `/ui/` paths) is left out, and so is the invitation's title. Every word from
  the meeting is marked text. A meeting Cardea was not in has no `call_id` and the page says there are no
  notes. No new operation: the page uses existing ones only.
- **Words** for states, reasons and platforms are in `src/meetings/text.ts`.
  `test/contract/meetings.test.ts` fails when the server gains a code without words or a protected meeting
  setting that the settings screen would let the browser change.

A signed-in browser may also ask for `meetings.joiners.add`, which stores a pending approval and adds
nothing. No screen offers it.

Tests: J3.111 to J3.118 in `test/screens/Meetings.*.test.tsx`, PANT-3659 in `test/meeting-page.test.tsx`
(order, ticks across a reload and a second device, Copy, markup as text, keyboard, 390 and 1440 px),
`test/live/meeting-live.test.tsx`,
`test/pwa/meeting-notify.test.ts` and `test/screens/Settings.meetings.test.tsx`; J3.142 in
`test/contract/browser-access.test.ts` runs every action against the real operator listener.

### The panel in Google Meet

`panel.html` with `src/panel/` is a second page of the build, apart from the app: plain TypeScript, no router and no
sign-in, served as `/meet-panel` for Google Meet's side panel ([meetings.md](meetings.md#cardea-in-google-meets-side-panel)).
It is the only page another site may frame. Names, words and answers are set as text. Its style sheet takes in the shared ones by `@import`, so that the app keeps one sheet in its own order. Its set-up is
`src/meetings/MeetPanel.tsx`, at the end of **Ways into your meetings**.

## Call screen

`/screen/<meeting id>?receptionist=<slug>` (`src/screen/`, s24-screen-shell, proposed D125) is one window to keep
open during a meeting, on a second monitor or a phone. "Call screen" on the meeting bar and on a meeting card
that is coming up or under way opens it in a new window (`noopener`). It is behind the signed-in session like every
screen, on the operator listener only; the guest listener answers 404.

- **Its data** is `screen.show` once (the meeting's times, the purpose, the last roster and private notes the
  running service saw) and the receptionist's own event stream after that: `meeting.people` for who is on,
  `meeting.state` for whether the assistant sits in, `companion.note` for Cardea's notes. No pipeline of its own.
- **The band**: "Only for you: keep this off a shared screen", the time left until the scheduled end (then "Over by N min", or the time
  since the start when no end is known) as a `timer` that is never a live region, how many are on with recorders
  apart, and the purpose: the operator's own calendar title, or "No purpose given". Escape, a tap on the band or
  its button blanks every panel until pressed again; Cardea cannot know what is being shared.
- **Panels**: Notes, Overview, Research and Cardea, each one `aria-live="polite"` region. Overview lists who is
  on through `UntrustedText`, recorders apart, and marks the assistant "AI, listening" while it sits in. Cardea
  shows the private notes of this meeting, earlier ones from `screen.show` included, or says Cardea is not in
  this call. The transcript stays on the live panel, linked below.
- **Your notes** (s24-own-notes, `OwnNotes.tsx`): the Notes panel lists the operator's own notes, each marked
  "You" and shown through `UntrustedText`, pinned ones first, with a box under the list where Enter adds one.
  Pin/Unpin, Edit (Enter saves, Escape leaves the edit without blanking the screen) and Delete act on one note
  through `screen.note.add`, `.edit`, `.pin` and `.delete`. Every change is an operator-only `screen.note` event,
  so a note added on one open screen shows on every other one at once; a screen opened later starts from the
  notes `screen.show` gives. Notes work whatever the listening gate says, and stay on the call record after the
  call (the record's Notes tab lists them as "Your notes").
- **The gate** (s24-listening-gate): the screen's steps run only while Cardea is announced and listening in the
  meeting ([meetings](meetings.md#notes-only-you-see)). From `screen.show`'s `listening` and then the stream's
  `screen.state`, Notes says why when they do not: "Cardea is not in this call, so no notes from it", that Cardea
  is no longer in the call, or who stopped it in s18's words ("Your assistant stopped listening: somebody asked it
  to stop recording. It hears nothing more in this meeting."); the Cardea panel shows the same stop line. The stop
  line sits above the operator's own notes, which still work. `screen.state`, `screen.note` and the points step's
  events share one operator-only channel on the bus and the stream.
- **Points** (s24-points): Notes lists Cardea's quick points (`screen.point`) under the operator's own notes,
  pinned first, each naming its lines ("line 3", "lines 2 and 6"), with Hide and Pin buttons that call
  `screen.point.hide` and `.pin` (and their undo). A hidden point reads "Hidden point"; a change from another screen
  on the stream wins. The Overview lists "Agreed and still open" from `screen.agenda`: an item that moves keeps one
  row. All their words go through `UntrustedText`.
- **Research** (s24-research): the booking's brief from `screen.show`'s `brief`, each claim with its source, or "No
  brief for this meeting"; the names and sites heard (`screen.candidate`), each with Look up, which calls
  `screen.lookup`; and what each lookup came to (`screen.lookup`): the host, then the homepage's own description
  quoted with the time it was read, "Nothing found on its homepage", "The homepage did not answer" or why it was not
  looked up (not a company website, switched off, the call's 10 lookups). Open site opens the host's `https:` page in
  a new tab with no opener and no referrer; a refused lookup has none. The host, the description, the claims and the
  sources are outside text, shown through `UntrustedText` only; the description and the sources are never links.
- **Spend**: the band shows "Notes and answers: 12¢ of 40¢ so far" from `screen.show`'s `spend` and the stream's
  `screen.state`, with ", limit reached" at `screen.spend_cents`. Notes then says Cardea's notes and answers stopped
  for this call and that your own notes still work, and the own notes keep adding, editing, pinning and deleting;
  this is not the gate, so nothing says Cardea stopped listening.
- **Ask Cardea** (s24-ask-cardea): the Cardea panel has a question box above its notes ("Ask Cardea about this
  call", at most 500 characters). Ask calls `screen.ask` without waiting; "Thinking…" shows from the stream's
  `screen.ask` and the answer from `screen.answer`, naming where it came from ("From line 2; brief 1"), or "I could
  not find that in the call". A second question while one runs shows the service's refusal ("Cardea is answering a
  question; ask again when it has answered.") and keeps the draft. Questions asked before the window opened come
  from `screen.show`'s `asks`. Each of s18's notes shows its kind, sources and delivery state ("Sent to your Slack
  direct message."). The panel has no "say this" button: s18's "Ask about" and "Say" replies stay on the live
  panel's meeting bar, since they speak to the meeting, not about one note.
- **Layout**: three columns from 1280 px; from 768 px Notes and Cardea side by side with Overview and Research
  in tabs under the band; under 768 px the band and four tabs with counts of what is new since each was open.

Not proven live: `live-screen-meet`, `live-screen-phone`, `live-screen-stop`, `live-screen-own-notes`,
`live-screen-points`, `live-screen-cost`, `live-screen-ask` and `live-screen-lookup` in
[live-checks.yaml](live-checks.yaml). Names come
from the joiner's participant list; the operator's own name is among them, unmarked. The hosted joiner reports no
recorders. Tests: S24.01 to S24.05, the gate's S24.10 and S24.11, and S24.20 in `test/screen/`; S24.10 to S24.13 in
`apps/receptionist/test/screen/gate.test.ts`; the points, the list, candidates and spend in
`test/screen/points.test.tsx`; asking Cardea and S24.45 in `test/screen/cardea-panel.test.tsx`.

### The call screen rehearsal

`apps/receptionist/test/e2e/screen-rehearsal.test.ts` (s24-rehearsal, S24.60) runs one scripted meeting on the real
service, with stand-ins only: the assistant sitting in is a published `sitting_in`, the model is a scripted one, and
the lookup reads a fake homepage through the `lookupGet` seam of the test service (nothing leaves the machine). Two
headless Chromium windows sign in with a pairing code and open the call screen, one at 1920 x 1080 (three columns)
and one at 390 x 844 (tabs). The meeting shows, on both:

- from the start, the band, the purpose, the time and the brief; then "AI, listening" and who is on;
- a quick point, an agreed item and an open item, each with its lines;
- one of s18's notes, a typed question ("Thinking…", then the answer from line 3), a lookup from Look up
  ("Looking up…", then the homepage's description) and an own note added on the phone;
- a guest's "stop recording": both windows say Cardea stopped listening, the points, ask and lookup steps each
  publish their stop, and a further line reaches no model.

It prints how long each part of plan 9.3 took from what triggered it to what the screen shows, against its target,
and fails when one is over. A second test runs an hour of meeting on fake timers (one line a second, a question every
6 minutes) and prints the spend of plan 9.4: each run's cost from its stated tokens, and the total against
`screen.spend_cents`. With the plan's token sizes the points runs (every fourth with the list) and 10 answers come
to about 28¢ of 40¢, under the plan's 32¢; the lookup has no model and costs nothing. Without a built UI or an
installed Chromium the browser test skips and says why; the hour test always runs. These are Cardea's own times on
one machine, not a real meeting's: the live checks above are still `not_run`.

"Find a page" (`src/app/GoTo.tsx`, Ctrl K or the button in the top bar) goes to any screen or settings page by name.

## Setup wizard and settings

Settings is a short first page with a page for each area (PANT-3612): Bookings (`/settings/bookings`), How it thinks
(`/settings/thinking`), Connections (`/settings/connections`), Improve for others (`/settings/share`) and Every setting
(`/settings/all`), beside Your rules, How it runs, Phone line and Where it runs. Connections opens with "How it
fits together": the way a call travels and what each outside service is given, from the adapters chosen. An approval
shows what it does in one line; where it came from, its id and the terminal command are under Details.

`/settings` (`src/screens/Settings.tsx`), `/settings/setup` and `/settings/reconfigure/<capability>`
(`src/wizard/`) are the browser front end of the setup wizard and the settings of the selected
receptionist. They have no plan, rule or adapter of their own: every step comes from `wizard.next`,
every setting from `settings.show`, and applying runs the existing operations.

- **Wizard** (`Wizard.tsx`, `StepForm.tsx`, `Field.tsx`): one step per screen, as `wizard.next`
  returns it for the answers so far, with progress dots, Back and Next. Each field is drawn from its
  kind alone: `text` and `number` are inputs, `choice` is a set of options, `boolean` is two options
  with the step's own yes/no wording. A `silent` field is not shown and keeps its default. Next sends
  the answers to `wizard.next`; when the plan's checks reject one, the same step comes back with the
  messages, shown beside their fields. Steps the plan filters out with `when` never appear. A choice
  step's two buttons carry its skip field's own wording. **How it is built** (`StackList.tsx`) lists
  the pieces as text, each marked **Recommended** or with the section that chose it, and **Use the
  recommended set** goes on in one click. The
  browser validates nothing itself. Draft answers live in the page's memory only, never in
  `localStorage`, `sessionStorage`, a cookie or the address.
- **Secrets** (`SecretHandOff.tsx`): a `secret` field has no input. The step says "Secrets are typed
  at a terminal, never in a browser" and shows the exact command `wizard.next` names for it. While the
  page is visible it asks `wizard.next` again every 5 seconds and shows a tick once the value is
  held; it only ever learns whether a value is held. `wizard.next` refuses any value sent for a secret
  field, naming the field and never echoing the value.
- **Review** (`Review.tsx`): what will be created or changed, as the terminal's review page reads it,
  then the apply action: `receptionist.add` with the whole answers document for a new receptionist
  (one transactional apply, so pressing it again never adds the receptionist twice),
  `settings.wizard` for one capability. A write that asks for confirmation shows the exact text and is
  resent with it. An approval-required change answers 202: the screen shows "Waiting for approval"
  with Approve and Turn it down, and goes on to the finished page once it is approved. The browser's
  cards (PANT-3458) start, for a new receptionist, with "When you press Create" (it is made, then you
  can talk to it here by voice or typing; creating it charges nothing); say where the model really runs
  for the adapter picked, and that conversations go to that company when "own computer" was chosen with
  an online model; list each key once with the account it belongs to in plain words (a Calendly key
  used for both calendar and booking is one line); and gather parts left for later in one "Connect
  these next" card naming each part's button in Settings → Connections.
- **Finished page** (`Finished.tsx`, PANT-3459): the first two things after the test talk are "Connect your
  phone" (Settings → Phone) and "Connect your calendar" (the calendar wizard), for the parts not set up;
  whatever else was left for later follows under "What you left for later".
- **Try it now** (`TryIt.tsx`, PANT-3007): after a new receptionist is applied, a card offers a short
  typed try through `try.start`, `try.say` and `try.end`, with no memory and nothing stored. The
  receptionist's lines are drawn only from the envelope's `untrusted` part, as text. A line such as
  "fewer fillers" changes the try and starts it again; the words saying so are Cardea's. "Finish" shows
  what was tried, and "Keep it" sends `settings.set` for each change, which for these protected keys
  answers 202 and is approved right there.
- **Settings** (`Settings.tsx`, `src/settings/protected.ts`): the groups from `settings.show`, each
  setting edited in place and saved through `settings.set` with confirmation. Settings in the
  approval-required class (the level and whether it may respond, recording defaults, the fixed
  conversation rules and safety limits, adapters, install settings) carry a lock and the note "takes
  effect only after you approve it"; changing one creates a pending approval, decided in place, and the
  value shown stays the one in force until then. Adapters are changed only through "Reconfigure", which opens the
  wizard for that capability. The screen links to Devices.
- **Where your private notes go** (`src/meetings/NotesDestination.tsx`, PANT-3505): under Every setting, the
  live view (always) and the Slack direct message: none, a code waiting, or verified. The person names their
  Slack user or DM; that asks (`meetings.companion.slack.set`) and they approve it in place, which sends the code.
  Then the page asks to verify, and the code is typed in the box Approve shows; it goes in that one request and
  the page keeps none of it. A wrong code says so and changes nothing. A channel or a group is refused in plain
  words before anything is asked. Clearing it (`meetings.companion.slack.clear`) only needs its confirmation.
  Tests: `test/screens/notes-destination.test.tsx`.
- **Who takes a booking** (`src/value/BookingPolicy.tsx`, PANT-3506, D117): after Booking, in plain words and
  for every receptionist of the install. From which number the person takes a booking (70 shipped; everything
  below goes to the assistant), an optional together band (off, 45 offered, sitting in not built yet), the points
  per fact and per kind (from `value.policy.get`, which serves the shipped ones too), the role and assistant per
  outcome and the calendar limits. A low number never declines anybody, and the card says so. "What would change"
  lists each difference; "Ask for approval" sends `value.policy.propose`, which from a browser stores the pending
  `value.policy.apply`, approved in place. A stale revision is refused in plain words and nothing changes. Then,
  per request kind of the selected receptionist, how far Cardea assigns on its own (`value.autonomy.set`: Ask me
  every time, The assistant takes its own calls, Assign it and tell me): a raise waits for Approve in place, a
  lowering takes effect after its confirmation, and a raise the record supports is offered, never made by Cardea.
  Tests: `test/screens/booking-policy.test.tsx`.
- **Who answers the phone** (`src/screens/WhoAnswers.tsx`, PANT-3646): on How it runs, a choice between Cardea
  (recommended, the default) and each phone agent adapter `phone_agent.options` offers. The better and worse sentence,
  the price a minute and who hears the audio are the adapter's words. Choosing an agent at Retell asks for the adapter
  (approved in place), then the key in the usual key form with its sign-up link, the voice and one of the numbers
  already in the account. Before the last button the page says that the agent only gets public facts, that Cardea's
  safety check cannot step in while the other company runs the call, and that the other company records it.
  Publishing shows the number to call under "Try it on". "Go back to Cardea" says which agent was taken off which
  number and deleted. Its calls show in Conversations as "Answered at Retell". Tests:
  `test/screens/who-answers.test.tsx`; the browser walk `e2e/who-answers.e2e.ts` goes through choosing, the key,
  publishing, a finished call in Conversations and going back against the fake Retell server, at 1440 px and
  390 px, once by keyboard alone, with an axe contrast check in light and dark.
- **Scopes**: `wizard.next` needs `read`; the settings operations keep the scopes of the settings
  model, and a device without them sees the operation's own refusal.

Tests: UI.76 to UI.80 in `test/wizard/` and `test/screens/settings.test.tsx`;
`test/wizard/no-capability-ids.test.ts` fails if a capability id, adapter id or provider name is
written into the wizard or settings code. The server side is
`apps/receptionist/test/operations/wizard-next.test.ts`, which also checks that the terminal and the
browser see the same steps.

**Your own phone** on the Phone line page (PANT-3665, `src/screens/YourOwnPhone.tsx`) is the one phone Cardea may ring
by itself: the number, confirmed by answering a call, who calls, whether agents may ask for a call, and how the last
call went ([phone.md](phone.md#cardea-calls-you-pant-3665-d141)). The number is shown by its last two digits.
It uses the person route `POST /api/v1/ui/operator-phone`; a session limited to some receptionists
does not see the card. `e2e/own-phone.e2e.ts` walks it at 1280 and 390 px.

## Talk page

`/talk` (`src/screens/Talk.tsx`) is a typed test conversation in which the operator is the caller
("You are the caller in this test"). "Start" calls `talk.start` with the selected receptionist, the
text box calls `talk.say` with each line, and "End" calls `talk.end`. The conversation runs on the
local channel of the operator service (`apps/receptionist/src/channels/local/`), on the same host as
every other channel: `cardea start` builds it from the stored receptionist
(`apps/receptionist/src/core/stored-talk.ts`), it shows in the live list while it runs, and it is stored
as a call when it ends. It needs no phone number and no public address.

- **Transcript**: drawn only from the event stream, opened for the session `talk.start` returned and
  filtered to it, then reduced and drawn like the live panel. The replies `talk.say` returns sit in
  the envelope's `untrusted` part and are not drawn. The receptionist's opening line is the first event
  (`reply.spoken`, turn 0), here and on a phone call.
- **Outcome**: one line from trusted codes and the configured target's label: "Would forward to
  <label> (simulated)." or "Message taken.". A forward is never dialled from this page.
- **Limits**: two open test conversations per receptionist; a third start shows the server's message.
  A conversation idle for 5 minutes ends through the silence limit.
- **Talk by voice** (PANT-3415, D110): beside Start, one click asks for the microphone and talks to the
  receptionist's own local voice pair in the same tab (`src/talk/voice.ts`). The page opens a WebSocket to
  `GET /api/v1/ui/voice` on its own origin (`apps/receptionist/src/control/ui/voice-route.ts`) and sends the
  signed-in browser session's token in the first message, never in the address; the route accepts only a
  `ui` session with `write` for that receptionist, from a page of the same listener, one conversation per
  browser session. The operator token, API tokens and MCP cannot start one, and the token is in no log line
  or answer. Audio is 16 kHz mono PCM16 both ways; the route plays the microphone into a new `talk-` room
  of the running voice pair, where the voice worker answers and is interrupted by speaking over it. The
  transcript and the face follow the session's event stream as in a typed conversation. End ends it.
- **Voice on the Google key** (PANT-3420): when no local voice pair runs and the receptionist has a Google key
  (one for listening, or its Google model's), the same route talks through `core/talk-google.ts`: Google writes
  down what is said, the receptionist answers on the text path of a phone line (its approved model, rules, guard
  and monitor), and its own voice reads the answer (`channels/local/browser-voice.ts` paces it and stops it when
  the operator speaks). No second account is needed. Gemini Live is not used: it answers by itself and no model of
  it has passed the safety runs. `talk.voice` adds `heard_by` (`google`, `openai` or `own_server`, a speech server
  of your own, PANT-3460), and the page says whose service the voice goes to beside the button.
- **Setup knows what is done** (PANT-3617): the start page's Connect place ticks an offer only when the service
  has it (`useOffersDone` in `src/setup/first/ConnectPlace.tsx`, read from `person.phoneLine`, `settings.show` and
  the receptionist list), so "Not now" ticks nothing and a second browser ticks the same offers. The phone,
  calendar and knowledge pages opened from it carry `from=setup` (`fromSetup` in `src/setup/paths.ts`) and their
  way back reads "Back to setup" (`src/setup/BackToSetup.tsx`). In the setup chat the owner's own lines are a
  plain bubble; only the assistant's lines are marked as outside text. See [first-five.md](first-five.md).
- **Speak into a text box** (PANT-3517): a Speak button beside the setup chat's box and the Talk page's typed
  line (`src/components/DictationButton.tsx`, one component other boxes can use) writes down what is said and puts
  the words in the box, to change before Send; nothing is sent by itself. It is dictation, not a conversation:
  the page opens `GET /api/v1/ui/dictation` (`apps/receptionist/src/control/ui/dictation-route.ts`) with the same
  rules as the voice socket (a signed-in browser session with `write` for that receptionist, token in the first
  message, same listener, one at a time per session) and sends 24 kHz mono PCM16 in 20 ms frames. The words come
  from the speech-to-text voice already uses, chosen the same way: the local pair's speech (OpenAI or your own
  speech server) when it runs, otherwise the Google key. Before the microphone is asked for, the button reads
  `talk.voice` and says who hears the voice, or what is missing. No sound is kept or logged; Stop lets go of the
  microphone at once and the last words still arrive, and leaving the page closes it.
- **What the company does** (PANT-3524): when `knowledge.list` finds no entries, the page says the
  receptionist cannot answer about the company yet and asks what it does (`src/talk/knows.tsx`), in a box with
  the Speak button. Save calls `knowledge.add` with one public `info` entry, "What we do", and `answering: true`;
  from the browser that is a pending approval, approved in place with Approve here (D41, D110). Once approved the
  page says the next call answers from it. A refusal (a receptionist whose type cannot answer) is shown in plain
  words and the words stay in the box. Under it a link opens the Knowledge screen, which reads the website.
- **Answering sooner** (PANT-3435, `speech.early_answer`, off until set): once the operator's voice has been
  quiet for 150 ms, the Google listener tells the words so far, and the conversation starts the model on them
  while Google still waits out its 400 ms pause. The turn takes that answer only when its final words are the
  same; otherwise the answer is dropped and the model is asked again. Only the model call starts early: no tool,
  booking, memory write or spoken word comes before the turn is final, and a dropped call counts in the turn
  and cost budgets like any other. Words that hold the passphrase or end in three or more of its characters are
  never sent early. The setting applies to every voice channel that tells it when the caller goes quiet
  (the Talk page today); a realtime model (Gemini Live) is not affected.
- **When voice is not ready**: `talk.voice` answers `configured` and, when false, what is `missing`:
  `voice_runtime` (a link to that setting), `receptionist` (a link to Settings), `speech_key` (the key box
  for `voice_runtime.livekit` in the page, the terminal command second), `speech_server` (the speech server of
  your own does not answer at its address; the page says so and that Cardea sends the audio nowhere else,
  PANT-3460) or `not_running` (`cardea start`).
  With no `missing` the page says nothing about voice.
- **Plain http from another device**: browsers give the microphone only to https pages or this computer's
  own address, so the button is disabled and the page says to open it from the installed app on the https
  address or on this computer.
- **Scopes**: `talk.start`, `talk.say` and `talk.end` need `write`; `talk.voice` needs `read`.

`test/screens/talk.test.tsx` covers a typed conversation from start to outcome, Talk by voice (each
missing state, plain http, the stopped lines), and that the page sends what the talk operations accept;
`test/talk-voice.test.ts` the voice module; `e2e/talk-voice.e2e.ts` a browser walk against the real
service with a fake voice runtime: click, speak, hear, interrupt, end.
`e2e/spoken-setup.e2e.ts` walks a new install from the start page through "Talk it through" by voice (a scripted
intake model, fake Google listener and voice) to Create, Approve and "Call <name>" on the new assistant's card, with a
fake microphone and nothing typed after sign-in.

## The live face

A face with a 3D model (`models` in [character-format.md](character-format.md)) is drawn moving by
`src/live/LiveFace.tsx` inside the face panel: large on Talk beside the transcript, in the live view, and on
its own page with one button per state. The model comes from `GET /api/v1/characters/:ref/model` on the operator
listener, behind the session, as one self-contained GLB within 50 MiB; the page fetches nothing the file names.
`three` and `@pixiv/three-vrm` load only then, as a chunk of their own (`face-scene-*.js`) that the service
worker does not precache.

The face is moved by the meeting camera's own driver (`apps/receptionist/src/character/live-face/`), so a
face looks the same in the app and in a meeting. The expression follows `character.state`. On Talk by voice
the mouth takes its shapes from the audio playing, so it shuts when an interruption stops the audio.

- No model: the still picture, unchanged. The still is also shown until the first frame is drawn.
- Reduced motion: the expressions and the mouth only.
- No WebGL, a model that cannot be read, or fewer than 12 frames a second after a coarser try: the still picture
  and a line saying so.

`test/live/live-face.test.tsx` covers the scene and the fallbacks. `npm run ui:e2e:face -w @cardea/operator-ui`
(after `npm run build`, also part of `ui:e2e:service`) draws a small model built in the test in headless Chromium
with software WebGL: `e2e/live-face.e2e.ts` checks every state and the voice, and `e2e/live-face-interrupt.e2e.ts`
counts the red mouth's pixels every 10 ms and checks it is shut 150 ms after an interruption stops the audio.
`CARDEA_UI_E2E_SHOTS=<folder>` saves a laptop and a 390 px picture.

### The 2D face from layers

A face with layered 2D art (`layers` in [character-format.md](character-format.md)) whose assistant chose
`2d`, or whose 3D face cannot be drawn, is drawn moving by `src/live/LayeredFace.tsx` (PANT-3430). The same
driver picks the layers through `layeredFace` (`apps/receptionist/src/character/live-face/layered.ts`), so one
pose moves the 3D face and the 2D one with the same control names:

- Eyes: `closed` in a blink, `wide` when listening hard or surprised, `squint` in a broad smile, else `open`.
- Brows: `furrowed` when thinking, `raised` when pleased, sorry or unsure, else `neutral`.
- Mouth: the loudest vowel in the voice (aa `D`, ee `B`, ih `C`, oh `E`, ou `F`), else `X`. A variant the
  face lacks falls back to the nearest it has.
- The head turns, nods and tilts a little, and the eyes shift with the gaze.
- Reduced motion: the expression and the mouth only.

`test/live/layered-face.test.tsx` builds a test face and checks a full blink, the five mouths, the mouth
shut within 150 ms of an interruption, a different look for each state, and reduced motion.

## Development against a running listener

```
cardea token show --header-file ./operator.header
CARDEA_UI_DEV_HEADER_FILE=./operator.header npm run dev -w @cardea/operator-ui
```

The development server proxies `/api` to `CARDEA_HOST`:`CARDEA_PORT` (default `127.0.0.1:8752`) and
adds the header from that file to each request, read per request so a rotated token is picked up.
Keep the header file out of the repository. None of this reaches `dist`; the dist scan fails if the
variable name appears there.

## Browser smoke

`npm run ui:e2e` builds the app, serves it from `e2e/fake-server.mjs` (a stand-in listener on a free
local port, with the CSP above) and opens it in headless Chromium at 400 x 720 and at 1200 px. It
signs in with a pairing code on the sign-in screen (the stand-in accepts a fixed sample code), then
checks the shell, the navigation, the receptionist switcher and both layouts, and steers the sample call:
take over, say a line, end. At 390 x 844 it checks that the bottom bar does not scroll sideways, and that
every control of the bar and of More's sheet is on screen and at least 44 x 44 px. There must be no CSP violation and no request to another origin.

Without an installed browser it prints `skipped: no browser installed` and exits 0. Install one with
`npx playwright-core install chromium-headless-shell`, or point `CARDEA_UI_E2E_CHROMIUM` at an existing
Chromium binary.

`npm run ui:e2e:service -w @cardea/operator-ui` goes further, after `npm run build`: it starts the real
service in a scratch home with a receptionist on the phone path (a fake carrier and a scripted model
from the receptionist's test support), signs a browser in with a code from `cardea ui pair`, and watches,
takes over, speaks on, releases, puts through and ends a call, checking what the caller heard. It then
opens the other screens on the real service. `CARDEA_UI_E2E_SHOTS=<folder>` saves a picture of each
state, at phone and desktop size, light and dark; keep that folder outside the repository.

`npm run ui:e2e:phone -w @cardea/operator-ui` (`e2e/phone-path.e2e.ts`, after `npm run build`) is the
phone path from the operator's side. The wizard sets the operator address to a local https proxy in
front of the operator listener, whose certificate a CA made for this run alone signs; Chromium at phone
size trusts that CA only through its SPKI hash on the command line, and nothing is added to a trust
store. The test checks a secure context and an installable app, signs in with the code `cardea ui pair`
shows at a real terminal (Python's `pty`), turns push on, checks that the fake push service received
only `{kind, id}` for a pending approval, delivers that push to the service worker and clicks its
notification there, and checks that the approval opened. It then leaves a handover push unopened and
checks that the caller on the fake carrier hears the message line after `handover.wait_seconds` and that
the handover ends `message_taken`. It needs python3 and openssl as well as a browser.
`node ../cardea-ops/scripts/live-phone-path.mjs <slug>` runs the same steps on a real Android phone over adb, with
the real push service; it is the live check `pwa-on-a-phone` in `docs/live-checks.yaml`.

All three run in `scripts/verify` separately from `npm test`. The [browser gate](browser-gate.md)
also walks setup, audits contrast and checks PWA installability. A missing browser (or, for the phone
path, python3 or openssl) skips the step and fails verification.
