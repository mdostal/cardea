# Ariadne judge: summary

## Flows

| Flow | Size | Steps | Clicks | Typing | Screens | Branches | Dead ends | Found |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| finish the wizard | desktop | 4 | 4 | 2 | 3 | - | - | walked by script (Ariadne: final action /create the receptionist/ not found on state 9c8eda9fc263660f) |
| finish the wizard | mobile | 4 | 4 | 2 | 3 | - | - | walked by script (Ariadne: final action /create the receptionist/ not found on state 9c8eda9fc263660f) |
| approve a pending change | desktop | 2 | 2 | 0 | 2 | 25 | 0 | yes |
| approve a pending change | mobile | 2 | 2 | 0 | 2 | 25 | 0 | yes |
| take over a live call | desktop | 2 | 2 | 0 | 1 | 4 | 0 | yes |
| take over a live call | mobile | 2 | 2 | 0 | 1 | - | - | walked by script (Ariadne: final action /"take over"/ not found on state 04147edd1b2fbb95) |
| read a message | desktop | 2 | 2 | 0 | 2 | 27 | 0 | yes |
| read a message | mobile | 2 | 2 | 0 | 2 | 27 | 0 | yes |
| book a meeting | desktop | 3 | 3 | 0 | 2 | 41 | 0 | yes |
| book a meeting | mobile | 3 | 3 | 0 | 2 | 41 | 0 | yes |

## Paths

- desktop, approve a pending change: click link "Approvals 1 waiting for approval" → click button "Copy the command" (not pressed)
- desktop, read a message: click link "Messages , 1 unread" → click button "Mark read" (not pressed)
- desktop, book a meeting: click link "Meetings" → click button "New meeting" → click button "Create meeting" (not pressed)
- mobile, approve a pending change: click link "Approvals 1 waiting for approval" → click button "Copy the command" (not pressed)
- mobile, read a message: click link "Messages , 1 unread" → click button "Mark read" (not pressed)
- mobile, book a meeting: click link "Meetings" → click button "New meeting" → click button "Create meeting" (not pressed)
- desktop, take over a live call: click button "Take over" → click button "Take over"
- desktop, finish the wizard (walked by script): click link "Settings" → click link "Set up another receptionist" → type in textbox "Slug" → type in textbox "Brand" → click button "Skip to review" → click button "Create the receptionist" (not pressed)
  - wizard steps passed: Your receptionist
- mobile, finish the wizard (walked by script): click link "Settings" → click link "Set up another receptionist" → type in textbox "Slug" → type in textbox "Brand" → click button "Skip to review" → click button "Create the receptionist" (not pressed)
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
| desktop | /ui/settings/reconfigure/calendar | - | 31.1 | 26 | 150 | 7 | no |
| desktop | /ui/settings/reconfigure/llm | - | 30.6 | 25 | 169 | 6 | no |
| mobile | /ui/settings | - | 39.9 | 91 | 978 | 1 | no |
| mobile | /ui/settings | - | 38.8 | 92 | 985 | 1 | no |
| mobile | /ui/meetings | - | 35.6 | 30 | 189 | 8 | no |
| mobile | /ui/meetings | - | 35.4 | 28 | 151 | 8 | no |
| mobile | /ui/calls/cmxq9aq631fqj2 | - | 30.2 | 27 | 184 | 6 | no |
| mobile | /ui/settings/reconfigure/calendar | - | 29.2 | 25 | 152 | 7 | no |

## Dead ends

- desktop: /ui/settings/reconfigure/memory (no action recorded: Ariadne did not reach it again); /ui/settings/setup (no action recorded: Ariadne did not reach it again)
- mobile: /ui/settings/setup (no action recorded: Ariadne did not reach it again)
- live panel, desktop: none
- live panel, mobile: /ui/live (Take over this call?) (no action recorded: Ariadne did not reach it again)

## Contrast (axe color-contrast, WCAG 2 AA)

Screens checked: 152 (sizes × themes × screens). Failing or not reached: 0.

