# Ariadne judge: the operator UI mapped and measured (PANT-2703)

Date: 2026-12-16. Story: `s11-ariadne-judge` (`.pHive/epics/cardea-s11-install-and-launch/stories/s11-ariadne-judge.yaml`). Decision: D76 (hard numbers on the UI before launch, independent of any model's opinion).

Ariadne, the operator's UI mapping tool, mapped every screen of the operator UI at desktop and phone sizes on a test install with invented data. It measured the five main flows and checked contrast in light and dark. Three problems came out of it and are fixed here, each with a test: finishing the wizard took 13 steps, the way into the wizard sat at the bottom of a very long Settings page, and the call banner's Dismiss button failed contrast. A fourth finding, the phone navigation hiding five screens off the edge, is recorded for later.

## 1. The answer

| Flow | Size | Before: steps / clicks / typing / screens | After: steps / clicks / typing / screens |
| --- | --- | --- | --- |
| Finish the wizard | desktop | **13** / 13 / 2 / 3 | **4** / 4 / 2 / 3 |
| Finish the wizard | phone | **13** / 13 / 2 / 3 | **4** / 4 / 2 / 3 |
| Approve a pending change | desktop | 2 / 2 / 0 / 2 | 2 / 2 / 0 / 2 |
| Approve a pending change | phone | 2 / 2 / 0 / 2 | 2 / 2 / 0 / 2 |
| Take over a live call | desktop | 2 / 2 / 0 / 1 | 2 / 2 / 0 / 1 |
| Take over a live call | phone | 2 / 2 / 0 / 1 (walked by script) | 2 / 2 / 0 / 1 (walked by script) |
| Read a message | desktop | 2 / 2 / 0 / 2 | 2 / 2 / 0 / 2 |
| Read a message | phone | 2 / 2 / 0 / 2 | 2 / 2 / 0 / 2 |
| Book a meeting | desktop | 3 / 3 / 3 / 2 | 3 / 3 / 3 / 2 |
| Book a meeting | phone | 3 / 3 / 3 / 2 | 3 / 3 / 3 / 2 |

Every flow starts on the live panel, the screen the operator UI opens on. A step is one press, including the flow's last one: Create the receptionist, Copy the command, Take over in its sheet, Mark read or Create meeting. The last press is mapped, not made, except for Take over, which the live crawl makes on the invented call. Typing counts the fields the flow has to fill. Screens counts distinct addresses; a sheet or a wizard step on the same address is not a new screen. Desktop is 1440 × 900; phone is 390 × 844 with touch.

- **No flow is over ten steps after the fixes.** Finishing the wizard went from 13 steps to 4.
- **No dead ends.** The few Ariadne flagged are screens it found once and could not reach again, not screens without a way out (section 4).
- **No contrast failures remain in light or dark.** Before the fix, the Dismiss button on the call banner failed at both sizes and in both themes (section 5).

The numbers came from `../cardea-ops/scripts/research/ariadne-judge` (section 7), run on this branch after merging `dev`. "Before" is the same code with this story's three UI fixes taken out. The before and after runs differ only in those fixes.

## 2. How each flow was measured

- **Approve a pending change, read a message, book a meeting**: found by Ariadne in its crawl at both sizes, from its own graph (`ariadne digest`).
- **Take over a live call**: found by Ariadne at desktop. At phone size, Ariadne opened the sheet, but its presses inside the sheet timed out (section 6, gap 6). Pressed by Playwright at the same size, both buttons work, so the judge walks this flow by script wherever Ariadne does not reach its end. The baseline's phone figure comes from that walk, run against a test install of the baseline build.
- **Finish the wizard**: walked by script at both sizes, because Ariadne cannot explore past the wizard's first step (section 6, gap 1). After the fix, Ariadne does reach the Review in its own crawl (Settings, Set up another receptionist, Skip to review, with the two fields typed), but cannot return to it to record Create the receptionist. The walk presses what an operator in a hurry would press: Skip to review where it exists, otherwise the step's own skip button ("Skip for now", "Use the recommended set"), otherwise its main button. It stops at Create the receptionist without pressing it, and counts the way Ariadne counts a flow.
- **Typing in Book a meeting** is 3: the new meeting form's required Title, Starts and Attendees. Ariadne reports 0 here (section 6, gap 5).

Before the fixes, finishing the wizard went through ten wizard steps on top of the way in:

> Settings → Set up another receptionist → type Slug, Brand → Next (Your receptionist) → Next (What kind of receptionist) → Skip for now ×4 (Phone provider, Where it runs, Integrations, Character) → Use the recommended set (How it is built) → Next (Screening) → Next (Where a fit caller is put through) → Next (Call recording) → Create the receptionist

After the fixes:

> Settings → Set up another receptionist → type Slug, Brand → Skip to review → Create the receptionist

## 3. Fixes, each with a test

| Problem found | Fix | Test |
| --- | --- | --- |
| Finishing the wizard took 13 steps; every step after the first has a default or can be skipped | **Skip to review** on each wizard step. It answers the remaining steps the way Next and Skip for now would, with each step's defaults, and stops early at a step the plan refuses (its problems show) or at a step that waits for a value given at the terminal (D41). Back still goes one step at a time. | `apps/operator-ui/test/wizard/skip-to-review.test.tsx` |
| The way into the wizard, "Set up another receptionist", was the 91st of 92 controls on Settings, about 10,500 px down the page at desktop size | The "More settings" links (Set up another receptionist, Devices) sit under the Settings heading, above the settings list | `apps/operator-ui/test/screens/settings-setup-link.test.tsx` |
| The call banner's Dismiss button: 3.53:1 in light (#14595c on #e0a030), 1.17:1 in dark (#6cc0be on #f0b84a), at both sizes; WCAG 2 AA needs 4.5:1 | The banner's secondary button takes the banner's own text colour (`--color-on-accent`) for its text and border | `apps/operator-ui/test/contrast/call-alert.test.tsx` (checks the token ratios in both themes) |

The wizard fix is small on purpose: PANT-2709 ("How it is built") and PANT-2699 ("Where it runs") changed wizard steps at the same time. Skip to review uses each step's own skip field and defaults, so it works for their steps without changing them.

## 4. Dead ends

Ariadne flagged a few screens as dead ends: before the fixes, two on desktop and none on phone; after them, two on desktop, one on phone and one in the phone-size live crawl. None is real, and none has a single recorded action, not even the navigation every screen carries. Ariadne found each of these screens once and could not get back to it:

- **`/ui/settings/setup`, the wizard's second step (What kind of receptionist), before; its Review, after.** Ariadne reached the step once, by typing the first step's Slug and Brand and pressing Next (or, after the fix, Skip to review). To explore it, Ariadne replays only that press, without the typing; the wizard refuses an empty first step, so Ariadne never got back and recorded no actions there. The second step has Back and Next; the Review has Back and Create the receptionist.
- **`/ui/settings/reconfigure/memory`, the Mnemosyne step.** The same thing, with a choice instead of typing: Ariadne reached the step by choosing Mnemosyne, and its replay pressed Next without that choice. On that step, Next waits for a value that is entered at the terminal (D41), and Back leads out.
- **The Take over sheet in the phone-size live crawl, after.** Ariadne's presses inside the sheet timed out (section 6, gap 6). The judge's walk at the same size presses Take over in the sheet and then Release, and both work. The desktop crawl presses both buttons in the sheet.

In the judge's summary, a dead end with no recorded action is marked as one Ariadne did not reach again. Every screen Ariadne reads has the navigation, so a real one would still show actions.

## 5. Contrast

The check is axe's `color-contrast` rule (WCAG 2 AA). It ran in light and dark at both sizes on every address the crawl found, on three opened states (the new meeting form, the wizard's review and the Take over sheet), on the live panel during a call and on the call banner. That made 152 screen checks in each run.

- Before: 4 failures, all the banner's Dismiss button: 3.53:1 in light and 1.17:1 in dark, at both sizes.
- After: none.

The banner only shows on a screen that is already open when a call comes in. The judge therefore opens Messages first and then starts the call. A screen loaded after the call started shows no banner, which is why an earlier run missed it.

## 6. Ariadne's gaps

Ariadne itself was not changed (out of scope); each gap below is for its own board. The judge works around the first three.

1. **A replay repeats the press, not what was typed or chosen before it.** A screen reached by filling a field or choosing an option and then pressing Next cannot be reached again, so it is never explored and shows as a dead end. In Cardea this hits every wizard step after the first. The judge walks the wizard by script.
2. **A press that changes nothing visible leaves no edge.** Copying a command, a write the crawl blocks, or a button whose only effect is on the server cannot end a flow. The judge maps such final presses through `safety.actionPatterns`; mapped controls get an edge and are never pressed.
3. **Ariadne's contrast pass sends GET requests only, and skips states without an entry address.** Every read of Cardea's operator API is a POST, so the pass would check error screens. The judge runs the same axe rule in a signed-in browser that may send the reads, on every address, and opens the sheets and forms itself.
4. **The settle step waits for the network to go idle, which never happens with an open event stream.** Each action then waits the full settle timeout and the page is read once at the end. The judge blocks the event stream in the main crawl, where nothing happens live. In the live crawl the stream is needed, so that crawl is short.
5. **Typing counts required fields only when the flow ends on a form submit.** If the last press is classed by an action pattern (Create meeting matches `create`), the form's required fields are not counted: Ariadne reports 0 for Book a meeting, against 3.
6. **On the phone-size live crawl, presses inside the modal Take over sheet time out** (5 s each, Cancel included). At the same size, with touch, a Playwright press on the same buttons works, and nothing covers them. Desktop is fine.
7. **A screen's share of presses (`maxActionsPerState`) is cut in page order.** Links at the end of a long screen are never followed. This is how the Settings problem in section 3 showed up, as "not reachable". The judge maps the 55 per-setting edit buttons (`^change `) so the links fit.
8. **A list in the config replaces Ariadne's default instead of adding to it.** To add one action pattern, the judge repeats all of Ariadne's defaults (`ACTION_PATTERNS` in `../cardea-ops/scripts/research/ariadne-judge-lib.mjs`).
9. **Visibility does not account for content scrolled out of a container.** At 390 px the bottom navigation was 725 px wide, and Ariadne reported all twelve links "visible" (section 8). Since PANT-2739 the judge measures each flow's first press itself (section 10).
10. **A control whose name changes after the page loads stops a replay.** For example, "Messages" becomes "Messages, 1 unread" when the count arrives. The judge leaves the navigation out of the screen signature.

Ariadne allows one crawl per lock by design (its decision D4), so the judge gives each size and phase its own `ARIADNE_LOCK` to crawl both sizes side by side.

## 7. How to run it

```sh
npm run build
../cardea-ops/scripts/research/ariadne-judge --ariadne "$ARIADNE_DIR" --scratch "$SCRATCH/ariadne-judge" --out docs/research/ariadne
```

It starts a test install over the repository's fakes (fake carrier, tunnel and scripted model), with the network held to loopback. It seeds invented data: a call that left a message, a change waiting for approval, a booking, and an event type set at the terminal. It signs in through the real sign-in screen with a pairing code and runs Ariadne at both sizes. A short crawl of the live panel follows, during one invented call per size. The run takes about 25 minutes. `--hold` starts and seeds the install, then waits with an invented call in progress, so Ariadne can be run against it by hand.

What it may do: read every screen, type invented values, and take over the invented call and hand it back. It sends no other writes (Put through, End, typed lines, Approve, Mark read and the like are blocked or only mapped). It presses nothing that signs out, and it never leaves the test install.

## 8. Found and not fixed here

- **On a phone, five screens were off the edge of the navigation bar. Fixed by PANT-2739 (section 10).** At 390 px the bottom bar was a single row 725 px wide that scrolled sideways, with nothing to show there was more. Meetings, Talk, Character, Settings and Approvals started beyond the edge, and LinkedIn was cut. Three of the five flows begin with one of those links: Approvals, Meetings and Settings. Steps did not count the sideways scroll.
- **Settings is the heaviest screen**: 91 to 92 controls and about 980 words at both sizes, one "Change" button per setting. Ariadne does not mark it heavy, but grouping or folding the settings would help.
- **New meeting cannot pick an event type.** Create meeting is refused with "Give an event type, or set booking.event_type first." until `booking.event_type` is set at the terminal (a protected setting). The judge sets it while seeding.

## 9. Files

- `docs/research/ariadne/`, from the after run:
  - `summary.md`
  - `map-desktop.json` and `map-mobile.json` (the main crawl); `map-live-desktop.json` and `map-live-mobile.json` (the live panel during a call)
  - `measures-*.json` (per screen and per flow)
  - `contrast.json`
  - `walks.json` (the scripted flows)
- `docs/research/ariadne/before/`: the same summary, measures, contrast and walks from the before run, without the maps.
- `docs/research/ariadne/phone-nav/before/` and `phone-nav/after/`: the summary, `starts.json` (where each flow starts) and the walks from the two PANT-2739 runs (section 10).

## 10. The phone navigation (PANT-2739)

Below 900 px the bottom bar now holds Live, Messages, Meetings and Approvals, the screens where four of the five flows start. Its fifth item, More, opens a sheet with the other eight screens (`docs/operator-ui.md`, Shell). From 900 px nothing changed.

Ariadne counts a control scrolled out of the bar as visible (gap 9), so the judge now measures each flow's first press from the live panel itself, at both sizes. It records the press (a link, or More on a phone), its box, and whether the whole control is inside the window with a press at its centre landing on it. It also checks the control is at least 44 px each way. The table heads `summary.md`, and the numbers are in `starts.json`. Both runs used the same judge on the same `dev`. The only difference is that the before run did not have the navigation change.

| Flow | First press at 390 × 844, before | On screen | After | On screen |
| --- | --- | --- | --- | --- |
| Finish the wizard | link "Settings" at x 572 | no | button "More" at x 339, 51 × 44 | yes |
| Approve a pending change | link "Approvals" at x 627 | no | link "Approvals" at x 229, 111 × 44 | yes |
| Take over a live call | button "Take over" at x 25 | yes | the same | yes |
| Read a message | link "Messages" at x 167 | yes | link "Messages" at x 44, 110 × 44 | yes |
| Book a meeting | link "Meetings" at x 416 | no | link "Meetings" at x 154, 74 × 44 | yes |

- **Flows that start off the screen: 3 of 10 before, 0 of 10 after.** At desktop size every first press was and is on screen.
- **Steps are unchanged except finishing the wizard on a phone, 4 → 5.** Settings is in More's sheet, so the walk presses More and then Settings. The four before did not count the sideways scroll needed to find Settings. Every other flow and size has the same steps, clicks, typing and screens before and after.
- **Ariadne's phone crawl reaches all 33 addresses, the same as before.** Screens outside the bar are reached through the More sheet, which Ariadne records as the dialog "More". With a sheet state for each screen, the crawl reached its budget of 110 states (59 before). On the phone, each screen now has fewer branches, because it holds fewer navigation links: 12 against 25 for approving, 14 against 27 for reading, and 21 against 41 for booking.
- **Contrast: 152 screen checks in each run, no failures.**
- The judge's wizard walk and its typing use the first step's field names from PANT-2702 ("Name callers hear", "Short name for commands"). With the old names ("Slug", "Brand"), the walk stopped at the first field.

A map lists each screen with its id, address, headings, dialogs, depth and number of controls, and the actions between screens. Actions found on nearly every screen (the navigation, Sign out, Pop out) are listed once under `everywhere`, with the number of screens they were found on. Addresses are relative; nothing in the files comes from outside the test install, and every name, number and address in them is invented. No screenshots are kept.
