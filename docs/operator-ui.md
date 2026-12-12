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
| `npm run build` | Builds the packages, then `vite build` for the UI into `apps/operator-ui/dist` |
| `npm test` | Every Vitest project, including `operator-ui` (happy-dom) |
| `npx vitest run --project operator-ui` | Only the UI tests |
| `npm run ui:e2e` | Browser smoke (see below) |
| `npm run tokens -w @cardea/operator-ui` | Regenerates `src/styles/tokens.css` |
| `npm run dev -w @cardea/operator-ui` | Vite development server with the API proxy |

## Layout

```
apps/operator-ui/
  scripts/tokens.mjs      brand tokens -> src/styles/tokens.css (generated, do not edit)
  src/styles/base.css     base classes from the approved samples; tokens only, no literal values
  src/components/         Button, ConfirmButton, UntrustedText, Transcript, StatusLine, EmptyState, Mark
  src/api/                session, operations (types), client, events (stream and store)
  src/app/                App, Shell, routes (one line per screen), services, media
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

## Shell

At the design width (360 to 420 px) the shell is one column: the top bar (mark, receptionist
switcher, "Pop out"), the screen, and the bottom navigation (Live, Calls, Messages, Talk, Settings,
Approvals). From 900 px it is two panes, navigation on the left. The switcher lists receptionists with
`receptionist.list` and selects the first. "Pop out" opens the live panel in a 400 x 720 window.

A screen story replaces its placeholder by changing its own line in `src/app/routes.tsx`.

## Approvals

Some changes take effect only after a person approves them **at a terminal on the machine that runs
Cardea** (D41): turning on responding, raising the level, changing adapters, rotating tokens, changing
the fixed conversation rules or the recording default, and entering secrets. Asked from the browser,
the API or MCP, such a change answers HTTP 202 with a pending approval and changes nothing. **The
browser never approves or rejects anything.**

- The Approvals screen (`src/screens/Approvals.tsx`) lists what waits with `approvals.list`, the
  operation behind `cardea approvals list`: the id, the described change, which surface asked and a
  countdown to its expiry. It fetches on load, every ten seconds while the page is visible, when the
  page becomes visible again and on window focus; an entry leaves the list when its expiry passes.
- Each entry shows "To approve, at a terminal on the machine that runs Cardea:" and the exact command
  `cardea approve <id>` with a Copy button. There is no approve or reject control and no call that
  approves.
- The navigation item carries a badge with the count (`ApprovalsBadge` in `src/app/approvals.tsx`).
- Every operation call goes through `withPendingNotices`: any 202 `pending_approval` answer becomes a
  notice (`src/app/PendingNotice.tsx`) with the id and a link to the Approvals screen.
- A described change the API marks as outside text (`untrusted["approvals[<i>].summary"]`) is shown
  through `UntrustedText`, labelled "Described change, untrusted data".

Tests: `test/screens/approvals.test.tsx` (list, countdown, badge, the command and the Copy button, no
approve control, inert outside text), `test/api/pending-notice.test.tsx` (a 202 becomes a notice) and
`test/build/no-approve-call.test.ts` (no approve operation name or route in the source, the client's
operation list or the built bundle). Run them with `npm test -w @cardea/operator-ui -- approvals`.

## Outside text and safety rules

- Text that came from outside (callers, the receptionist's replies, summaries, translations) arrives
  in the API's separate `untrusted` field and is shown only through `UntrustedText`: a React text node
  in the dashed block with its label ("Caller, untrusted data" and so on).
- No raw HTML anywhere: `test/build/no-raw-html.test.ts` rejects `dangerouslySetInnerHTML`,
  `innerHTML`, `eval` and the other HTML sinks in `src`.
- The bundle is self-contained: no inline script or style, no source maps, nothing loaded from another
  address. `test/build/dist-scan.test.ts` builds the app and checks this. The listener serves it with
  `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:;
  frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.
- The bearer travels in the `Authorization` header only, never in an address or a cookie, and the
  session keeps it in memory. A 401 signs out; a `confirm_required` answer shows the exact text and
  sends the call again with it once accepted; HTTP 202 is a pending approval to finish at the terminal
  with `cardea approve <id>`.

## Event stream

`openEventStream` reads `/api/v1/events/stream?slug=<slug>` with a fetch-based reader so the bearer
can go in the header. Each frame's `id` is its `seq`. On `reset`, or when the connection drops, it
reconnects with `Last-Event-ID` set to the highest `seq` seen. `createEventStore` keeps one entry per
`seq` in order, however the frames arrived; `useEvents` reads it from React.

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
checks the shell, the navigation and both layouts, with no CSP violation and no request to another
origin. A production build starts signed out until `ui-auth-session` lands, so the switcher shows
"Receptionists unavailable".

Without an installed browser it prints `skipped: no browser installed` and exits 0. Install one with
`npx playwright-core install chromium-headless-shell`, or point `CARDEA_UI_E2E_CHROMIUM` at an existing
Chromium binary.
