# Meet page capture (PANT-2802)

The Meet adapter (`apps/receptionist/src/adapters/channel/meet-browser/meet-page.ts`) reads Google
Meet's page. Its tests run against saved copies of that page in
`apps/receptionist/test/fixtures/meet/`:

- `recorded/<id>.html`: a real Meet page, captured and scrubbed with this tool.
- `synthetic/<id>.html`: a hand-written stand-in, used only while no recording of that id exists.

A recording always wins over the stand-in with the same id. `node scripts/meet-fixtures.mjs status`
prints how many states have a recording.

## Recording a state

Use the receptionist's signed-in Chrome on the Cardea-owned hidden display (PANT-3218).
Never open a visible window or copy a login into the offline fixture browser. Use the isolated profile signed in by
`meetings.joiners.sign_in` (PANT-3219). Stop if that seat is unavailable. Use consenting test
participants only. Discard earlier capture kits, whose output included free text.

### Automated pre-join capture

Run `npm run build` first. On the installation holding the signed-in test receptionist,
provide the expected address in `CARDEA_CAPTURE_ACCOUNT` and the controlled room URL
in `CARDEA_CAPTURE_ROOM` through the private runner environment. Set `scope` to that
receptionist’s absolute `adapters/channel.meet-browser` directory. From a private
scratch directory outside the checkout, with `repo` set to its absolute path, run

```sh
node "$repo/scripts/meet-capture/prejoin.mjs" "$scope" join-now
```

Supported states are `join-now`, `join-now-without-camera`, `ask-to-join`, `mic-permission-needed` and
`continue-without-mic-and-camera`. The command checks the signed-in account on
a hidden display, opens the room without clicking Join, waits for the visible
warning or named button and writes only checked, reduced HTML. It refuses to overwrite a file.
Review and import as in steps 4–5 below.

### Other states in the hidden test seat

1. Bring Meet to the state to record. `states.json` lists the 14 states, the fixture ids each one
   needs and how to reach it. Most need a second participant; some need a second account.
2. Open DevTools, paste the whole of `capture.js` into the console and press Enter.
3. Run, with the real names on the page mapped to placeholders:

   ```js
   cardeaCapture('guests-waiting', { names: { 'Real Name': 'Example Person' } })
   ```

   The placeholders allowed are `You`, `Example Desk`, `Example Person`, `Example Guest`,
   `Example Visitor` and `Example Host`. The tool also finds the signed-in name, caption speakers
   and "Admit <name>" labels by itself.
4. Check the reduced file locally. Only the fixed UI vocabulary and scripted lines survive.
   For two speakers use Example Person saying “Shall we look at the plan?” and Example Guest
   saying “Yes, I have ten minutes.” Map the same person consistently across participant changes.
   If a needed control disappears, review its generic label or hook for the allowlist in
   `capture.js` and recapture. Never add personal strings or hand-edit a recording.
5. The browser downloads `<id>.html`. Import it, from the folder it was saved in or by its path:

   ```sh
   node scripts/meet-fixtures.mjs import guests-waiting.html
   ```

   Import runs the same checks as `npm run scan` and writes nothing when one fails.

The script reads the page once and downloads a file. It clicks nothing and sends nothing.

## What the scrub removes

Scripts, styles, frames, media, every URL (avatars included), inline handlers, the names above,
addresses, phone numbers and the meeting code (in text and in attributes). Unknown text, class names and attributes are discarded. Elements that were hidden or had no box get an inline `display:none` or
`visibility:hidden`, because the stylesheets are not kept.

`scripts/meet-fixtures.mjs check` (part of `npm run scan`, so part of `scripts/verify`) checks
every fixture again with `rules.mjs`. For names it cannot know, put them in `CARDEA_SCAN_DENYLIST`
before you commit.

## After importing

- Run `npx vitest run apps/receptionist/test/adapters/meet-browser apps/receptionist/test/conformance/meeting-join.google-meet.test.ts --maxWorkers=2`.
- If a real page reads differently from its stand-in, the `READINGS` table in
  `meet-page-fixtures.test.ts` fails. That is the finding: fix `meet-page.ts` (PANT-2805,
  PANT-2806), not the recording.
- When all states are recorded, `node scripts/meet-fixtures.mjs status --require-recorded` exits 0
  and `CARDEA_MEET_REQUIRE_RECORDED=1` makes the DOM test fail on any stand-in.

## Browser for the tests

The DOM tests load the fixtures in Chromium through `playwright-core`, with the network refused.
They look for `CARDEA_MEET_CHROMIUM`, then Playwright's cache, then a system Chrome or Chromium,
and fail with an install hint when there is none.

## Capture acceptance

Use a controlled test meeting with consenting participants and scripted, non-sensitive
speech and chat. Review the downloaded HTML locally before
sharing it. Never upload a raw page, a Chrome profile or session credentials.

For PANT-2802, check capture in Chromium with Trusted Types enforced and reject residual
participant and speaker names even when they appear only in attributes. Replay all 17
files for the 14 states with `CARDEA_MEET_REQUIRE_RECORDED=1 scripts/verify`. A successful
run on synthetic pages exercises the harness only. The live two-participant call test
is tracked separately in PANT-2803.
