# Ariadne judge: summary

## Where each flow starts

The first press of each flow from the live panel. On screen: the whole control is inside the window and a press at its centre lands on it.

| Flow | Size | First press | Box (x, y, width × height) | On screen | 44 px |
| --- | --- | --- | --- | --- | --- |
| finish the wizard | desktop | link "Settings" | 0, 509, 339 × 45 | yes | yes |
| finish the wizard | mobile | button "More" | 339, 800, 51 × 44 | yes | yes |
| approve a pending change | desktop | link "Approvals" | 0, 554, 339 × 45 | yes | yes |
| approve a pending change | mobile | link "Approvals" | 229, 800, 111 × 44 | yes | yes |
| take over a live call | desktop | button "Take over" | 386, 731, 339 × 44 | yes | yes |
| take over a live call | mobile | button "Take over" | 25, 651, 117 × 44 | yes | yes |
| read a message | desktop | link "Messages" | 0, 240, 339 × 45 | yes | yes |
| read a message | mobile | link "Messages" | 44, 800, 110 × 44 | yes | yes |
| book a meeting | desktop | link "Meetings" | 0, 375, 339 × 45 | yes | yes |
| book a meeting | mobile | link "Meetings" | 154, 800, 74 × 44 | yes | yes |

Flows that start off the screen: 0 of 10.

## Flows

| Flow | Size | Steps | Clicks | Typing | Screens | Branches | Dead ends | Found |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| finish the wizard | desktop | 4 | 4 | 2 | 3 | - | - | walked by script (Ariadne: final action /create the receptionist/ not found on state 9c8eda9fc263660f) |
| finish the wizard | mobile | 5 | 5 | 2 | 3 | - | - | walked by script (Ariadne: final action /create the receptionist/ not found on state 9c8eda9fc263660f) |
| approve a pending change | desktop | 2 | 2 | 0 | 2 | 25 | 0 | yes |
| approve a pending change | mobile | 2 | 2 | 0 | 2 | 12 | 0 | yes |
| take over a live call | desktop | 2 | 2 | 0 | 1 | 4 | 0 | yes |
| take over a live call | mobile | 2 | 2 | 0 | 1 | - | - | walked by script (Ariadne: goal not reachable) |
| read a message | desktop | 2 | 2 | 0 | 2 | 27 | 0 | yes |
| read a message | mobile | 2 | 2 | 0 | 2 | 14 | 0 | yes |
| book a meeting | desktop | 3 | 3 | 0 | 2 | 41 | 0 | yes |
| book a meeting | mobile | 3 | 3 | 0 | 2 | 21 | 0 | yes |

## Paths

- desktop, approve a pending change: click link "Approvals 1 waiting for approval" → click button "Copy the command" (not pressed)
- desktop, read a message: click link "Messages , 1 unread" → click button "Mark read" (not pressed)
- desktop, book a meeting: click link "Meetings" → click button "New meeting" → click button "Create meeting" (not pressed)
- mobile, approve a pending change: click link "Approvals 1 waiting for approval" → click button "Copy the command" (not pressed)
- mobile, read a message: click link "Messages , 1 unread" → click button "Mark read" (not pressed)
- mobile, book a meeting: click link "Meetings" → click button "New meeting" → click button "Create meeting" (not pressed)
- desktop, take over a live call: click button "Take over" → click button "Take over"
- desktop, finish the wizard (walked by script): click link "Settings" → click link "Set up another receptionist" → type in textbox "Name callers hear" → type in textbox "Short name for commands" → click button "Skip to review" → click button "Create the receptionist" (not pressed)
  - wizard steps passed: Your receptionist
- mobile, finish the wizard (walked by script): click button "More" → click link "Settings" → click link "Set up another receptionist" → type in textbox "Name callers hear" → type in textbox "Short name for commands" → click button "Skip to review" → click button "Create the receptionist" (not pressed)
  - wizard steps passed: Your receptionist
- desktop, take over a live call (walked by script): click button "Take over" → click button "Take over" (in the sheet)
- mobile, take over a live call (walked by script): click button "Take over" → click button "Take over" (in the sheet)

## Heaviest screens

| Size | Route | Dialog | Score | Controls | Words | Fields | Heavy |
| --- | --- | --- | --- | --- | --- | --- | --- |
| desktop | /ui/settings | - | 39.7 | 91 | 978 | 1 | no |
| desktop | /ui/settings | - | 38.6 | 92 | 985 | 1 | no |
| desktop | /ui/meetings | - | 35.5 | 30 | 189 | 8 | no |
| desktop | /ui/meetings | - | 35.3 | 28 | 151 | 8 | no |
| desktop | /ui/settings/reconfigure/calendar | - | 31.5 | 26 | 169 | 7 | no |
| desktop | /ui/settings/reconfigure/llm | - | 31.3 | 25 | 213 | 6 | no |
| mobile | /ui/settings | More | 44 | 93 | 981 | 1 | no |
| mobile | /ui/settings | More | 43.5 | 94 | 988 | 1 | no |
| mobile | /ui/settings | - | 41.8 | 84 | 970 | 1 | no |
| mobile | /ui/settings | - | 41.1 | 85 | 977 | 1 | no |
| mobile | /ui/meetings | More | 38.7 | 30 | 138 | 8 | no |
| mobile | /ui/meetings | More | 37.8 | 32 | 192 | 8 | no |

## Dead ends

- desktop: /ui/settings/reconfigure/memory (no action recorded: Ariadne did not reach it again); /ui/settings/setup (no action recorded: Ariadne did not reach it again)
- mobile: /ui/settings/reconfigure/memory (no action recorded: Ariadne did not reach it again); /ui/settings/setup (no action recorded: Ariadne did not reach it again)
- live panel, desktop: none
- live panel, mobile: /ui/live (More) (no action recorded: Ariadne did not reach it again); /ui/live (no action recorded: Ariadne did not reach it again)

## Contrast (axe color-contrast, WCAG 2 AA)

Screens checked: 152 (sizes × themes × screens). Failing or not reached: 0.

