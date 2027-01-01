# Thirty simulated operators run the install and the wizard

Status: research, 2026-12-16, for D76 (`docs/deep-dive/02-decisions-and-open-questions.md`) and story `s11-persona-sim` (PANT-2702).

In short: the order of the four choices held up; the wording did not. Twenty of thirty personas stopped at Pantheon codenames in the README's install section, and most of the rest stumbled on technical words, raw adapter ids and defaults that did not follow their earlier answers. Five findings are fixed and confirmed by a rerun; the rest are listed below to be filed. The panel is simulated, so read the counts as a ranking of where to look, not as evidence about real people.

For the offline regression check of the saved paths, see [Wizard replay](../testing/persona-replay.md).

## Method

- **Personas.** Thirty invented operators (`scripts/research/persona-sim/personas.json`): a solo tax consultant, a physiotherapy clinic's office manager, an agency owner, a retired carpenter, a lawyer who wants local models only, a homelab owner, a plumber who wants the phone only, a sales coach who wants meetings only, a blind consultant with a screen reader, an IT contractor scripting a dental practice's setup, and twenty more. They differ in comfort with technology (1 to 5, every level used), what they want Cardea for, how they are reached, which calendar they use, privacy, patience, reading habits and language. Every business is called "Example …"; no card holds a real person, company, address or number.
- **Front ends.** Each persona uses one of the three ways into the same wizard plan: 19 the browser wizard (the `wizard.next` operation the operator UI draws, rendered as the UI shows it), 6 the terminal wizard (`runWizard` with a prompter that prints what the line prompter prints) and 5 an answers file (the scripted `runWizard` of `cardea setup --answers`, starting from `answers.example.yaml`). Everyone first reads the README's "Install in five minutes" section. Nothing is created: apply is a stand-in, and protected values are placeholders.
- **What each persona reports.** For every screen: its answers, and up to three notes on where it hesitated, what it misread, what it skipped and why, a word it did not know, what it expected instead, or what it looked for and did not find, each marked blocker, slowed or minor. At the review: whether it would create the receptionist, the order in which it expected the five choices, what it missed, and how sure it is (0 to 10) that the result does what it wanted.
- **Findings.** The notes of each part of the setup are grouped into findings by one model call per part; a finding is counted by the number of personas behind it, never by how well a note is written. Ties are broken by how many were blocked, then by the worst severity.
- **Stuck.** A persona refused three times on one screen takes what is preselected; refused again, or asked again for a key it does not have, it leaves, as a person would. Those runs are listed below.
- **Model.** `gemini-3.5-flash` through Cardea's own model adapter (`createAiSdkLlm`), the operator's preferred model. First run, 2026-12-16: 850 calls, 817856 tokens. Rerun after the fixes, 2026-12-16: 765 calls, 713153 tokens. Notes and answers are persona output: they are stored as cleaned plain text (no markup, no address, link or number that is not a placeholder, nothing the personal-data scan flags), passed to the model only as marked data, and never written to a log line.

`node scripts/research/persona-sim/run.mjs --provider google --model gemini-3.5-flash --key-file <file> --out <dir>` repeats the run after `npm run build`; `--rerun <dir> --findings f01,f02` reruns the personas behind the named findings. `apps/receptionist/test/research/persona-sim.test.ts` runs the whole runner with a fake model. Raw output: `docs/research/persona-sim/first/` (a run file per persona, every note, the ranked findings) and `../cardea-ops/research/persona-sim/runs/rerun/`.

## Findings

The fifteen most common of 261 findings, ranked by persona count:

| Rank | Finding | Part | Personas | Blocked | Worst | Screens |
|---|---|---|---|---|---|---|
| f01 | Irrelevant background text and codenames distract users from completing setup | install | 20 | 0 | slowed | install |
| f02 | Difficulty choosing between basic and full call type options | name and type | 19 | 0 | slowed | type |
| f03 | Unclear term 'slug' in identity step | name and type | 19 | 0 | slowed | identity |
| f04 | Non-technical users struggle with developer prerequisites and terminal commands instead of a simple installer | install | 15 | 13 | blocker | install |
| f05 | Users missed changing reach Q2 because it defaulted to no or terminal only | phone | 15 | 0 | slowed | reach |
| f06 | Unclear technical terms like https, wss, or reverse proxy on public_address screen | phone | 14 | 0 | slowed | public_address |
| f07 | Unclear concept and purpose of character setting for phone receptionist | character | 13 | 0 | slowed | character, choice.character |
| f08 | Unclear purpose and terms for adapters.outreach_check and sales tools | integrations | 13 | 0 | slowed | adapters.outreach_check |
| f09 | Hesitation selecting LLM adapter based on cost recommendation or performance trade-offs | where it runs | 12 | 0 | slowed | adapters.llm |
| f10 | Review summary displays technical jargon and code terms | review | 12 | 0 | slowed | review |
| f11 | Jargon and technical memory server terms on adapters.memory screen | where it runs | 11 | 0 | slowed | adapters.memory |
| f12 | Jargon and technical terms systemd podman Dockerfile on where.service screen | where it runs | 11 | 0 | slowed | where.service |
| f13 | Unclear term Twilio Auth Token on channel.phone-twilio.calls screen | phone | 11 | 0 | slowed | channel.phone-twilio.calls |
| f14 | Fear of unexpected charges when selecting numbers or carrier options | phone | 10 | 1 | blocker | carrier, choice.phone, numbers.twilio.number, … |
| f15 | Confusing technical jargon on choice stack screen | how it is built | 10 | 0 | slowed | choice.stack |

Measured by the runner, not by the model:

- **Runs that did not reach the review (5).** Two browser personas could not get past the Google Calendar client screen (`calendar.google.client`): it asks for a Google Cloud client they did not have, and nothing on it offers another way. Three terminal personas left at a carrier key they did not have (Twilio account twice, Plivo once): the terminal asks for it again until it is typed, while the browser lets it wait until after the receptionist is created.
- **Answers the wizard refused.** The existing numbers screen refused 7 personas, mostly over the number format; the Google Calendar client screen 4; the answers file 3 of 5 on the first try, each time over a model name the example file does not list (`llm.anthropic.model`, `llm.google.model`, `llm.openai.model`) or, for the internal call centre, a memory adapter it does not mention.
- **Would create it.** 17 of the 25 who reached the review would create the receptionist; on average they were 5.4 of 10 sure it does what they wanted.

### The order of the choices

Where the 25 personas who reached the review expected each of the five choices (1 is first):

| Choice | Named | Mean place expected | Expected first |
|---|---|---|---|
| phone | 25 | 1.6 | 19 |
| where | 25 | 2.4 | 1 |
| integrations | 25 | 3.2 | 1 |
| character | 25 | 3.3 | 2 |
| stack | 25 | 4.6 | 2 |

12 of the 25 gave exactly the wizard's order. Phone first and "how it is built" last are clear; "where it runs", integrations and character sit close together, so the order of D75 stays. The rerun gave the same picture (phone first for 13 of 20, the stack last at 4.5).

## Fixed in this story

| Finding | Status | Change | Test |
|---|---|---|---|
| f01 | fixed | The Pantheon vision has its own heading after "Install in five minutes"; the section says in one line what the commands do. | `apps/receptionist/test/wizard/persona-sim-fixes.test.ts` |
| f07 | fixed | The character choice says what a character is, that it is optional and can be added later. | same file |
| f08 | fixed | Every adapter step names the piece in plain words ("Choose the sales outreach tool"), says what it is for, names the recommended adapter with why, and says when an optional one may stay on none. | same file |
| f17 | fixed | The same change, for the meeting notes service. | same file |
| f34 | fixed | The type step says in plain words that the receptionist replies to nobody on its own until the operator switches that on. | same file |
| f02 | partly | Each type says what it does and when to choose it. Personas now pick the type they need; most still note that the basic type is preselected (see below). | same file |
| f03 | fixed (PANT-2741) | The name callers hear comes first, then "Short name for commands"; the word "slug" is gone from the browser. The short name is now filled in from the name as it is typed (browser) or preselected once it is typed (terminal), avoids the receptionists that exist, and says in plain words what it is for. See "f03, second pass" below. | `apps/receptionist/test/wizard/short-name.test.ts`, `apps/operator-ui/test/wizard/short-name.test.tsx` |
| f05 | not fixed | The phone question now comes first and its no reads "not now"; the rerun shows that the preselected no is the problem (see below). | same file |
| f06 | fixed (PANT-2740) | The public address is explained in plain words; since PANT-2740 its options read "A free temporary link (recommended)" and "Your own web address" instead of `cloudflared` and `own_url`. See "f06, f09, f11, f27, f35: plain labels" below. | `apps/receptionist/test/wizard/plain-labels.test.ts` |
| f09, f11 | mostly fixed (PANT-2740) | The model and memory steps lead with the recommended adapter; since PANT-2740 every option reads by a plain label, what it is for and its cost and speed. See below. | same file, `apps/operator-ui/test/wizard/plain-labels.test.tsx` |

The rerun took the 26 personas behind these findings through the fixed install and wizard (raw output: `../cardea-ops/research/persona-sim/runs/rerun/`; the run folders of every rerun moved to the `cardea-ops` repository in 0.1.2, and its tests check them against this page). A note counts only when it is on the finding's own screens and reports the same problem:

| Finding | First run | Rerun after the fix |
|---|---|---|
| f01 Irrelevant background text and codenames distract users from completing setup | 20 of 26 | 0 of 26 |
| f02 Difficulty choosing between basic and full call type options | 19 of 26 | 17 of 26 |
| f03 Unclear term 'slug' in identity step | 19 of 26 | 24 of 26 |
| f05 Users missed changing reach Q2 because it defaulted to no or terminal only | 15 of 26 | 18 of 26 |
| f06 Unclear technical terms like https, wss, or reverse proxy on public_address screen | 14 of 26 | 13 of 26 |
| f07 Unclear concept and purpose of character setting for phone receptionist | 13 of 26 | 4 of 26 |
| f08 Unclear purpose and terms for adapters.outreach_check and sales tools | 13 of 26 | 1 of 26 |
| f09 Hesitation selecting LLM adapter based on cost recommendation or performance trade-offs | 12 of 26 | 12 of 26 |
| f11 Jargon and technical memory server terms on adapters.memory screen | 11 of 26 | 12 of 26 |
| f17 Unclear purpose and terms for adapters.notes_source and Circleback | 10 of 26 | 2 of 26 |
| f34 Confusing note about turning on responding later | 6 of 26 | 0 of 26 |

Why the rest did not move, from the rerun's own notes:

- **f02, f05 are defaults, not words.** In the rerun personas read the types correctly and say "I almost left it on incoming-calls"; they chose "Set up now" for the phone and then found "not now" preselected. Changing either default would break the tested promise that Enter through the whole setup gives a terminal-only receptionist that needs no key (B6.6), so it is the operator's call.
- **f03 moved from the word to the work.** Nobody asked what a slug is any more; they stopped to type their business name again in lowercase with dashes. Suggesting the short name from the name needs the identity step split in two.
- **f06, f09, f11 are the option names.** The browser shows each option as its raw id (`cloudflared`, `own_url`, `llm.google`, `memory.mcp`), and the adapters' own summaries name MCP, stdio and Mnemosyne. The help around them is now plain; the options are not. That needs display labels for choices, in the plan and the operator UI. Done in PANT-2740 (below).

### f03, second pass (PANT-2741)

The 19 personas behind f03 (18 browser, 1 terminal) were rerun twice on `gemini-3.5-flash` with `--rerun docs/research/persona-sim/first --findings f03`. The runner's browser screen now behaves as the operator UI does: a short-name box the persona leaves alone follows the name it typed.

| Finding | First run | First rerun (PANT-2702) | Suggested, help quoting a command | Suggested, plain help |
|---|---|---|---|---|
| f03 on the identity screen | 19 of 19 | 19 of 19 | 1 of 19 | 0 of 19 |

- **The suggestion took away the work.** In the second pass 11 of 19 left the box to the suggestion; the other 8 (the terminal persona among them) gave exactly the short name the suggestion makes, and none was refused at this step.
- **The first help text added a new stop.** It named the command `cardea settings wizard <short name>`, and 13 of 19 noted terminal jargon on a browser page. The help now says only that Cardea uses the short name to tell receptionists apart in its settings and files, and that most people keep it.
- **What is left is the simulation, mostly.** In the second pass 11 of 19 still mention the short name, nearly all to say they checked whether it fills in by itself: a simulated persona sees each screen once, before typing, so it cannot watch the box fill. Two found "commands" and "folders" unclear or worried that changing it might break something. The terminal persona still reads "slug", because the terminal prompt prints each field's key beside its label (`Short name for commands (slug)`).
- Runs that ended, unrelated to this step: three browser personas at the Google Calendar client screen, one terminal persona at a model key it did not have (findings 7 and 8 below).
- Cost: 665 calls and 616336 tokens, then 627 calls and 581685 tokens. Raw output of the second pass: `../cardea-ops/research/persona-sim/runs/rerun-f03/`.

### f10 and f29, the review (PANT-2742)

The review page now reads in plain words, in the browser and the terminal alike (both show the lines `reviewLines` returns):

- **Keys first.** Each key still to be given is one line: its label and the service it belongs to, what it is for, that setup finishes without it, what the receptionist does until it is given, and the command that gives it at a terminal (D41). For example: `API key (Google): lets the receptionist think and talk with the model you chose. Setup finishes without it; until it is given, studio cannot hold a conversation. Type it in the terminal: cardea settings wizard studio llm`. A carrier key left for later (PANT-2743) adds the command that finishes the phone. No line reads "not set".
- **Labels, grouped by choice.** Every other answer is shown by its label under the choice that asked it (Your receptionist, Phone provider, Where it runs, Integrations, Character, How it is built), and an adapter or receptionist type by its name (`Google Gemini`, `Built-in memory`, `Screen my calls`). A skipped choice says how to set it up later.
- `apps/receptionist/test/wizard/review-plain.test.ts` takes the browser wizard through every choice with the real adapters and checks that no review line holds a field's key and that every key not set has its line and command.

The review uses the same plain option labels as the questions (PANT-2740).

| Finding | First run | Rerun after the fix |
|---|---|---|
| f10, review shows field names and code terms | 12 personas | 9 of 16 |
| f29, keys shown as "not set" with no next step | 7 personas, 3 blocked | 0 of 16 |

All 16 personas reached review in the first rerun on `gemini-3.5-flash` (`--rerun docs/research/persona-sim/first --findings f10,f29`, 558 calls, 534579 tokens). Eight of the nine remaining f10 notes mentioned using a terminal. Two mentioned the phone account ID or token, including one who also mentioned the terminal. The review now explains where to open Terminal, when to enter keys and where to find the Twilio or Plivo account details. [PR #263](https://github.com/mdostal/cardea/pull/263) records the follow-up run.

### f06, f09, f11, f27, f35: plain labels (PANT-2740)

Every option of the wizard now reads by a plain label and one line on what it is for, with the cost and speed in words where the stack knows them; the raw id stays the answer. The words live in one table, `apps/receptionist/src/adapters/labels.ts`, next to the stack's notes. The browser keeps the ids behind a closed "Technical names" toggle; the terminal lists the options by number and label, shows the ids on "?" (and as the hint of the option under the cursor), and takes a number, a label or an id. Step help no longer repeats the options as "id: description" lines, and a terminal question no longer prints its key beside its label (`Short name for commands (slug)`, the PANT-2741 leftover). Model and voice names stay as the provider writes them.

The 20 personas behind these findings were rerun on `gemini-3.5-flash` with `--rerun docs/research/persona-sim/first --findings f06,f09,f11,f27,f35`:

| Finding | First run | Rerun after the fix |
|---|---|---|
| f06 Unclear technical terms like https, wss, or reverse proxy on public_address screen | 14 of 20 | 0 of 20 |
| f09 Hesitation selecting LLM adapter based on cost recommendation or performance trade-offs | 12 of 20 | 4 of 20 |
| f11 Jargon and technical memory server terms on adapters.memory screen | 11 of 20 | 1 of 20 |
| f27 Hesitation selecting built-in memory adapter option based on recommendations or safety | 8 of 20 | 0 of 20 |
| f35 Confusing technical terms and brand names on adapters.translation screen | 5 of 20 | 0 of 20 |

- **What is left of f09 is the choice itself, not its words.** Three of the four weigh privacy against speed ("I wanted the local option for privacy, but a slow computer makes callers wait") or ask whether the hosted model is safe for patient data; one noticed the model choice preselects the local model after it had chosen a model on its own computer earlier. None stopped at an id or a term.
- **f11:** one persona still did not know what Mnemosyne is; it kept built-in memory.
- Runs that ended, unrelated to these screens: two browser personas at the Google Calendar client screen (ticket 8 below).
- Cost: 670 calls and 628419 tokens. Raw output: `../cardea-ops/research/persona-sim/runs/rerun-plain-labels/`.

### Ticket 8, the Google Calendar client (PANT-2744)

Every persona whose calendar is Google Calendar (p01, p14, p19, p26, all in the browser) chose Google and reached the screen that asks for a Google Cloud client id. None had one, and the runner could not press Back:

| Run | Ended at the client screen | Refusals there (p01, p14, p19, p26) |
|---|---|---|
| First run | 2 of 4 (p14, p19) | 1, 5, 5, 1 |
| First rerun (PANT-2702) | 4 of 4 | 5, 5, 5, 5 |
| f03, second pass (PANT-2741) | 3 of 4 | 5, 5, 5, 4 |
| Plain labels (PANT-2740) | 2 of 4 (p14, p19) | 0, 5, 5, 2 |
| Calendars that need no client first (PANT-2744) | 0 of 4 | 0, 0, 0, 0 |

The ones that went on typed a made-up id that only has the right ending (`example.apps.googleusercontent.com`, `skip.apps.googleusercontent.com`): the check passed, and a real setup would have failed at sign-in.

- **The calendars that need no client come first.** The calendar question now offers Cal.com and Calendly (the core ones, D49), then Private calendar link and CalDAV, and Google last as "Google Calendar, advanced": "For people who already use Google Cloud: you create a client there first. Using Google Calendar without that? Choose Private calendar link." Google booking (PANT-2726) is marked advanced the same way.
- **The private link names Google.** Private calendar link says Google Calendar gives one (its secret address in iCal format), and its step says where: Settings, the calendar, "Secret address in iCal format". It reads the same Google calendar with no client.
- **The client screen offers the way out.** Its first lines say this way needs a client of your own in Google Cloud, and that without one you choose Private calendar link instead: Back in the browser, or Ctrl-C and the setup again at a terminal, which has no Back. A refused client id says the same. The check still takes any id with the right ending, so the rerun has to show what each persona did, not only where it ended.
- **The runner presses Back**, one step at a time, as the operator UI does. `apps/receptionist/test/research/persona-sim.test.ts` runs a browser persona with Google Calendar and no client: it picks Google, reaches the client screen, goes back to the calendar question, takes Private calendar link and finishes at review without leaving the wizard. Without Back the same run ends at `calendar.google.client`.
- **Rerun (PANT-2744), `../cardea-ops/research/persona-sim/runs/rerun-google-client/`.** gemini-3.5-flash, p01, p14, p19 and p26 in the browser, 163 model calls. All four chose Private calendar link at the calendar question, so none reached the client screen, none pressed Back and none was refused there; three went on to create the receptionist and p19 stopped at review. Each noted that it looked for Google Calendar first and read the advanced label before choosing the link. What they hit next is the Calendar feed step: it has no box for the link, only a terminal command for later, because the link is kept as a secret (D41). That is the browser apply question below, not this finding.

  | Persona | Pressed Back | Calendar it ended with | Created |
  |---|---|---|---|
  | p01 | no | Private calendar link | yes |
  | p14 | no | Private calendar link | yes |
  | p19 | no | Private calendar link | no |
  | p26 | no | Private calendar link | yes |
- Not changed here: applying from the browser still refuses every calendar with "a calendar is set up at the terminal" (`wizard/apply.ts`). The study's apply is a stand-in, so it does not see that.

### Tickets 9 to 23, the remaining screens (PANT-2746)

Tickets 9 to 23 below, in the copy and defaults of the screens:

- **Existing numbers, which number, forward target, screening (9, 12, 14, 15):** no commands, "port" or "VoIP" on the screen; a number written as at home is taken and stored in international form; the example is in the home country (the carrier's search country, otherwise the locale); "leave empty" instead of "press Enter", and an empty list is a choice that is explained. The carrier screen says the carrier charges your own account for the number each month and per minute, and "Which number" says nothing is bought until one is picked.
- **Where it runs (10, 16):** what starting with the computer means, and that skipping the choice leaves the receptionist with no model.
- **Carrier and call screens (11):** the calls-at-once box is filled with the default and says what "at once" counts; no "Auth Token", "line owner" or "slug"; Deepgram is named as a speech service.
- **How it is built (13):** you need not understand the list; "Not sure? Keep the recommended set".
- **Answers (17):** an example (opening hours), a default (off), why only this computer can turn it on, and `<short name>` instead of `<slug>`.
- **Meeting screens (18):** they say they are about online meetings and do not affect phone calls, whose address to invite, and the opening line explains the standard introduction. They are still shown to phone-only operators; hiding them is a flow change for another ticket.
- **Recording (19):** the screen starts with what is recorded, then the announcement, patient and client details, consent and retention.
- **`answers.example.yaml` (20):** model names per provider from the built-in suggestions (a test keeps them in step) and the memory answer for the internal call centre.
- **Booking (21):** says which calendar was chosen and whether it can book on it.
- **The one-line purpose (22):** says it is a note to tell receptionists apart and callers do not hear it.
- **Public address (23):** if calls must never be missed, move later to your own web address.

Tests: `apps/receptionist/test/wizard/persona-sim-fixes-screens.test.ts`.

**Rerun on 2026-12-19 (eaf32fa8).** The same Gemini model played the 25 browser and terminal personas behind the 30 findings in rows 9–23 (997 calls, 923522 tokens). A separate run covered all five answers files (19 calls, 27882 tokens). The runner saved completed personas between requests and used longer network timeouts. The prompts, wizard and matching rules stayed the same.

- 22 findings drew fewer reports, two held steady and six drew more. The existing numbers step refused 0 of 25, down from 7. The runner removes numbers outside the fictional range before validation, so the original refusals may include redacted inputs.
- One answers file was refused on the first try, down from three. It lacked an invitation address and passed on retry. None failed on model or memory selection. Three browser runs ended at the Google Calendar client step.
- The increases were the stack (f15, 10 to 11), carrier (f22, 9 to 21), invitation address (f31, 7 to 12), recording privacy (f41, 5 to 7), simultaneous calls (f42, 5 to 14) and uptime (f46, 5 to 10). Several notes matched to f42 questioned whether one person could take three calls even though the box now showed 3.
- After this measurement the wizard replaced the voice runtime and embeddings labels, explained the two phone companies and who takes simultaneous calls, and clarified what to enter before a meeting mailbox exists. Privacy and uptime concerns remain. The warning about the free link stays visible.

#### Comparison by finding

The original `docs/research/persona-sim/first` baseline and the first rerun use the same 25 browser and terminal personas. The last column covers only the 18 original reporters across the six findings retested after the wording changes in 64e163a2 (648 calls, 628191 tokens). Compare it to the original counts for those six rows. A dash means the finding was outside that follow-up. Counts are simulated reports, and the matcher sometimes groups related concerns together.

| Finding | Original /25 | eaf32fa8 /25 | Follow-up /18 |
|---|---:|---:|---:|
| f12 Jargon and technical terms systemd podman Dockerfile on where.service screen | 11 | 3 | — |
| f13 Unclear term Twilio Auth Token on channel.phone-twilio.calls screen | 11 | 8 | 0 |
| f14 Fear of unexpected charges when selecting numbers or carrier options | 10 | 3 | — |
| f15 Confusing technical jargon on choice stack screen | 10 | 11 | 2 |
| f16 Unclear phone number international format requirements on forward target screen | 10 | 3 | — |
| f18 Confused or hesitated about default greeting instructions and pressing Enter in browser | 9 | 0 | — |
| f19 Confusing long text about buying numbers versus scripts on phone_number screen | 9 | 0 | — |
| f20 Hesitation identifying local versus remote machine on where.place screen | 9 | 8 | — |
| f21 Terminal command requirement to enable answers feels overly technical for browser wizard | 9 | 3 | — |
| f22 Unclear technical terms like Plivo or Deepgram on carrier screen | 9 | 21 | 8 |
| f23 Confusing attendees explanation and settings on invitations screen | 8 | 0 | — |
| f24 Confusing CLI command instructions on existing_numbers screen | 8 | 0 | — |
| f25 Confusing terminology and hesitation about model location choices on choice.where screen | 8 | 8 | — |
| f26 Hesitation over simultaneous/concurrent calls limit on channel.phone-twilio.calls screen | 8 | 2 | 7 |
| f28 Unclear technical jargon slug and terminal on answers screen | 8 | 7 | — |
| f30 Excessive legal text and consent warnings on recording screen | 7 | 6 | — |
| f31 Uncertainty over what email address to input on invite_address screen | 7 | 12 | 9 |
| f32 Uncertainty whether skipping choice.where affects service or model setup | 7 | 3 | — |
| f33 Confusing EU legal compliance references on meeting_opening_line screen | 6 | 1 | — |
| f36 Confusing warning that leaving criteria empty prevents anyone from being put through | 5 | 1 | — |
| f37 Confusion on channel.phone-plivo.calls due to Deepgram key instructions on Plivo page | 5 | 1 | — |
| f38 Confusion over applicability of meeting references to phone call screening | 5 | 1 | — |
| f39 Expected previously selected calendar adapter option on adapters.booking screen | 5 | 4 | — |
| f40 Hesitation about automatic startup impact on boot on where.start_at_boot screen | 5 | 5 | — |
| f41 Privacy and patient data safety concerns causing hesitation on call recording | 5 | 7 | — |
| f42 Uncertainty whether to type explicit 3 for default concurrent calls on channel.phone-twilio.calls | 5 | 14 | 0 |
| f43 Unclear technical terms like carrier, port, or VoIP on existing_numbers screen | 5 | 0 | — |
| f44 Unclear term 'blurb' or missing purpose explanation | 5 | 0 | — |
| f45 Unclear term line owner (slug) on channel.phone-plivo.calls screen | 5 | 1 | — |
| f46 Worry over cloudflared/quick tunnel lack of uptime guarantee on public_address screen | 5 | 10 | — |

## Remaining findings, to be filed

Ranked by the personas behind them in the first run. Related findings are merged into one ticket.

| # | Ticket | Findings | Personas |
|---|---|---|---|
| 1 | A non-technical operator cannot install from the README: it needs a terminal, Node and git. An installer or the PWA path (D77) is the fix; until then, name who should run it. PANT-2745 adds the one-line install (`scripts/install`, README "One line, no developer tools"): it brings its own Node, needs no git and starts the wizard. The persona rerun for f04 is still to be done. | f04 | 15 (13 blocked) |
| 2 | ~~Show options by a plain label, not their raw id, in the browser and the terminal.~~ Done in PANT-2740, see above. | f06, f09, f11, f27, f35 | 14 |
| 3 | Operator decision: after "Set up now" on Phone provider, preselect "yes, set up a phone number"; this changes B6.6. | f05 | 15 |
| 4 | Operator decision: the preselected type is the basic one, while most personas want screening (`full`). | f02 | 19 (17 in the rerun) |
| 5 | ~~Suggest the short name from the name callers hear.~~ Done in PANT-2741, see above. | f03 | 19 |
| 6 | ~~Review in plain words: labels instead of field names, and for each key shown as "not set", when and how it is typed.~~ Done in PANT-2742, see above. | f10, f29 | 12 (3 blocked) |
| 7 | The terminal cannot leave a required carrier key for later; three terminal personas left the wizard. Let it wait until after apply, as the browser does. | runs that ended | 3 |
| 8 | The Google Calendar step needs a Google Cloud client nobody had; say so before it is chosen and offer going back to another calendar. Fixed in PANT-2744: in the live rerun all four chose Private calendar link and none reached the client screen. | runs that ended, refusals | 4 |
| 9 | ~~The existing numbers screen: number format refused for 7 personas, command-line instructions in the browser, "port" and "VoIP".~~ Done in PANT-2746, see above. | f24, f43, refusals | 8 |
| 10 | ~~Start at boot and the service screen: systemd, podman and Dockerfile with no plain line.~~ Done in PANT-2746, see above. | f12, f40 | 11 |
| 11 | ~~The carrier and call screens: "Auth Token", Deepgram, "line owner (slug)", and the concurrent-calls box left empty.~~ Done in PANT-2746, see above. | f13, f22, f26, f37, f42, f45 | 11 |
| 12 | ~~Say what costs money before the number and carrier screens, and shorten the buying text of "Which number".~~ Done in PANT-2746, see above. | f14, f19 | 10 (1 blocked) |
| 13 | ~~"How it is built": the stack list in plain words.~~ Done in PANT-2746, see above. | f15 | 10 |
| 14 | ~~Forward target: show the number format with an example in the person's own country.~~ Done in PANT-2746, see above. | f16 | 10 |
| 15 | ~~Screening: "press Enter" in a browser, and the warning that empty criteria put nobody through.~~ Done in PANT-2746, see above. | f18, f36 | 9 |
| 16 | ~~Where it runs: what "this machine" and "own server" mean, and what skipping the choice costs.~~ Done in PANT-2746, see above. | f20, f25, f32 | 9 |
| 17 | ~~The answers step asks for terminal commands in the browser and uses "slug".~~ Done in PANT-2746, see above. | f21, f28 | 9 |
| 18 | ~~Meeting screens (invitations, invite address, opening line) are shown to phone-only operators and cite EU rules without saying what to do.~~ Copy done in PANT-2746, see above; the screens are still shown to phone-only operators. | f23, f31, f33, f38 | 8 |
| 19 | ~~Recording: the legal text is long; patient and client data are not addressed.~~ Done in PANT-2746, see above. | f30, f41 | 7 |
| 20 | ~~`answers.example.yaml` lists no model names per provider and no memory answer for the internal call centre; 3 of 5 answers-file personas were refused on the first try.~~ Done in PANT-2746, see above. | refusals | 3 |
| 21 | ~~Booking does not refer to the calendar just chosen.~~ Done in PANT-2746, see above. | f39 | 5 |
| 22 | ~~"Blurb" (now "What it is for, in one line") had no purpose; check in the next run.~~ Done in PANT-2746, see above. | f44 | 5 |
| 23 | ~~The quick tunnel's missing uptime promise worries those who rely on their number; say what to move to when it matters.~~ Done in PANT-2746, see above. | f46 | 5 |

The other 215 findings were each reported by four personas or fewer; they are in `docs/research/persona-sim/first/findings.json`.

## Limits

- **The panel is simulated.** It shows how the screens read to one model playing thirty roles. It is not evidence of how real people behave, and real user testing is out of scope (s11-persona-sim).
- One model played everyone and grouped the notes. Another model might find other words hard, and grouping by a model is not exact: two runs can split or merge findings differently.
- Personas almost always write a note. A fix therefore often moves the note to the next difficulty rather than removing it (f03); the rerun table counts any note on the same screen that the matcher calls the same problem.
- The runner presses Back one step at a time, as the operator UI does (PANT-2744); it cannot jump to a step. The terminal has no Back: a person there leaves and runs the setup again.
- The browser screens are rendered from `wizard.next` as text the way the operator UI draws them; layout, colour and focus are not seen. Ariadne (s11-ariadne-judge) judges the screens themselves.
- Apply is a stand-in: nothing was created, no number bought, no key checked.

## Cost

Five live runs were made on `gemini-3.5-flash`: a three-persona trial (64 calls, 66652 tokens), a first full run that showed the runner looping on two screens (1134 calls, 1095140 tokens, discarded), the first run above, a first rerun that showed the matcher counting notes from other screens (746 calls, 718822 tokens, discarded) and the rerun above. Together about 3.4 million tokens in 3,559 calls; at flash-class prices, about two to four US dollars. The adapter reports tokens, not prices, so the price is an estimate.

## Browser review and installer rerun (PANT-3452, 25 December 2026)

The original 18 people behind f04, f14, f29, f58, f77, f114, f116 and f117 read the new review cards on gemini-3.5-flash, twice: once with a downloaded folder and a double-click launcher (380 calls, 364185 tokens), once with one pasted line that ends in the browser (433 calls, 417492 tokens). Browser participants saw the review cards instead of the CLI transcript. This is a simulated reading of the instructions, not an installation on each OS.

| Finding | Launcher | One pasted line | Why it stays open after reading the notes |
|---|---:|---:|---|
| f04 | 14 | 13 | Terminal and, on Windows, Ubuntu still deter people. Six call it a blocker; at least three of those are on Windows and one is on a tablet. |
| f14 | 2 | 1 | People still look for whether it will charge them. |
| f29 | 0 | 5 | They see that keys are still needed on the next screen and expect more work. |
| f58 | 0 | 0 | |
| f77 | 0 | 0 | |
| f114 | 1 | 1 | p06 still cannot find a browser voice test in the review. |
| f116 | 0 | 0 | |
| f117 | 0 | 3 | The same outstanding keys as f29. |

The counts move by several people between runs of the same text, so small differences mean little. The one pasted line was kept: it does no worse, it needs no GitHub download, and an unsigned launcher is stopped by macOS. No wording removes f04 for somebody who will not open a terminal or has only a tablet; that takes a signed installer or Cardea run for them.

The second run also showed one person choosing a model on their own computer and then Google, because Google carried the "(recommended)" mark. The mark is gone in that case.

## The clearer last page (PANT-3458, 25 December 2026)

The same 18 people went through the setup again on gemini-3.5-flash with the one pasted line and the new review: what pressing Create does, where the chosen model really runs, each key once with a plain name, and one "Connect these next" card (371 calls, 354450 tokens).

| Finding | Before | After | State |
|---|---:|---:|---|
| f04 | 13 | 8 | Open. Windows and tablet users still stop at the install; seven call it a blocker. |
| f14 | 1 | 1 | Open. One person stopped because Twilio itself wants a payment card. |
| f29 | 5 | 0 | Fixed. Four people still paused at the number of keys, and all went on. |
| f58 | 0 | 0 | Fixed. |
| f77 | 0 | 0 | Fixed. |
| f114 | 1 | 0 | Open. p06 still looked for a voice test on the review, although its first line now names it. |
| f116 | 0 | 0 | Fixed. |
| f117 | 3 | 0 | Fixed. |

On the review, four notes were blockers before and none after, and all 18 pressed Create. Blocking notes on all screens went from 34 to 11. Counts move by a few people between runs of the same text.

What people still wrote on the review comes from earlier screens. Ten people said the model runs on their own computer and then chose an online one, because they meant Cardea and not the model. About half expected to connect the phone and the calendar before Create. PANT-3459 takes both up.

## One question about the model (PANT-3459, 25 December 2026)

The same 18 people again on gemini-3.5-flash, with the single model question and its prices (365 calls, 354573 tokens).

| Finding | Before | After | State |
|---|---:|---:|---|
| f04 | 8 | 7 | Open. Terminal and Ubuntu, as before. |
| f14 | 1 | 0 | Open. One person did not press Create because the clinic owner has to agree to about $4.51 a month. |
| f29, f58, f77, f116 | 0 | 0 | Fixed. |
| f114 | 0 | 0 | Open. p06 still wanted a button for the voice test on the review. |
| f117 | 0 | 8 | Still fixed. The matching model filed "a key is still needed" under it. None of the eight says there is no way to enter the key; they pause at having to get one, and all eight pressed Create. |

The model question does what it was changed for. Ten people had said "on your own computer" and then picked an online model; now three chose their own computer and meant it, and one person (p28) got an online model while wanting it on the studio's server.

16 of 18 pressed Create. The other two are the clinic above and p05, whose office lets no client audio leave the building: setup offers only OpenAI for speech. p05 pressed Back twelve times there, which is 21 of the 33 blocking notes of this run (11 in the run before). PANT-3460 adds speech on your own computer.

Six people were puzzled by a box for a key they could not use yet. The real page shows a note with nothing to type into; the simulator called it a box, and now calls it a note.

## Speech on your own computer (PANT-3460, 25 December 2026)

p05, p06 and p14, the three who chose a model on their own computer, went through the setup again with PANT-3460 (72 calls, 66887 tokens). None of the eight findings was reported and no note was a blocker. All three pressed Create.

p05, whose office lets no client audio leave the building, had pressed Back twelve times at the speech provider and refused to press Create. Now local speech is suggested, p05 went straight on and created the receptionist (confidence 3 before, 8 now). p05 still had trouble in one place: a model server on another computer in the office must use https, and a common local server offers only http. That rule is kept.

## From the website to the setup page (PANT-3698, 28 December 2026)

This is a simulation. Simulated people are kinder than real ones: they read every word, they do not get called away, and they do not give up because of a slow download. If they stop, real people will stop sooner.

The 15 people behind f04 went from the website to the setup page, on gemini-3.5-flash. Each one first says which computer they use, then reads what the real site shows for it (the cards and steps from `site/index.html`), and then, if they go on, what that computer shows next: for a Mac, the six steps of an unsigned app; for Windows and Linux, the Ubuntu window, the one pasted line and the lines the real `scripts/install` prints. Nobody types anything into a real computer. `../cardea-ops/scripts/research/persona-sim/newcomer.mjs` builds the screens from the shipped files, and `../cardea-ops/test/research/newcomer-check.test.ts` fails when the screens and the files drift apart. Run it with `node scripts/research/persona-sim/run.mjs --journey site --finding f04 --allowed 1 --provider google --model gemini-3.5-flash`.

The simulation shows the stricter case wherever it had to guess:

- the Mac warning reads "Apple could not verify ... is free of malware" with only Done and Move to Trash, as macOS 15 shows it, and the Mac asks for the login password at Open Anyway;
- Windows asks permission (the blue administrator prompt) to add Ubuntu and may ask for a restart; Ubuntu asks for a new user name and password the first time;
- no browser opens by itself from the Ubuntu window, so the person copies the setup address.

macOS and Windows dialogs could not be photographed on the Linux machine that ran this, so the pictures are of the website and the setup page: `newcomer-check/pictures/site-top.png`, `site-install-mac.png`, `site-install-windows-linux.png` (Windows and Linux see the same card first) and `demo-setup-page.png` (the setup page, from the demo).

**Result: nobody reached the setup page. f04 stays open.** The rule was at most 1 of 15 stopped. The run is `docs/research/persona-sim/newcomer-check/journey.json`, with each person's run in `runs/` and every note in `notes.json`; the register's f04 names it, and `npm run release:gate` prints what it found.

| Run | Stopped | Windows | Mac | Linux | Tablet | Calls | Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|
| Site as it was (`newcomer-check/before-wording/`) | 15 of 15 | 7 | 6 | 1 | 1 | 36 | 29782 |
| Site after the wording fix (`newcomer-check/`) | 15 of 15 | 9 | 4 | 1 | 1 | 33 | 30409 |

The model chooses each person's computer from the persona card, so two people (p12, p28) picked a Mac in one run and Windows in the other.

Where they stopped in the second run:

| Person | Computer | Stopped at | Why, in their words (shortened) |
|---|---|---|---|
| p01 | Windows | the website | Ubuntu from the store and commands in a terminal; also, the laptop is closed at night. |
| p02 | Windows | the website | Does not know how to install Ubuntu or use a terminal. |
| p04 | Windows | the website | Does not know Ubuntu, terminal or curl; expected a download button like the Mac's. |
| p05 | Linux | the installer's lines | Node downloaded from nodejs.org without asking first; the office allows no outgoing request it did not approve. |
| p07 | tablet | the website | A tablet is not enough. |
| p08 | Mac | the Mac warning | Only Done or Move to Trash. |
| p11 | Mac | the website | Being told to go past a malware warning in System Settings sounds unsafe. |
| p12 | Windows | the website | Ubuntu and a terminal feel too technical and risky. |
| p13 | Windows | the website | Expected a setup file. |
| p18 | Mac | the Mac warning | Only Done or Move to Trash; does not know how to go past it. |
| p19 | Mac | the website | Not comfortable ignoring a security warning. |
| p20 | Windows | the website | Expected a regular download button. |
| p23 | Windows | the website | Not sure installing Ubuntu is allowed on the work computer. |
| p26 | Windows | the website | Expected a normal Windows download; no time to learn Ubuntu. |
| p28 | Windows | the website | Expected an installer, not a Linux environment. |

What the wording fix changed. In the first run five Mac users stopped at the warning, because the site had not said what it would look like and the dialog has no open button. The site now says what the warning reads, that you press Done and then Open Anyway in System Settings, and that the Mac asks for your login password (it had said no administrator password is asked). Two Mac users still stop at the warning and two stop earlier, at the site's description of it: knowing beforehand does not make going past a malware warning feel safe. The site also now says what Ubuntu asks, that the line is the only thing you type, that Node comes from nodejs.org and Cardea from its GitHub releases, and to copy the address if no browser opens. That did not move anyone on Windows.

What would fix f04, neither of which wording can do:

- **A signed and notarized Mac app.** It needs an Apple Developer Program membership, which is paid. This is the operator's decision.
- **A Windows installer that needs no Ubuntu and no terminal.** That is its own story.

p05 (Node from nodejs.org) is separate: an office that approves every outgoing request needs the download named before it happens, or a package that brings Node with it. p07 has only a tablet, which no installer fixes.

## The cost of a number and the voice test, on today's setup pages (PANT-3715, 28 December 2026)

**These are simulated people.** Each person is a persona card (`scripts/research/persona-sim/personas.json`) played by a language model (Google gemini-3.5-flash), not a real user. The 11 people are those of f14 (fear of unexpected charges on the number and carrier screens: p02, p04, p05, p12, p14, p18, p19, p20, p23, p26) and of f114 (no browser voice test in the review: p06), as in `first/findings.json`. Both findings were last judged on setup screens that no longer exist.

How it ran. A browser (headless Chromium, `apps/operator-ui/e2e/setup-pages.e2e.ts`) walked the real setup against a fake server: start, company (the demo company), receptionist, Talk (approvals, the made receptionist, a voice call in the browser), Connect, the phone company and its keys, the numbers with their prices, and the confirmation that comes before Buy. It pressed Choose but never Buy: nothing was bought. It saved each page as a picture and as its text, twice (`setup-pages-check/pages-1/` and `pages-2/`; the texts of the two walks are the same). Each person was shown the page texts in order (`scripts/research/persona-sim/setup-pages.mjs`), said on each page whether they would go on, and, if they reached the end, what one number costs a month and a minute and where they would talk to the receptionist by voice. Someone who stops is counted as stopped, as not able to say the price and as not having found the voice test.

| Run | Pages | Stopped | Could not say the price | Did not find the voice test | Calls | Tokens |
|---|---|---:|---:|---:|---:|---:|
| Before the fixes (`setup-pages-check/before-fixes/run-1/`) | before-fixes/pages-1 | 11 of 11 | 11 | 11 | 82 | 76999 |
| Run 1 after the fixes (`setup-pages-check/run-1/`) | pages-1 | 11 of 11 | 11 | 11 | 81 | 80052 |
| Run 2 after the fixes (`setup-pages-check/run-2/`) | pages-2 | 11 of 11 | 11 | 11 | 85 | 84463 |

What the first run found, and what was fixed (the pages, then the run again):

- The number step already showed the monthly price beside each number and asked to confirm before Buy. It now also shows the price a minute beside each number and says "Nothing is bought until you press Buy." (`apps/operator-ui/src/screens/ChooseNumber.tsx`; test `apps/operator-ui/test/screens/choose-number.test.tsx`).
- p02 stopped at Connect, thinking "Get a phone number" spends money. Connect now says looking is free, each number shows its price, and nothing is bought until Buy (`ConnectPlace.tsx`, `NUMBER_FIRST`).
- Connect and the finished page now link back to the voice talk ("Talk to it again by voice"; test `apps/operator-ui/test/setup/first-five.test.tsx`).
- Most people stopped at the phone company step over its accounts and keys. It now says that making the account and typing its keys buys nothing, that only Buy spends money, and, for someone with no account yet, that the receptionist works without a number and they can talk to it by voice now (`PhoneLine.tsx`; test `apps/operator-ui/test/screens/phone-line.test.tsx`).
- Five people refused the demo bicycle shop's facts as if they were their own. This is how the simulation is shown, not how the page works, so the simulation now says on every page after the company page that the walk-through used the demo company. Two people still stopped over it (p04 in both runs, p23 in run 1).

Where they stopped after the fixes, in their words (shortened):

| Person | Finding | Run 1 | Run 2 | Why |
|---|---|---|---|---|
| p02 | f14 | phone company | phone company | Both companies charge for the number and minutes; must ask the clinic owner before opening accounts that cost money. |
| p04 | f14 | Talk approvals | Talk approvals | Saw the demo bicycle shop instead of their own workshop. |
| p05 | f14 | Talk approvals | Talk approvals | Voice goes to OpenAI; needs nothing to leave the office. |
| p06 | f114 | the made receptionist | the made receptionist | Found the voice talk, but voice input goes to OpenAI; runs only local models. |
| p12 | f14 | phone company | the made receptionist | Unclear whether Deepgram keeps callers' speech (run 1); voice goes to OpenAI (run 2). |
| p14 | f14 | phone company | phone company | Wants a completely free option for a charity; both cost money a month and a minute. |
| p18 | f14 | phone company | phone company | No Plivo or Deepgram account, does not know an Auth ID or key. |
| p19 | f14 | phone company | phone company | Expected to type an existing number, not to open developer accounts. |
| p20 | f14 | phone company | phone company | No Plivo or Deepgram account yet. |
| p23 | f14 | company | phone company | The demo bicycle shop (run 1); not sure they may sign up for billing without the boss (run 2). |
| p26 | f14 | phone company | phone company | Does not know what the Auth ID, token or Deepgram key are; wanted no new accounts. |

**Result: f14 and f114 stay open.** The rule was nobody stopped in both runs and, for f114, everybody found the voice test. In both runs every person stopped, and nobody reached the numbers and their prices. The verdicts are `setup-pages-check/f14.json` (20 of 20 stopped over two runs) and `f114.json` (2 of 2); the register names them and `npm run release:gate` prints them. `accepted` was not touched.

Why the fixes did not move anyone, and what would:

- **f14 is no longer about unexpected charges.** People who stopped at the phone company read the price there (Plivo about $0.50 a month and $0.0055 a minute, plus Deepgram) and quoted it back. They stopped because the price exists at all (p14 wants it free, p02 and p23 must ask who pays) or because they need accounts and keys at two outside companies (p18, p19, p20, p26). Wording cannot remove either. What could: a carrier that needs one account rather than two (Twilio is the one-account choice today, and it costs more), a way to get the number later from someone who has the account, or a way to use a number the person already has.
- **f114: p06 found the voice test.** Both runs reached the made receptionist with "Call Ada" on it. p06 stopped because talking by voice sends the audio to OpenAI and p06 runs only local models; p05 and p12 stopped for the same reason. A browser voice test that listens and speaks on the person's own computer (local speech, as PANT-3460 describes) would answer it. That is its own story.
- The demo company note helped some people (fewer stopped over it), but p04 still stopped. A real person types their own company, so this stop is more about the simulation than the page.

Cost: 248 model calls and 241514 tokens over the three runs.
