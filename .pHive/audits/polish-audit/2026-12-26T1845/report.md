## Work Report: Polish Audit — 2026-12-26T1830

Prior verdict: needs_revision (4 blocking). "Do immediately" below means first among the polish work: the four blocking items and the fixes named as conditions come before it.

18 opportunities come from the motion list (P1 to P18, same numbers as in `4-opportunities.md`, where timings and reduced-motion behaviour are given). 8 are added here for words, faces and small craft (P19 to P26). Nothing needs a new dependency.

## Findings

### From the motion list

- P1 `apps/operator-ui/src/screens/Talk.tsx:521` — The receptionist picks up: the bars of the mark light up while connecting, then "Emily is listening" arrives [effort: low] [impact: high]
- P2 `apps/operator-ui/src/live/OutcomeCard.tsx:14` — A call ends quietly: the dot fades to grey and the outcome arrives [effort: low] [impact: high]
- P3 `apps/operator-ui/src/app/ApproveHere.tsx:117` — Approved: the check draws itself [effort: low] [impact: high]
- P4 `apps/operator-ui/src/setup/TalkSetup.tsx:257` and `apps/operator-ui/src/setup/Created.tsx:51` — Setup finishes: the door draws itself once, under a second [effort: medium] [impact: high]
- P5 `apps/operator-ui/src/screens/Answering.tsx:39` — Answering switched on: the check plays and amber turns green [effort: low] [impact: high]
- P6 `apps/operator-ui/src/live/TakeoverBar.tsx:223` — You have the conversation: the bar fades to amber and back [effort: low] [impact: medium]
- P7 `apps/operator-ui/src/screens/Talk.tsx:509` — It hears you: the bars follow your microphone on your turn [effort: medium] [impact: high]
- P8 `apps/operator-ui/src/setup/SetupChat.tsx:259` — One sign for "Cardea is working", used everywhere [effort: medium] [impact: high]
- P9 `apps/operator-ui/src/setup/first/CompanyPlace.tsx:294` — A line fills as pages of the website are read [effort: medium] [impact: medium]
- P10 `apps/operator-ui/src/screens/Calls.tsx:260` — Loading lines in the shape of real rows, held back for 150 ms [effort: medium] [impact: medium]
- P11 `apps/operator-ui/src/screens/Approvals.tsx:319` — The list closes up after a decision [effort: medium] [impact: medium]
- P12 `apps/operator-ui/src/screens/Home.tsx:82` — "Nothing waits for you" arrives after the last decision [effort: medium] [impact: low]
- P13 `apps/operator-ui/src/screens/Calls.tsx:66` — A live call breathes in the list [effort: low] [impact: medium]
- P14 `apps/operator-ui/src/setup/first/FirstFive.tsx:43` — Setup slides forward and a finished step gets its check [effort: medium] [impact: medium]
- P15 `apps/operator-ui/src/live/ConfirmSheet.tsx:35` — Sheets go back where they came from [effort: medium] [impact: medium]
- P16 `apps/operator-ui/src/screens/Customize.tsx:394` — The save bar comes up on the first change [effort: low] [impact: medium]
- P17 `apps/operator-ui/src/live/LiveTranscript.tsx:165` — "New lines" and part links glide [effort: medium] [impact: low]
- P18 `apps/operator-ui/src/app/Shell.tsx:61` — A count in the menu pops when it goes up [effort: low] [impact: low]

### Added: words, faces and craft

- P19 `apps/operator-ui/src/talk/CallCard.tsx:29` — **Meet it, not a form.** On "Your receptionist is ready" the card is a name in small bold and a button. Put its face beside the name (the round `.custom-face` from Customize, or its initial), set the name in the serif, and show its own first line as a quote: "Hello, this is Robin." Same style as the persona quotes [effort: low] [impact: high]
- P20 `apps/operator-ui/src/screens/Home.tsx:252` — **Home speaks for the receptionist.** The heading "Home" repeats the menu and the tab. Say how things stand: "Robin took 4 calls today. One thing waits for you." or "Robin is not answering yet." The tab title stays "Home" [effort: medium] [impact: high]
- P21 `apps/operator-ui/src/screens/Home.tsx:240` — **The first real call.** Once per receptionist, after the first outside call: "Robin took its first call." with a link to read or hear it. It is the moment the product proves itself, and today it is one more row [effort: medium] [impact: high]
- P22 `apps/operator-ui/src/setup/first/ReceptionistPlace.tsx:93` — **How it would answer, as a small conversation.** Use two speech bubbles from the transcript in place of labels and loose lines, with the round play button on the receptionist's bubble. Today the closing line has no speaker [effort: low] [impact: medium]
- P23 `apps/operator-ui/src/customize/PersonaPart.tsx:105` — **You see who is speaking.** While a persona plays, its card gets the primary border and its quote the raised background (`transition: border-color, background-color`, calm). The button already changes; the card does not [effort: low] [impact: medium]
- P24 `apps/operator-ui/src/screens/PhoneNumbers.tsx:202` — **A number to be proud of.** "+14155550100" becomes "(415) 555-0100" for the owner's own country and spaced groups elsewhere, in larger figures with `tabular-nums` and a Copy button. The link keeps the full form [effort: low] [impact: medium]
- P25 `apps/operator-ui/src/components/EmptyState.tsx:4` — **Empty places that help.** Every empty place shows the same faded mark. Keep it for "all done"; elsewhere use the menu's own icon for that page and one next step [effort: medium] [impact: low]
- P26 `apps/operator-ui/src/screens/Talk.tsx:584` — **Things to try, one press away.** The three lines are plain text. Make each a chip that starts a typed talk with that sentence, so the first test needs no idea of one's own [effort: medium] [impact: medium]

## Changes Made

## Remaining Issues

Conditions before polish:

- P1 and P4 need audit item 17 (one character panel). P3, P11 and P12 need audit item 6 (the approved row stays). P5 needs audit item 1, so that green is only shown when it is true.
- P1, P7 and P8 are one component (the mark with moving bars). Build it once.
- P9 on Knowledge needs the page limit from the service.

Needs your choice, with a default:

- P20: a sentence in place of "Home". Default: yes, with the real name.
- P21: one line, once, no confetti. Default: yes.
- P19 and P20 use the word "receptionist" or the name; settle the names (audit item 22) first if the menu entry changes too.

Left out on purpose: sounds, confetti, numbers counting up, movement on Approve itself. They get in the way of somebody who opens Home many times a day.

## Summary

The app is tidy and quiet; what it lacks is presence. The product is somebody who answers for you, and that somebody appears as a name in small bold type. The best return is in five moments: it picks up, a call ends, something is approved, answering goes on, and you meet it for the first time. P1, P2, P3, P5 and P19 are all low effort on tokens and parts that exist. Next come the shared working sign (P8), the microphone bars (P7) and a Home that speaks (P20), which take more work and change the daily feel most.

## Priority Matrix

| Opportunity | File | Effort | Impact | Recommendation |
|-------------|------|--------|--------|----------------|
| P19 Meet it: face, name and first line on the ready card | `apps/operator-ui/src/talk/CallCard.tsx` | low | high | Do immediately |
| P5 Answering switched on | `apps/operator-ui/src/screens/Answering.tsx` | low | high | Do immediately (after audit item 1) |
| P3 Approved check draws itself | `apps/operator-ui/src/app/ApproveHere.tsx` | low | high | Do immediately (after audit item 6) |
| P1 The receptionist picks up | `apps/operator-ui/src/screens/Talk.tsx` | low | high | Do immediately (after audit item 17) |
| P2 A call ends quietly | `apps/operator-ui/src/live/OutcomeCard.tsx` | low | high | Do immediately |
| P8 One sign for "Cardea is working" | `apps/operator-ui/src/setup/SetupChat.tsx` | medium | high | Do next, with P1 |
| P7 It hears you | `apps/operator-ui/src/screens/Talk.tsx` | medium | high | Do next |
| P20 Home speaks for the receptionist | `apps/operator-ui/src/screens/Home.tsx` | medium | high | Do next (needs a yes) |
| P21 The first real call | `apps/operator-ui/src/screens/Home.tsx` | medium | high | Do next (needs a yes) |
| P4 Setup finishes | `apps/operator-ui/src/setup/TalkSetup.tsx` | medium | high | Do next, with audit item 13 |
| P22 How it would answer, as bubbles | `apps/operator-ui/src/setup/first/ReceptionistPlace.tsx` | low | medium | Do next |
| P23 The playing persona stands out | `apps/operator-ui/src/customize/PersonaPart.tsx` | low | medium | Do next |
| P24 Readable phone number and Copy | `apps/operator-ui/src/screens/PhoneNumbers.tsx` | low | medium | Do next, with audit items 1 and 11 |
| P6 You have the conversation | `apps/operator-ui/src/live/TakeoverBar.tsx` | low | medium | Do next |
| P13 A live call breathes in the list | `apps/operator-ui/src/screens/Calls.tsx` | low | medium | Do next |
| P16 Save bar comes up | `apps/operator-ui/src/screens/Customize.tsx` | low | medium | Do next, with audit item 5 |
| P26 Things to try as chips | `apps/operator-ui/src/screens/Talk.tsx` | medium | medium | Plan |
| P14 Setup goes forward | `apps/operator-ui/src/setup/first/FirstFive.tsx` | medium | medium | Plan |
| P9 Reading your website | `apps/operator-ui/src/setup/first/CompanyPlace.tsx` | medium | medium | Plan |
| P11 The list closes up | `apps/operator-ui/src/screens/Approvals.tsx` | medium | medium | Plan |
| P10 Loading lines like real rows | `apps/operator-ui/src/screens/Calls.tsx` | medium | medium | Plan |
| P15 Sheets go back | `apps/operator-ui/src/live/ConfirmSheet.tsx` | medium | medium | Plan |
| P18 A count goes up | `apps/operator-ui/src/app/Shell.tsx` | low | low | Defer |
| P12 Nothing waits for you | `apps/operator-ui/src/screens/Home.tsx` | medium | low | Defer |
| P17 Going somewhere on the page | `apps/operator-ui/src/live/LiveTranscript.tsx` | medium | low | Defer |
| P25 Empty places that help | `apps/operator-ui/src/components/EmptyState.tsx` | medium | low | Defer |
