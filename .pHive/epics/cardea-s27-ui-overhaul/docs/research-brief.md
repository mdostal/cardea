# Research brief: what is left after the UI overhaul of 26 December

Sources, all in the repository: `.pHive/audits/ui-audit/2026-12-26T183000/report.md` (44 findings),
`.pHive/audits/polish-audit/2026-12-26T1845/report.md` (26 opportunities), `docs/research/ariadne-judge.md` (the three
passes and the scores of 30 judges).

## What is already built (PANT-3612)

Every blocking finding, every code fix of the audit, and polish P1 to P9, P13, P16, P20, P22, P23, P24.

## What is not

| Area | Finding | Where it lives |
|---|---|---|
| Names | 22: receptionist, assistant, role, character, persona overlap | `apps/operator-ui/src/app/routes.tsx`, every screen title, `docs/` |
| Who answers | 23: set in three places with three controls | `screens/Roles.tsx`, `customize/`, `screens/PhoneNumbers.tsx` |
| Conversations | 24: seven tabs, three out of sight on a phone | `app/routes.tsx`, `screens/Calls.tsx`, `live/`, `inbox/` |
| Setup | the phone and calendar pages lead back to Settings; the owner's own words wear the outside-caller style | `setup/first/ConnectPlace.tsx`, `setup/SetupChat.tsx` |
| Polish | P10, P11, P12, P14 (slide), P15, P17, P18, P19, P21, P25, P26 | see the polish report |
| Proof | no keyboard-only pass, no screen reader pass | all |

## What constrains the work

- Tokens only: `src/styles/base.css` allows no literal colour, size or font; `tokens.css` is generated from the brand file.
- Every setting is one operation (D27); moving a control never adds a second way to set it.
- Two presses, Create then Approve, stay (D41, D110).
- Caller text is drawn as text and marked as outside text (D46).
- Old addresses keep working: a saved link or a phone's home screen icon must not break.

## Risk signals for the grill (`inconsistency_risk_signals`)

- `role` is a word in operations, policy and docs, not only on screen.
- `assistant` also means the AI on a call ("AI, listening") and the assistants that run setup.
- Tabs are addresses today; a filter is not.
