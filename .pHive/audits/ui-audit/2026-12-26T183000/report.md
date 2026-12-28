## Work Report: Design Review — 2026-12-26T1830

Artifact: the running operator app (`apps/operator-ui/src`). Artifact target: implementation. Combines the accessibility (A), motion (M) and design (D) critiques. 46 findings became 44: A1 with M3, and M12 with D15, are the same place and the same fix.

Counts: 4 blocking, 27 significant, 13 cosmetic. 39 are code fixes and 5 need a design decision.

How severity was set: the accessibility step rated nothing blocking. Three of its findings are raised here, because a named WCAG criterion fails on a path everybody uses (every page change, every "Are you sure?", every form error). The other criterion failures stay significant; they still have to be fixed to claim WCAG 2.1 AA. Focus and announcement behaviour was read from the code, not tried with a screen reader.

## Findings

### Blocking

1. `apps/operator-ui/src/screens/PhoneNumbers.tsx:228` — A number says "Live. Calls arrive." in green while the receptionist is switched off, so an owner believes calls are answered. Show "Connected, but not answering yet" with "Switch answering on" unless both are true. [severity: blocking] [domain: design] [code fix] (D1)
2. `apps/operator-ui/src/app/Shell.tsx:176` with `apps/operator-ui/src/app/around-nav.ts:15` — Changing page moves no focus, announces nothing and does not go to the top; a phone lands part of the way down the next screen. Scroll to the top and focus the new `h1` in one place, with `preventScroll`. [severity: blocking] [domain: accessibility, motion] [code fix] (A1, M3)
3. `apps/operator-ui/src/components/ConfirmButton.tsx:45` — "Are you sure?" drops the focus, does not take it, ignores Escape and is named only "Confirm"; used in 18 places, and cancelling a meeting has the same fault. Use the existing `live/ConfirmSheet.tsx`. [severity: blocking] [domain: accessibility] [code fix] (A3)
4. `apps/operator-ui/src/components/StatusLine.tsx:20` — Form errors are often not read out and are not tied to their box, so a wrong sign-in code can seem to do nothing. Use `role="alert"` for errors, `aria-invalid`, `aria-describedby`, and focus the box. [severity: blocking] [domain: accessibility] [code fix] (A7)

### Significant: what the app says is not true, or gets lost

5. `apps/operator-ui/src/screens/Customize.tsx:405` — "Everything is saved." stands beside first words, model and who-answers changes that are not. Let each part report what is open. [severity: significant] [domain: design] [code fix] (D8)
6. `apps/operator-ui/src/app/ApproveHere.tsx:117` — "Approved. It is in place now." is removed before it can be read. Keep a decided row for 4 s. [severity: significant] [domain: motion] [code fix] (M4)
7. `apps/operator-ui/src/app/approvals.tsx:161` with `apps/operator-ui/src/app/ApproveHere.tsx:217` — Approvals move under the finger, so a press can land on another Approve. Hold changes while the pointer is on the list and reserve the height of the buttons. [severity: significant] [domain: motion] [code fix] (M5)
8. `apps/operator-ui/src/inbox/HeldBookings.tsx:84` — A booking request leaves out the subject and says the assistant offered it even when the owner made it. Show the title and use the origin. [severity: significant] [domain: design] [code fix] (D11)
9. `apps/operator-ui/src/inbox/HeldBookings.tsx:152` — With several requests, every button is just "Approve"; the j/k shortcut lands on one with no person or time. Tie time and name to the buttons. [severity: significant] [domain: accessibility] [code fix] (A8)
10. `apps/operator-ui/src/app/ApproveHere.tsx:122` with `apps/operator-ui/src/setup/InterviewReview.tsx:409` — Approval texts are machine words ("setup-1 of setup-helper", "tts.openai", "Created front-desk"). Write names and plain words in the server's descriptions. [severity: significant] [domain: design] [code fix] (D7)
11. `apps/operator-ui/src/screens/PhoneNumbers.tsx:428` — "Receptionist" shows the company, so two receptionists of one company are identical choices. Use `useNameOf()`. [severity: significant] [domain: design] [code fix] (D2)
12. `apps/operator-ui/src/screens/YourRules.tsx:755` — The chosen way things reach you is a disabled button and looks unavailable. Use radio options. [severity: significant] [domain: design] [code fix] (D12)

### Significant: setup and talking

13. `apps/operator-ui/src/setup/first/ConnectPlace.tsx:103` — Setup goes round for ever, never offers switching on, and its phone page leads back to Settings. Add a last card and a way back to setup. [severity: significant] [domain: design] [code fix] (D5)
14. `apps/operator-ui/src/setup/first/CompanyPlace.tsx:245` — Six ways to begin on the first screen, and "Talk to Cardea" does not start a talk. One main button; the rest under "Other ways". [severity: significant] [domain: design] [design decision] (D6)
15. `apps/operator-ui/src/screens/Talk.tsx:505` — Starting and ending a talk loses the focus while the microphone is open. Focus "End", the text box or the start button. [severity: significant] [domain: accessibility] [code fix] (A4)
16. `apps/operator-ui/src/live/LiveTranscript.tsx:174` — In a spoken talk a screen reader reads every line and state over the receptionist. Announce only connected and ended. [severity: significant] [domain: accessibility] [code fix] (A5)
17. `apps/operator-ui/src/screens/Talk.tsx:470` — The character disappears at the moment it should pick up. Draw one panel with `key={slug}`. [severity: significant] [domain: motion] [code fix] (M7)
18. `apps/operator-ui/src/screens/Talk.tsx:487` — Faces move without end at rest and cannot be stopped (WCAG 2.2.2). Still at rest; a small stop button during a talk. [severity: significant] [domain: motion, accessibility] [design decision] (M8)
19. `apps/operator-ui/src/screens/Talk.tsx:545` — In a typed talk nothing says the receptionist is thinking. Add one line under the log. [severity: significant] [domain: motion] [code fix] (M9)
20. `apps/operator-ui/src/setup/TalkSetup.tsx:113` — The label on a note hides what Cardea wrote down. Remove the `aria-label`. [severity: significant] [domain: accessibility] [code fix] (A9)
21. `apps/operator-ui/src/wizard/Wizard.tsx:489` — "Next" drops the focus, and a new step or a refused answer is not shown to a keyboard user. Focus the step title or the first wrong field. [severity: significant] [domain: accessibility] [code fix] (A6)

### Significant: structure and finding things

22. `apps/operator-ui/src/app/routes.tsx:140` — Receptionist, assistant, role, character and persona overlap. One name for the thing, plain names for its parts. [severity: significant] [domain: design] [design decision] (D3)
23. `apps/operator-ui/src/screens/Roles.tsx:290` — "Who answers" is set in three places with three controls. Keep one; lead there from the others. [severity: significant] [domain: design] [design decision] (D4)
24. `apps/operator-ui/src/app/routes.tsx:102` — Conversations has seven tabs, three out of sight on a phone. Three tabs and a filter. [severity: significant] [domain: design] [design decision] (D10)
25. `apps/operator-ui/src/screens/Customize.tsx:283` — Customize is 8463 px high on a phone with "Talk to it" and Save last. Close the parts and show each choice in its summary. [severity: significant] [domain: design] [code fix] (D9)
26. `apps/operator-ui/src/app/Shell.tsx:222` — No skip link for a sighted keyboard user. Add one to `main`. [severity: significant] [domain: accessibility] [code fix] (A2)
27. `apps/operator-ui/src/screens/Levels.tsx:74` with `apps/operator-ui/src/screen/CallScreen.tsx:621` — Announced as tabs, but the arrow keys do nothing. Group with `aria-pressed` on Levels; complete the tabs on the call screen. [severity: significant] [domain: accessibility] [code fix] (A10)

### Significant: what moves or cannot be read

28. `apps/operator-ui/src/styles/base.css:324` — Placeholder text measures 3.96:1 on dark and 4.34:1 on light, below 4.5:1. Use `--color-muted`. [severity: significant] [domain: accessibility] [code fix] (A11)
29. `apps/operator-ui/src/styles/motion.css:98` — An opening section is drawn over the text below it for about 0.2 s. Delay `overflow`. [severity: significant] [domain: motion] [code fix] (M1)
30. `apps/operator-ui/src/styles/motion.css:75` — "New lines" slides away under the finger, and a press can miss. Use the separate `translate` and `scale` properties. [severity: significant] [domain: motion] [code fix] (M2)
31. `apps/operator-ui/src/app/Shell.tsx:180` — The page jumps down when a call banner or notice comes in. One sticky wrapper. [severity: significant] [domain: motion] [code fix] (M6)

### Cosmetic (all code fixes)

32. `apps/operator-ui/src/styles/base.css:27` — `h3` is larger and louder than `h2`. Swap the two styles. [severity: cosmetic] [domain: design] (D13)
33. `apps/operator-ui/src/styles/base.css:1286` with `apps/operator-ui/src/styles/motion.css:73` — Buttons that wait have a second look and still shrink when pressed; six font sizes are typed by hand. One disabled rule for both kinds; tokens for the sizes. [severity: cosmetic] [domain: design, motion] (D15, M12)
34. `apps/operator-ui/src/meetings/TodayMeetings.tsx:23` — "Open the calendar" on Calendar leads to itself. Show it on Home only. [severity: cosmetic] [domain: design] (D14)
35. `apps/operator-ui/src/components/EmptyState.tsx:10` — Always an `h3`, so the outline skips a level. Add a `level` prop. [severity: cosmetic] [domain: accessibility] (A12)
36. `apps/operator-ui/src/customize/VoicePart.tsx:187` — The voice search has no visible label. Show "Find a voice". [severity: cosmetic] [domain: accessibility] (A13)
37. `apps/operator-ui/src/screen/CallScreen.tsx:579` — The owner's own notes are read back. Limit `aria-live` to the lists Cardea fills. [severity: cosmetic] [domain: accessibility] (A14)
38. `apps/operator-ui/src/wizard/Wizard.tsx:473` — Progress is given three ways; the dots' names show only on hover. Hide the dots from screen readers and drop `title`. [severity: cosmetic] [domain: accessibility] (A15)
39. `apps/operator-ui/src/components/Loading.tsx:9` — With reduced motion nothing says the page is loading. Show the words. [severity: cosmetic] [domain: motion] (M10)
40. `apps/operator-ui/src/screens/Customize.tsx:78` — About ten pages wait with one bare line of text. Use `Loading`. [severity: cosmetic] [domain: motion] (M11)
41. `apps/operator-ui/src/styles/motion.css:119` — Old lines and old checks play "just arrived" on every visit. Only what is new. [severity: cosmetic] [domain: motion] (M13)
42. `apps/operator-ui/src/styles/motion.css:193` — Only the last fact found fades in. Use `.first-facts li`. [severity: cosmetic] [domain: motion] (M14)
43. `apps/operator-ui/src/styles/motion.css:79` — Sheets and menus arrive but vanish at once. Fade the background; include the shortcuts list. [severity: cosmetic] [domain: motion] (M15)
44. `apps/operator-ui/src/styles/motion.css:123` — Dead rules and hand-typed durations. Delete them; move the durations to the brand tokens. [severity: cosmetic] [domain: motion] (M16)

## Changes Made

## Remaining Issues

Design decisions, each with a recommended default:

- **Names (22).** Default: "Receptionist" for the one you set up, "job" for role, and voice, manner and face as its parts. The menu entry becomes "Receptionists".
- **Who answers (23).** Default: set on the Assistants page only; other pages show one line that leads there.
- **First screen of setup (14).** Default: one main button, "Read my website"; the 15-minute talk and the demo go under "Other ways".
- **Conversations (24).** Default: All, Waiting for you, Live; the kind becomes a filter.
- **Faces at rest (18).** Default: still at rest, moving only during a talk, with a stop button there.
- **Setup talk.** The owner's own words are drawn in the style for outside callers. Default: leave it until the names are settled.

Still to check: one keyboard-only pass and one NVDA or VoiceOver pass after items 2 to 4, 9, 15, 16, 20, 21 and 27; and the phone behaviour of items 7 and 31.

## Summary

The app has a settled, calm look that follows the brand in light and dark, passes the measured contrast and width checks, and mostly speaks in plain sentences. It is not ready to be called finished, for one reason in two forms: it does not always tell the truth about what just happened. A phone line looks live when nobody answers, saved is shown beside unsaved, the approval message disappears, and for keyboard and screen-reader users a page change, a question or an error can pass unnoticed. The four blocking items are contained code fixes. After them, ending setup properly and settling the names would help a first-time owner most.

## Verdict

needs_revision
