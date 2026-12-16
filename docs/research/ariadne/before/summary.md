# Ariadne judge: summary

## Flows

| Flow | Size | Steps | Clicks | Typing | Screens | Branches | Dead ends | Found |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| finish the wizard | desktop | 13 | 13 | 2 | 3 | - | - | walked by script (Ariadne: goal not reachable) |
| finish the wizard | mobile | 13 | 13 | 2 | 3 | - | - | walked by script (Ariadne: goal not reachable) |
| approve a pending change | desktop | 2 | 2 | 0 | 2 | 25 | 0 | yes |
| approve a pending change | mobile | 2 | 2 | 0 | 2 | 25 | 0 | yes |
| take over a live call | desktop | 2 | 2 | 0 | 1 | 4 | 0 | yes |
| take over a live call | mobile | - | - | - | - | - | - | no: final action /"take over"/ not found on state 04147edd1b2fbb95 |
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
- desktop, finish the wizard (walked by script): click link "Settings" → click link "Set up another receptionist" → type in textbox "Slug" → type in textbox "Brand" → click button "Next" → click button "Next" → click button "Skip for now" → click button "Skip for now" → click button "Skip for now" → click button "Skip for now" → click button "Use the recommended set" → click button "Next" → click button "Next" → click button "Next" → click button "Create the receptionist" (not pressed)
  - wizard steps passed: Your receptionist, What kind of receptionist, 1 / 4 · Phone provider, 2 / 4 · Where it runs, 3 / 4 · Integrations, 4 / 4 · Character, How it is built, Screening, Where a fit caller is put through, Call recording
- mobile, finish the wizard (walked by script): click link "Settings" → click link "Set up another receptionist" → type in textbox "Slug" → type in textbox "Brand" → click button "Next" → click button "Next" → click button "Skip for now" → click button "Skip for now" → click button "Skip for now" → click button "Skip for now" → click button "Use the recommended set" → click button "Next" → click button "Next" → click button "Next" → click button "Create the receptionist" (not pressed)
  - wizard steps passed: Your receptionist, What kind of receptionist, 1 / 4 · Phone provider, 2 / 4 · Where it runs, 3 / 4 · Integrations, 4 / 4 · Character, How it is built, Screening, Where a fit caller is put through, Call recording

## Heaviest screens

| Size | Route | Dialog | Score | Controls | Words | Fields | Heavy |
| --- | --- | --- | --- | --- | --- | --- | --- |
| desktop | /ui/settings | - | 39.5 | 91 | 978 | 1 | no |
| desktop | /ui/settings | - | 38.4 | 92 | 985 | 1 | no |
| desktop | /ui/meetings | - | 35.5 | 30 | 189 | 8 | no |
| desktop | /ui/meetings | - | 35.3 | 28 | 151 | 8 | no |
| desktop | /ui/settings/reconfigure/calendar | - | 30.8 | 25 | 147 | 7 | no |
| desktop | /ui/calls/cmxq8cd9f1a0a5 | - | 30.5 | 27 | 184 | 6 | no |
| mobile | /ui/settings | - | 39.7 | 91 | 978 | 1 | no |
| mobile | /ui/settings | - | 38.7 | 92 | 985 | 1 | no |
| mobile | /ui/meetings | - | 35.6 | 30 | 189 | 8 | no |
| mobile | /ui/meetings | - | 35.4 | 28 | 151 | 8 | no |
| mobile | /ui/calls/cmxq8cd9f1a0a5 | - | 30.2 | 27 | 184 | 6 | no |
| mobile | /ui/settings/reconfigure/calendar | - | 28.9 | 24 | 149 | 7 | no |

## Dead ends

- desktop: /ui/settings/setup (no action recorded: Ariadne did not reach it again); /ui/settings/reconfigure/memory (no action recorded: Ariadne did not reach it again)
- mobile: none
- live panel, desktop: none
- live panel, mobile: none

## Contrast (axe color-contrast, WCAG 2 AA)

Screens checked: 152 (sizes × themes × screens). Failing or not reached: 4.

| Size | Theme | Screen | Failures | First elements |
| --- | --- | --- | --- | --- |
| desktop | light | /ui/messages (call banner), a call in progress | 1 | `.call-alert > button` 3.53 #14595c on #e0a030 |
| desktop | dark | /ui/messages (call banner), a call in progress | 1 | `.call-alert > button` 1.17 #6cc0be on #f0b84a |
| mobile | light | /ui/messages (call banner), a call in progress | 1 | `.call-alert > button` 3.53 #14595c on #e0a030 |
| mobile | dark | /ui/messages (call banner), a call in progress | 1 | `.call-alert > button` 1.17 #6cc0be on #f0b84a |
