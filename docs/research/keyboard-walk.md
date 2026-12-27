# The main paths with the keyboard only (PANT-3620)

Date: 27 December 2026, on 0.1.0-dev.33 plus the changes named here. A browser is signed in to the real service with
the carrier, the model and the calendar replaced by the fakes of the test support. Nothing uses a mouse and no script
moves the focus.

Run it again: `npm run build`, then `npm run ui:e2e:service -w @cardea/operator-ui` (the file is
`apps/operator-ui/e2e/keyboard-walk.e2e.ts`). `CARDEA_UI_E2E_WALK=<file>` writes every stop and every message as text.

## What is checked

- At each stop the focus is drawn, on the screen and not under a bar.
- After a change of page the focus is on the title of the new page.
- After an answer the focus is on something that names the place, never at the top of the document.
- A message given to a screen reader is not given twice within two seconds.

## The five paths

| Path | Finished with the keyboard | Where the focus is afterwards | What is said |
| --- | --- | --- | --- |
| Add a receptionist | yes | the title of the finished page | each step's title |
| A typed talk | yes | the button that starts another call | each line once, then "You ended the conversation." |
| One approval | yes | "Waiting for you" | "Turned down. Nothing changed." |
| One held booking | yes | "Bookings" | "Booking request turned down." |
| Switch answering on | yes | "Answering", with the question and Approve next | "On. It answers people who call or write." |

## Found and repaired

| Found | Now |
| --- | --- |
| After an approval, a booking decision, "Switch answering on" and the end of setup, the focus fell to the top of the page: a screen reader went silent, and Tab started at the menu again | The focus goes to the heading of the nearest part still on the page (`src/app/useKeptFocus.ts`), on every screen; the finished page takes it on its title |
| Approve and Turn it down were read with the operation's technical name | They are read with the change in words |
| Switching answering on asked about `New value: "true"` | It says `New value: on` |

## What this is not

It reads what Chromium hands to a screen reader: names, roles, live messages and the focus. It is not a run of NVDA,
JAWS or VoiceOver, and none is installed on the machine that runs the checks. Each decides for itself what to speak
and when, so a person who uses one should still walk these paths before a release says it was tested with one.

## The 30 judges, once more

Six simulated groups of five scored pictures of the same screens as in the last pass. One round moves by up to half a
point with nothing changed, so both versions were scored three times; the table holds the means of all three rounds.

| Group | Last pass (26 December) | 0.1.0-dev.33 | Change |
| --- | --- | --- | --- |
| First-time evaluators | 6.80 | 7.00 | +0.20 |
| Daily power users | 5.84 | 5.77 | -0.07 |
| Accessibility and contrast | 6.65 | 6.74 | +0.09 |
| Mobile and compact | 6.20 | 6.28 | +0.08 |
| Design, motion and craft | 6.57 | 6.34 | -0.23 |
| Decision makers | 6.76 | 6.72 | -0.04 |
| All 30 | 6.47 | 6.48 | +0.01 |

**The goal of the story, no group lower and the mean higher, is not met.** The mean did not move, and three groups are
lower by less than one round differs from the next. Pictures do not show motion, the keyboard or the focus, which is
most of what changed. Contrast: 176 screen checks in light and dark, none failed; no screen is wider than its window.

What the lower groups asked for most: work through a list with the keys and mark several at once; a shorter Home with
one thing to do; a lower top bar on a phone. These are tickets of their own.
