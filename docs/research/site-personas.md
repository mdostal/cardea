# The website, measured by Ariadne and read by thirty simulated visitors

Status: research, 2026-12-28, for story `s31-site` (PANT-3697), with passes 5 to 8 for the second step of the website (PANT-3713).

In short, first step (passes 1 to 4): four passes, each with Ariadne at desktop and phone sizes in light and dark, and the thirty-persona panel. The last pass has no Ariadne finding, no contrast fault and no dead end. Every comfort group and both device groups score at least what they scored in the first pass. Pass 3 did not meet that bar, because its one comfort-1 persona scored lower and the page went past 1,500 words, so a fourth pass was run. The panel is simulated. Read its numbers as a ranking of where to look, not as evidence about real people.

Second step (passes 5 to 8): this step added the face, the "what sets it apart" cards, the maker's other tools, and the ◇ mark in place of repeated "not proven live" sentences. The bar was that no group scores lower than in pass 4. Passes 6 and 7 missed it in comfort 2 (and in comfort 1 and 3 in pass 6), so an eighth pass was run. Pass 8 meets the bar in every group. Ariadne found no decisive finding and no contrast fault in any of the four, and the page stayed under 1,500 words.

## Method

- **Page.** `scripts/site-build` output served under `/cardea/`, the same subpath as `https://mdostal.github.io/cardea/`, with the demo under `/cardea/demo/`.
- **Ariadne.** Crawl at desktop (1440) and phone (390) sizes, then measure, contrast in light and dark, and the check rules (dead ends, chrome share, target size, heavy screen at 1,500 words or more).
- **Personas.** `../cardea-ops/scripts/research/site-personas.mjs` reuses the thirty invented operators from `scripts/research/persona-sim/personas.json`. Each persona reads what a visitor sees on the page: those with an even index read at phone size, those with an odd index at desktop size. Each returns a score from 1 to 10, how clear the first screen, install, trial and trust were, what it would do next, and where it got stuck. The model is `sonnet`, run through `with-claude-credential`. The summary groups the scores by comfort with technology (1 to 5) and by device.
- Re-run it with `node ../cardea-ops/scripts/research/site-personas.mjs --url <served page> --out <dir> --jobs 3`, after `scripts/site-build`.

## Ariadne, per pass

| Pass | Desktop findings | Phone findings | Contrast faults (light, dark) | Dead ends | Words |
|---|---|---|---|---|---|
| 1 | 1 chrome-share | 1 chrome-share, 2 target-size | 0, 0 | 0 | 1,106 |
| 2 | 0 | 0 | 0, 0 | 0 | 1,454 |
| 3 | 1 heavy-screen (info) | 1 heavy-screen (info) | 0, 0 | 0 | 1,574 |
| 4 | 0 | 0 | 0, 0 | 0 | 1,463 |
| 5 | 1 contrast-review (minor) | 1 contrast-review (minor) | 0, 0 | 0 | 1,457 |
| 6 | 1 contrast-review (minor) | 1 contrast-review (minor) | 0, 0 | 0 | 1,469 |
| 7 | 1 contrast-review (minor) | 1 contrast-review (minor) | 0, 0 | 0 | 1,459 |
| 8 | 1 contrast-review (minor) | 1 contrast-review (minor) | 0, 0 | 0 | 1,465 |

Words are the desktop count. The phone count is 7 lower. The pass-5 build first had decisive target-size findings: the proof links, the maker links and the ◇ marks were too small to tap, and the page had 1,511 words. These were fixed before the pass was recorded. The contrast-review finding in passes 5 to 8 is axe saying it could not settle the contrast of the ◇ marks (9 of them, 10 in pass 8). One glyph is too short for axe to judge. The marks use the link colour, which passes everywhere else, and no element failed contrast in light or dark.

## Personas: mean score per group

| Pass | Comfort 1 (n=1) | 2 (n=10) | 3 (n=8) | 4 (n=5) | 5 (n=6) | Phone | Desktop | All |
|---|---|---|---|---|---|---|---|---|
| 1 | 6 | 5.4 | 6.4 | 6 | 5.3 | 5.5 | 6 | 5.8 |
| 2 | 6 | 5.5 | 6.5 | 6.2 | 6.3 | 5.9 | 6.3 | 6.1 |
| 3 | **5** | 5.4 | 6.5 | 6.4 | 6.2 | 5.6 | 6.4 | 6.0 |
| 4 | 6 | 5.4 | 6.5 | 6.4 | 6.0 | 5.7 | 6.3 | 6.0 |
| 5 | 6 | 5.4 | 6.5 | 6.4 | 6.0 | 5.7 | 6.3 | 6.0 |
| 6 | **5** | **5.1** | **6.3** | 6.6 | 6.0 | **5.5** | **6.2** | 5.8 |
| 7 | 6 | **5.1** | 6.5 | 6.4 | 6.0 | 5.7 | **6.1** | 5.9 |
| 8 | 6 | 5.5 | 6.6 | 6.6 | 6.2 | 5.9 | 6.4 | 6.1 |

Clarity per pass (mean of 10), first screen / install / trial / trust: pass 1 7.0 / 5.9 / 7.9 / 7.4, pass 2 6.9 / 6.0 / 7.9 / 7.6, pass 3 6.9 / 5.7 / 7.9 / 7.6, pass 4 6.8 / 5.8 / 7.9 / 7.6, pass 5 6.4 / 5.9 / 7.5 / 7.3, pass 6 6.4 / 5.7 / 7.6 / 7.3, pass 7 6.4 / 6.0 / 7.6 / 7.1, pass 8 6.7 / 6.0 / 7.5 / 7.2. In every pass, 20 to 24 of the 30 said their next step would be to try the demo.

## What changed between passes

- **After pass 1.** The first screen now sits inside `main`, so the header holds only the navigation (the chrome-share finding). The answers are always shown instead of folded away. Links in the text have larger targets (the target-size finding). New answers explain that the computer must stay on, what leaves the computer, recording, languages, and setting it up from a file.
- **After pass 2.** The stay-on note is in bold. The server guide is linked and marked as not proven live. New answers cover urgent calls and calendars, and there is a card for running several assistants on one install.
- **After pass 3.** The answers are shorter, bringing the page back under 1,500 words. The install section says that the steps for the visitor's own computer are shown first.
- **Before pass 5 (second step).** Added the face with its four state buttons and the 3D view loaded on request, the five cards of what sets Cardea apart, each linked to the documentation that shows it, the maker's other tools, and the ◇ mark. To fix Ariadne's first findings, the proof links and maker links became full 44-pixel targets and the marks became inline links with padding. Answers were trimmed to bring the page back under 1,500 words.
- **After pass 5.** Nearly every persona asked what the ◇ meant. The first screen now says so.
- **After pass 6.** The explanation added to the opening paragraph made it denser, and comfort 1 to 3 scored lower. The face caption now says plainly what the face is for, and the opening sentence is shorter.
- **After pass 7.** Comfort 2 still found the warning in the middle of the opening paragraph worrying. It now has its own short line under the buttons ("Still being tested: …"). The opening paragraph only says what Cardea does, and "keeps a note" became "takes a message".

## What remains

- Personas with low comfort find the terminal line for Windows and Linux too technical. It stays, per D150. The Mac download is the easy path.
- Personas asked what has been proven to work with a real phone line, server or calendar. The page answers honestly ("not proven live"), and the answer gets better only as the checks in `docs/live-checks.yaml` pass.
- Comfort 2 and 3 asked for a rough monthly cost rather than per-minute prices, and for a reservation book (party size and time) as well as calendars. The page shows prices per minute because a monthly figure depends on the visitor's calls.
- Technical personas asked for an example answers file, a server or headless install, and a list of the adapters on the page itself. These live in the linked documentation.
- A few personas found the face a distraction from the phone use. It stays, because the ticket asks for it, and the first screen reads the same without it.
- Routing calls to a team or department, and installing on a tablet, are not covered on the page. The personas reported these unmet needs as "dead ends". They are not navigation dead ends: Ariadne found none.
