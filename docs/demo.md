# Demo and set-up videos

The browser is the main way people set Cardea up; the terminal wizard is an extra. For people who
have not installed it, there are two ways to see that path first: a demo to click and type through,
and videos of the real set-up. Both are made from the current build, so they show what a person gets.

## The browser demo

The demo is the operator UI's real screens on a client that answers in the page. It needs no home,
no token and no key, sends nothing anywhere, sets no cookie, and says on every screen that it is a
demo ("Demo: example data and scripted replies").

A visitor lands on Home for Example Studio, an invented business that is already set up, with its
receptionist answering. Every page of the menu shows example data: calls and messages, meetings (one
with written notes and action items), bookings (one waiting for approval), contacts, knowledge, the
assistants Robin and Sky and their comparison, the phone number, the finished setup interview and an
approval. Everything in it is invented: names, `example.com` addresses and `+1 303 555 01xx` numbers.
Anything that would change something answers with one line, "Not in the demo: this needs Cardea
installed.", never an error.

The banner's "Try the setup" link opens the step-by-step setup wizard, which replays replies
recorded from the real wizard, and the receptionist set up there can be tried. The script follows one
set of choices; when a visitor makes another, the banner says that the steps after it are the usual
ones.

```sh
cardea demo               # serves the demo on 127.0.0.1 and prints its address
cardea demo --port 8760   # on a chosen port
```

`cardea demo` serves `apps/operator-ui/dist-demo`, built by `npm run build` (or only the demo with
`npm run build:demo -w @cardea/operator-ui`). It binds to 127.0.0.1 only and sends the operator UI's
content security policy with every file. It is not an operation: it owns the process like
`cardea start` and is listed in `operations/exclusions.ts`.

### Hosting it as a static page

`dist-demo` is plain static files with relative paths and no service worker, so it can be hosted
under any path on any static host. Serve it with the headers `cardea demo` sends (`UI_HEADERS` in
`apps/receptionist/src/control/ui/static.ts` is the source); the demo loads nothing inline and
nothing from another address:

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

On GitHub Pages, which sends no headers, `scripts/site-build` puts the demo under the website's
`demo/` folder and writes the same policy into its page as a `<meta>` tag (without
`frame-ancestors`, which a tag cannot carry). See [launch.md](launch.md#building-the-website).

### Keeping it on the real screens

- The demo client (`apps/operator-ui/src/demo/`) implements the same client interface as the real
  one, so the screens are the app's own and change with it. The example data in
  `apps/operator-ui/src/demo/examples.ts` is typed with each operation's real output, so a changed
  operation fails the typecheck, and `apps/operator-ui/test/demo/demo-full.test.tsx` renders every
  menu screen on it and fails on an error, a retry or "No receptionist selected".
- The wizard replies are recorded from the real wizard operation into
  `apps/operator-ui/src/demo/wizard-script.json` by
  `apps/receptionist/test/demo/demo-script.test.ts`; the test fails when the recording is out of
  date. Record it again with `CARDEA_DEMO_WRITE=1 npx vitest run apps/receptionist/test/demo`.
- `npm run ui:e2e:demo -w @cardea/operator-ui` builds the demo, runs `cardea demo` and, in headless
  Chromium, opens it on Home and walks every menu entry and tab at 390 and 1440 wide, light and
  dark. Then it follows "Try the setup" through every step, tries the receptionist, and opens the
  example calls and messages. It fails when a page shows an error or is empty, scrolls sideways, is
  covered by the banner, logs a console error, sets a cookie, leaves the script, is not marked as a
  demo, requests another address or breaks the content security policy. Without a browser it prints
  `skipped: no browser installed`, like `npm run ui:e2e`.

## Set-up videos

```sh
npm run build
npm run videos -w @cardea/operator-ui -- --out <folder outside the repository>
```

This writes two videos, as `.webm` and, with ffmpeg on the PATH, `.mp4`:

- `setup-browser`: `cardea setup browser` on a new, empty home, opened on the same computer without a code,
  and the real browser wizard walked to the finished screen. With `CARDEA_VIDEO_KEY_FILE` naming a
  file that holds a key for the suggested model, the key is then entered (it shows as dots) and a
  short test talk is held with the real model.
- `setup-terminal`: `cardea setup` on a new, empty home in a terminal, the same answers typed, played
  back in a small terminal on a page.

Both use the same answers as the demo (`apps/operator-ui/e2e/setup-walk.ts`): the name Example
Studio, the assistant Nora and every other answer
as offered. The throwaway homes are deleted afterwards and shown as `<home>`. The default folder is
`apps/operator-ui/dist-videos`, which git ignores. It needs Chromium (`CARDEA_UI_E2E_CHROMIUM` names
one) and `script`, which macOS and Linux have. `CARDEA_VIDEO_CLI` runs another `cardea` command
instead of the built one, for example `node_modules/.bin/tsx apps/receptionist/src/cli/main.ts`.

Make the videos again for each release and attach them to it (see
[updates.md](updates.md#verified-releases)).

## Interview videos

Short unscripted interviews with the receptionists (meet each one, a pushy seller, setting up by
talking) are planned in [launch-videos.md](launch-videos.md), with the rules that keep them to what
the release really does.
