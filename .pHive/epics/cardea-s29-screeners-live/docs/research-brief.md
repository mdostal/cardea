# Research brief: cardea-s29-screeners-live

Read on 27 December 2026 from `origin/dev` (`1f0c0e544`) and from the running install (0.1.0-dev.36) through its API.

## The request
1. An assistant greets with a list of lines, picked at random. Each line, and each part of a greeting, can be switched on or off. Cardea can suggest lines. Both first assistants get a set.
2. One assistant's whole personality comes over from Flayr (optimism, sarcasm, its running theme), used in introductions and everywhere else.
3. Linking that character failed with "This session is not allowed to do that".
4. Meetings need minutes, notes and action items, in the way a meeting note-taker product has them.
5. A menu that switches between organisations, each with its own assistants.
6. Cal.com and Google Calendar connected; Google by one sign-in, not by pasting keys.
7. Tested tonight; both assistants screen the operator's calls from Monday 28 December and bring the operator in.
8. Planned, grilled and sliced first.

## What exists
| Area | Where | State |
|---|---|---|
| Persona format | `src/character/format.ts:145` `CharacterPersonaSchema` | role, tone (120), bio (300), sample_lines (10), boundaries, greeting/decline/handoff notes, automated_line |
| Flayr import | `src/adapters/character/flayr.ts:206` `settings()` | joins traits and humour into `bio` and cuts at 300; catchphrases are mixed into sample_lines; example exchanges are dropped; banned phrases become boundaries |
| Prompt | `src/screening/rules-text.ts:675` `operatorBlockText` | one "Persona:" line and an unlabelled list of sample lines; nothing says how often to use them |
| Wearing | `src/assistants/wear.ts:21` | the assistant's own `tone` and `bio` replace the character's, whole field by whole field |
| Phone first words | `response_rules.screening.greeting`; `renderGreeting` in `src/phone/wiring.ts:56` and in `src/screening/policy.ts:44` | one line, rendered twice for one call from the setup `settings.screening(contact)` returns |
| Meeting first words | `meetings.opening_line`; `src/meetings/behaviour/lines.ts:71` | one line; the recording notice follows it as fixed text |
| Random pick per call | `assistant_picks`, `src/assistants/store.ts:515` `pickFromMix` | one pick per contact, held open until the call is recorded, so every read in a call agrees |
| Notes | `src/calls/notes.ts:27` `{topics, actions}` in `call_notes.result` | written about a minute after a call or a joined meeting; actions have text, owner, kind and quote, but no id, done mark or due day; no decisions |
| Meetings page | tab under Conversations; `app/routes.tsx:55` | a past meeting shows no notes; `meetings.show` returns no call id though `calls.meeting_id` exists |
| Organisations | `app/Switcher.tsx:54` groups receptionists by a free-text company name | one process serves one home; the service names are fixed (`cardea.service`), so a second install on the same machine collides |
| Cal.com, Calendly | `control/ui/booking-route.ts` | key tried, event type picked, saved, all on the page |
| Google Calendar | `control/ui/google-consent.ts`, `adapters/{calendar,booking}/google/descriptor.ts` | browser consent works but first asks for one's own Google client id and secret |
| Phone line | `control/ui/phone-route.ts`, `src/phone/start-hook.ts` | Plivo keys, a number already owned can be used, and a quick tunnel is opened at start and re-bound when its address changes |

## The running install
- The Flayr character is already in the library and worn. The assistant's typed bio is one word, and it hides the character's traits.
- That assistant may answer the front desk, sales and the team role, but not the screener role. The other assistant is the default on all outside roles but sales, and wears no character.
- No phone number, no calendar, no approvals waiting.
- The refusal had one cause: the browser signed in before four receptionists were added. Fixed in PR #672 (PANT-3650), not yet released.

## Constraints
D38 fixed rules first; D41/D110 changes to speech rules need a signed-in person's yes; D52 truthful when sincerely asked; D58 installs are walled; D65-D67 an imported personality is capped operator text below the fixed rules and Cardea makes no art; D8 no accounts or billing here; the receptionist never calls itself an AI, voice or automated assistant unprompted (PANT-3621).

## inconsistency_risk_signals
- "Greeting", "opening line", "first words" are used for the same thing; `greeting` in a persona is a manner note, not a line.
- "Organisation", "company", "brand" and "install" overlap; D58 says an install is the wall, the page groups by brand.
- "Meeting" is a joined video meeting, a captured one on this computer, or a phone call with notes.
- "The receptionist's own tone wins" (D65) against "all of the character's personality".
- "Randomised" against calls that must say the same thing in every place one call reads it.
- "Live on Monday" against a phone path never yet used with a real caller on this install.
