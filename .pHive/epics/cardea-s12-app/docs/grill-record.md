# Grill Record — cardea-s12-app

**Source draft:** `.pHive/epics/cardea-s12-app/epic.yaml` and `stories/*.yaml`, read against `dev` at `658cd354` and open PR #253 (PANT-2705, `pant-2705-s12-pwa-shell`, head `a9e4998b`)
**CONTEXT.md substrate:** present (`.pHive/CONTEXT.md`)
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 10
**Generated:** 2026-12-16T18:46:58Z

Question asked of every story and of PR #253: is there a scripted, automated test that proves the behaviour end to end, from the operator's point of view, with no hand steps? The path is: install the app from the install's own operator listener on a phone, pair it with a terminal approval, then receive a push for an approval, a handover and a booking. Where proof is missing, the finding stays open.

## Summary

- Vocabulary mismatches: 3 findings
- Hidden assumptions: 3 findings
- Unresolved tensions: 2 findings
- Convention violations: 1 finding
- Posture mismatches: 1 finding

## Vocabulary mismatches

- **V1** — The epic uses "devices" and "pairing" for what the code already calls browser sessions, and it reverses the direction of the flow. s12-phone-pairing plans `devices.list`, `devices.approve` and `devices.revoke`, with the phone showing a code and `cardea devices approve <code>` run at the terminal. Shipped today: `cardea ui pair` prints a code at the terminal and the browser types it in (terminal only, listed in `operations/exclusions.ts:35`). The operations are `ui.sessions.list` and `ui.sessions.revoke`, and a Devices screen exists at `/devices`.
  - Draft location: `stories/s12-phone-pairing.yaml:13,17,26-27`.
  - Reference: `apps/receptionist/src/operations/ops/ui.ts:1-4,27,61`; `apps/operator-ui/src/screens/Devices.tsx:13`; `docs/operator-ui.md:170-180`.
  - Question for planner: does s12 rename and extend the existing browser sessions, or add a second pairing model? If it adds one, which wins in the CLI, the API, MCP and the parity test?

- **V2** — "Install Cardea" now means two things. In PR #253 the install card's button reads "Install Cardea" and installs the PWA onto a device. In the README and the s11 epic, installing Cardea means building the install itself. The persona summary already confuses the two (`docs/research/persona-sim.md:117`: "An installer or the PWA path (D77) is the fix").
  - Draft location: PR #253 `apps/operator-ui/src/app/InstallCard.tsx` (heading "Install Cardea on this computer", button "Install Cardea"). `docs/operator-ui.md` ("Install it").
  - Reference: `.pHive/CONTEXT.md` (no entry for "app" or "PWA"). D77 ("The Cardea app is a PWA from the operator's own install").
  - Question for planner: should the app be called something distinct in copy and in CONTEXT.md (for example "the Cardea app", added to the home screen) so a newcomer never thinks the button installs Cardea?

- **V3** — Most of s12-pwa-shell's scope had already shipped with PANT-2310 (PR #39): the manifest, the icons, the shell-only service worker and the `/install` page. Yet the story is still `status: pending` with all of it in scope, and the epic is still `status: planned` while PR #253 is open.
  - Draft location: `stories/s12-pwa-shell.yaml:4,12-19`; `epic.yaml:3`. PR #253 body ("The manifest, icons, shell-only service worker and `/install` page came with PANT-2310").
  - Reference: ways of working §1.3.
  - Question for planner: should the story be rescoped to what is actually new (the offline screen, the install card, cache headers) so its done state matches the code?

## Hidden assumptions

- **H1** — The draft assumes a phone can get a secure context, which installing the app and receiving push both need. s12-phone-pairing assumes "a certificate the install manages". The docs say "Cardea has no certificate helper", and that a phone needs "an https address of the operator's own (a reverse proxy with a certificate, or a private tunnel)". A certificate the install makes for itself is not trusted by a phone browser unless its CA is installed on the phone. Web push on iPhone also needs the app added to the home screen over a trusted https origin.
  - Draft location: `stories/s12-phone-pairing.yaml:18,36`; `stories/s12-pwa-shell.yaml:37`. PR #253 copy: `InstallCard.tsx` ("Installing on a phone needs an https address of your own in front of the operator listener") and `Offline.tsx` ("use the https address you set up for it").
  - Why this matters: without a trusted secure origin on the phone, the epic's `done_when` (install on a phone, push) cannot be reached at all.
  - Question for planner: which origin does the phone use, and how is it trusted, with no Cardea-run service (D77) and no public operator listener (D27)?

- **H2** — PR #253's tests take a stand-in for a real browser. The service worker runs in a stand-in worker scope (`apps/operator-ui/test/support/service-worker.ts`). "Installable" is checked by reading the HTML, manifest and headers through `inject`, not by asking a browser whether the app can be installed. The only real-browser suites (`ui:e2e`, `ui:e2e:service`) are run by hand.
  - Draft location: PR #253 `apps/operator-ui/test/app/service-worker.test.ts` header, and `test/app/pwa-manifest.test.ts:1-5`. `docs/operator-ui.md:454`.
  - Why this matters: a browser refuses to install for reasons a stand-in cannot see. Examples: a CSP blocking the worker, a missing fetch handler at runtime, a scope mismatch behind a proxy, or icon decoding.
  - Question for planner: should S12.01 and S12.02 also be proved in headless Chromium against `cardea start`, using the browser's own installability report and its cache storage, as part of the gate?

- **H3** — The draft assumes push is good enough for handovers. s12-push says delivery is "best effort", yet it lists handover, which is time-critical during a live call, beside approvals and bookings. No latency budget is stated, and nothing says what the caller hears while a push is in flight or lost.
  - Draft location: `stories/s12-push.yaml:13,18,37`; `epic.yaml:14`.
  - Why this matters: a lost handover push leaves a caller waiting on a live line.
  - Question for planner: what is the handover fallback when no device opens the push within N seconds (the existing take-a-message path), and which test proves it?

## Unresolved tensions

- **U1** — Three decisions meet on the phone's address and do not agree. D27 and D77 say the operator listener stays on the operator's own network and is never public. D45 says the wizard sets up providers and any public address, and that no plan lists them as an operator to-do. The phone path today is a hand step: the operator arranges an https address in front of the operator listener and sets `CARDEA_UI_HOSTS`. No wizard step does this.
  - Draft location: `docs/operator-ui.md:75-76,176-180`; `stories/s12-phone-pairing.yaml:18` ("remote access through a private network the operator already runs, documented, not built"); PR #253 copy (H1).
  - Tension: the epic's `done_when` depends on a step that D45 forbids listing as an operator to-do and that nothing in the wizard performs.
  - Question for planner: is the operator-listener address a wizard step (D45), separate from the public address, and how does it stay off the internet (D27)?

- **U2** — The roadmap says the PWA comes after the first release: D77, and memory "Roadmap 15 Dec late" (install test, wizard, personas, Ariadne, release, PWA). s12 `depends_on_epic: cardea-s11-install-and-launch`, and PANT-2704 is not done. Yet PR #253 targets `dev` now, so it would ship inside the first release, unannounced and unproven on a phone.
  - Draft location: `epic.yaml:6`; PR #253 base `dev`.
  - Tension: the release notes for PANT-2704 must either list the app as included-but-unproven or leave out code that is in the release.
  - Question for planner: does PR #253 wait for PANT-2704, or does the s11 release notes story list the app with "not proven on a phone"?

## Convention violations

- **C1** — Every acceptance criterion in s12 is a unit test against fakes ("fake push service"). None proves the epic's `done_when` (install on a phone, pair with a terminal approval, receive a push, tap it to open the right screen) with a script. The real-browser suites that could carry the browser part are run by hand and are not in `scripts/verify`.
  - Draft location: `stories/s12-pwa-shell.yaml:27-28`, `stories/s12-phone-pairing.yaml:26-27`, `stories/s12-push.yaml:27-28`; `docs/operator-ui.md:454`.
  - Convention: ways of working §1.5 ("Absent evidence never counts as a pass"). The operator's 16 Dec verdict ("all of this can be scripted and tested").
  - Question for planner: which story owns a scripted run where headless Chromium pairs, subscribes, gets a push delivered through the browser's test hooks and opens the right screen? Is an Android device over adb an acceptable scripted live check?

## Posture mismatches

- **P1** — s12-phone-pairing adds an approval-required `devices.approve` reachable over the API and MCP (S12.03: "only a pending approval is created"). This sits beside an existing pairing that is not an operation at all and is terminal only by exclusion. The result is two operations for one action, against D27's single operations layer, and it widens a surface that is narrow today.
  - Draft location: `stories/s12-phone-pairing.yaml:17,26,34`.
  - Posture reference: D27 (one operation per action, written exclusions); D41; `apps/receptionist/src/operations/exclusions.ts:35`.
  - Question for planner: keep pairing terminal only, extending `cardea ui pair` and `ui.sessions.*` to phones? Or justify the new approval path in a decision entry?

## Notes

- Kept from PR #253 and correct as far as can be read: the public listener serves no part of the app (`pwa-listener.test.ts`, 15 addresses); no `/api/` answer is cached; the offline screen holds no install data; the "Not now" flag holds nothing about calls. Gate summary `GATE-PASS base=658cd354 head=a9e4998b`.
- Push bodies carrying only a kind and an id (epic grill answer) is consistent with D38 and D47. No finding.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
