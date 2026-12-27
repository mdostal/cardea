# Grill record: cardea-s29-screeners-live

**Draft under review:** `.pHive/epics/cardea-s29-screeners-live/docs/design-discussion.md`
**Research brief:** `.pHive/epics/cardea-s29-screeners-live/docs/research-brief.md`
**round_number:** 1
**unresolved_count:** 25
**Generated:** 2026-12-27T11:35:00-06:00

Code paths are relative to `apps/receptionist/src/` unless they start with `apps/`, `docs/` or `.pHive/`. Everything was read, nothing was run. "Inferred" marks a conclusion the code does not settle by itself.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 14 findings
- Unresolved tensions: 5 findings
- Convention violations: 3 findings
- Posture mismatches: 1 finding

By rank: 9 high, 15 medium, 1 low.

## Vocabulary mismatches

- **V1 (low)**: "greeting" already means something else in a persona.
  - Draft location: line 26 ("Greetings"), line 27 ("a list of greeting lines").
  - Reference: `character/format.ts:160` (a manner note), printed to the model as `Greeting style:` in `screening/rules-text.ts:698`; the spoken line is `calls.opening_line` (`settings/service.ts:1471`).
  - Why this matters: the model gets a style note for a line it does not write, beside a greeting code has already spoken. It may greet a second time, and the judge takes 35 points for each repeated opening (`calls/judge-facts.ts:304`).
  - Question for planner: what are the new lines called in storage, operations and on the page, and does `Greeting style:` stay in the prompt once greetings are picked by code?

- **V2 (medium)**: "organisation" would mean two things in one menu.
  - Draft location: line 38 ("The company menu lists the installs on this machine").
  - Reference: `apps/operator-ui/src/app/Switcher.tsx:89` groups receptionists of one install by brand name, and its note at line 17 sends a company that must stay apart to another install.
  - Why this matters: two companies in the same menu can be either one database or two. The operator cannot see which choice is walled.
  - Question for planner: do brand groups inside an install stay in the menu, and how does it show which entries share knowledge and which do not?

## Hidden assumptions

- **H1 (high)**: the draft assumes the tunnel comes up whenever the service does.
  - Draft location: line 49.
  - Evidence: `phone/start-hook.ts:232-241` makes one start attempt, logs a warning and returns; nothing tries again until the service restarts. The attempt lasts 30 seconds (`tunnel/cloudflared.ts:24`). The unit waits for `network-online.target` (`where/service.ts:93-94`), but the user service manager on this machine has no such unit, so the wait does nothing.
  - Why this matters: after a reboot with slow Wi-Fi the service is up, the page works, and no call arrives all day. Backoff only covers a tunnel that ran once and then exited (`tunnel/cloudflared.ts:180-203`).
  - Question for planner: what retries the first start, and what tells the operator that no call can arrive?

- **H2 (high)**: the draft assumes an address change heals itself.
  - Draft location: line 49; line 46 puts C, D and E after going live.
  - Evidence: every service start gets a new address (`docs/first-receptionist.md:154`). Each number is bound once; on an error it is only marked unbound (`phone/start-hook.ts:150-169`). There is no retry and no periodic check. The Plivo request itself times out after 12 seconds (`adapters/numbers/plivo/adapter.ts`, `request`).
  - Why this matters: one failed request leaves the number on a dead address until the next restart. This machine has an hourly update timer, and each later release of C, D or E restarts the service. The update waits for live calls, but calls that ring during the restart are lost.
  - Question for planner: is the address made stable (`own_url`) before going live, or are releases frozen during the day and the binding retried and checked from outside?

- **H3 (high)**: "a fallback at the phone company is needed" has no story, and a missed call is invisible.
  - Draft location: line 49; absent from sections 3 and F.
  - Evidence: `bind` sends Plivo an answer URL and an optional hangup URL, no fallback URL (`adapters/numbers/plivo/adapter.ts:235-237`). Push kinds have no missed-call kind (`contracts/push.ts`). A call that never reached this machine has no record here. A failed forward pushes only when a message was taken (`push/notify.ts`, `onEvent`), so a caller who hangs up at "could not take your call" causes no push. A busy answer (`adapters/channel/phone-plivo/adapter.ts:478`, `:529`) creates no call either.
  - Why this matters: the operator loses real callers and learns of it from them.
  - Question for planner: which exact fallback ships before the number is given out, who configures it, and how does the operator hear about each of the four misses (machine down, busy, hung up, forward failed)?

- **H4 (high)**: "put through to the operator's phone" is not what happens once a device takes notifications.
  - Draft location: lines 9 and 44.
  - Evidence: when a subscribed browser session reaches the receptionist, a forward decided by the model becomes a device handover (`takeover/host-wrapper.ts:134-151`, `push/service.ts:92-96`). `push.handover` is on by default (`settings/schema.ts:959`). After 20 seconds (`settings/schema.ts:323`) it takes a message; it does not ring the phone. This applies to carrier speech and Gemini Live (`operatorSpeech: true`), not LiveKit.
  - Why this matters: turning on notifications to learn about calls silently stops the phone from ringing.
  - Question for planner: which of the two is wanted, and does the run sheet test it with the operator's real devices subscribed?

- **H5 (high)**: the recording notice does not come after the greeting on a phone call, and on Plivo a recorded line answers nobody.
  - Draft location: line 32 ("comes after the greeting as it does today").
  - Evidence: `recording/host.ts:120-124` and `adapters/channel/phone-twilio/twiml.ts:46` say it before the greeting; only meetings say it after (`meetings/behaviour/lines.ts:66-73`). On Plivo, any announcement makes the call busy (`adapters/channel/phone-plivo/adapter.ts:523`).
  - Why this matters: setting recording to audio on either role would make every call busy, with a working page.
  - Question for planner: is the run sheet checking that recording is not audio on the answering role, and is the order in the draft to be corrected or changed in code?

- **H6 (high)**: the draft treats the Plivo path as a rehearsal, but nothing on it has met a real call.
  - Draft location: line 15 ("That is a rehearsal, not a build").
  - Evidence: `docs/live-checks.yaml:284-295` (`plivo-callbacks`) is `not_run`; callback names come from documentation only. After a failed dial, the code reconnects the caller for a message (`adapters/channel/phone-plivo/adapter.ts:456-476`), while `docs/phone.md:81` says a failed Plivo dial ends the call. For Plivo, `reached` is `DialStatus === 'completed'` alone, without checking the key press (`:440-443`; the `accepted` check covers only the other carriers).
  - Why this matters: inferred: if Plivo reports `completed` when voicemail answers and nobody presses 1, the caller is cut off with no message and the call is recorded as put through.
  - Question for planner: do tonight's calls include answered, declined, unanswered, switched off and voicemail, from a phone that is not the forward target, and what is the plan if one fails tonight?

- **H7 (high)**: "kept beside the assistant pick" has no row to sit beside in most cases.
  - Draft location: line 32.
  - Evidence: `assistant_picks` is written only for a mixed role with a contact (`assistants/store.ts:535-542`, `:579-582`). A role with one assistant, a line that names one, or a line narrowed to one (`:565-571`) writes nothing. An open pick closes only when a call record carries an assistant (`calls/sqlite-store.ts:245-252`); one never recorded stays open for 6 hours (`assistants/store.ts:498`).
  - Why this matters: without a stored pick, the caller hears one line (`phone/wiring.ts:57`), while the transcript and the model get another (`core/receptionist-runtime.ts:943`). Carrier speech on Plivo and Twilio read it twice. Gemini Live and LiveKit speak the second read, though the first still runs. A withheld number gets a new contact per call (`adapters/channel/phone-twilio/handlers.ts:170`), so it is stable within a call and never has a last line.
  - Question for planner: what key and lifetime does a greeting pick have for unmixed roles, unrecorded calls, two calls at once from one number, and withheld numbers?

- **H8 (medium)**: `settings.screening(contact)` is read by more than greetings, often with no contact.
  - Draft location: line 17 ("the one place both reads pass through").
  - Evidence: forward targets (`phone/wiring.ts:55`), handover lines (`takeover/live-handover.ts:51-55`) and closing lines (`takeover/service.ts:469`, `:516`) call it without a contact. The voice lookup (`core/receptionist-runtime.ts:1312`) and the failed-forward line (`phone/stored.ts:253`) call it with one. The caller already mid-call after a failed forward hears `forwardFailedLine`, never a greeting.
  - Why this matters: a pick made "where the setup is worn" also happens on these reads. It can use up a line, change "last heard" or give a fresh draw in the same call.
  - Question for planner: is the pick a separate step for a starting call, and which reads must never make or change one?

- **H9 (medium)**: "Same for meetings" is a different code path.
  - Draft location: line 32 ("Same for meetings").
  - Evidence: a meeting takes `settings.opening_line` directly (`core/meetings-live.ts:664`, `:985`), and its policy replaces the greeting (`core/receptionist-runtime.ts:1209-1215`). The line is said again to later joiners (`meetings/behaviour/lines.ts:62-73`). Its follow-up question is dropped only when the line contains a question mark (`:95`). A meeting never picks an assistant during the call (`core/receptionist-runtime.ts:421-424`). The previews also read the single line (`operations/ops/character-voice.ts:235`, `apps/operator-ui/src/screens/Characters.tsx:341`).
  - Why this matters: a random joke would repeat or change for each joiner, and the preview would show a line nobody hears.
  - Question for planner: where is a meeting's pick stored, what do later joiners hear, and is this out of tonight's scope?

- **H10 (medium)**: two assistants may answer with one voice.
  - Draft location: line 4 ("sounding like themselves").
  - Evidence: per-caller voice exists for carrier speech (`core/main.ts:1784-1788`). With Gemini Live, the voice is set once when the channel is wired, from the role's own installed character (`phone/stored.ts:206-215`). With no `tts` set, the carrier's own voice speaks the greeting (`docs/phone.md`, "Who speaks a Plivo call").
  - Why this matters: on a mixed role the second assistant could give its name in the first one's voice.
  - Question for planner: which voice runtime and speech provider does the live number use, and is the voice of both assistants checked on the phone, not only on the page?

- **H11 (medium)**: a rollback silently blanks the character.
  - Draft location: line 24 (new fields), line 54 (updater).
  - Evidence: `CharacterPersonaSchema` is strict (`character/format.ts:145`), and an invalid package reads as no character at all (`character/library.ts:138-139`). `personalityOf` returns `{}` for JSON it does not know (`assistants/store.ts:82-86`).
  - Why this matters: if the release is rolled back tomorrow after the character was brought in again, the assistant loses its look, manner and voice with no error. If greetings go into the personality JSON, its typed tone and bio go too.
  - Question for planner: how does the previous release read a package with the new fields, and what is the rollback step?

- **H12 (medium)**: the draft does not say which part of the prompt the new manner rules join.
  - Draft location: line 24 ("one 'Character' section below the fixed rules").
  - Evidence: safety runs are keyed on `fixedRulesText` (`safety/model-runs.ts:101-115`), and any change to the fixed text needs a version bump (`screening/rules-text.ts:15-16`). The operator block is not in that hash. Nothing caps the block's total size; each field has its own cap. The text is sent every turn against a 250,000-unit call budget (`docs/phone.md`, "Turn limits and model cost"). I found no prompt-cache setting in the LLM adapters and no scan of persona text beyond control characters, length and the `automated_line` check.
  - Why this matters: in the fixed text, the ledger's runs are out of date and a paid rerun is due. In the operator block, "no jokes with somebody upset" has no safety run behind it.
  - Question for planner: fixed text with a bump and rerun, or operator block with its own test, and what is the cap on the whole Character section?

- **H13 (medium)**: ticks on action items can be lost.
  - Draft location: line 35 ("an action gains an id, a done mark and a day it is due").
  - Evidence: notes are one JSON value. The comparison job reads them, waits for a remote source and a model, then writes the whole value back (`core/compare-notes.ts:71`, `:128-159`). Notes already stored have no ids, summary or decisions.
  - Why this matters: a tick made in between disappears, and older items have nothing to tick.
  - Question for planner: do ticks live in their own table, and what do old notes show?

- **H14 (medium)**: the greeting a person last heard is new data about them.
  - Draft location: line 32 ("avoids what this caller heard last").
  - Evidence: `assistant_picks` is keyed by contact, and nothing in `data-handling/` deletes from it today.
  - Question for planner: do erasure and retention cover the greeting pick, and the existing assistant pick with it?

## Unresolved tensions

- **U1 (high)**: A and B are placed ahead of going live, but going live does not need them.
  - Draft location: line 46 ("A, B, F tonight"); line 58 (one full check at a time).
  - Tension: a new persona format, prompt text, storage, importer, operations and page work must merge and release tonight before the first real call, while the untested parts are the carrier, tunnel, forward and voicemail. An operator-written greeting with `{name}` and `{answers_for}` (`screening/config.ts:163`), a typed tone and a 300-character bio already exist.
  - Question for planner: can F run first on the current release, with A and B switched on only when four real calls have passed?

- **U2 (high)**: F never lets the character assistant onto the screener role.
  - Draft location: line 44 (the run sheet), line 61 ("split evenly").
  - Tension: brief line 34 says that assistant may not answer the screener role. A mix picks only among allowed assistants, and a number answers for one role. "Split evenly" also needs a stored mix.
  - Why this matters: every item in F can be done and all calls would still be answered by one assistant.
  - Question for planner: which role owns the number, and where in F are the allow list, the mix weights and their approval?

- **U3 (medium)**: "the assistant's own tone still wins" against "all of the character's personality".
  - Draft location: line 24.
  - Tension: `assistants/wear.ts:25-29` still replaces the character's `tone` and `bio` whole. The typed one-word bio (brief line 33) keeps hiding whatever stays in `bio`. New trait fields can also contradict a typed tone, with nothing in the prompt saying which wins. The "Bring in again" button of line 24 also exists already, as "Refresh from Flayr" (`apps/operator-ui/src/screens/FlayrCharacters.tsx:146`), and it asks for approval.
  - Question for planner: is the one-word bio cleared as a step in F, and what does the prompt say when the typed tone and the traits disagree?

- **U4 (medium)**: greetings belong to the assistant, while the first question belongs to the role.
  - Draft location: lines 27-32, and line 63 (question 3).
  - Tension: a team role offers help and does not ask who is there (`screening/config.ts:184-187`). The character assistant holds the team role and outside roles (brief line 34). Line 32 keeps the role's written line until the operator switches; line 63 defaults to replacing it. The draft does not say what a mixed role does when only one assistant has a list, or when every hello is switched off. It also sets no combined limit for the three parts: one line is capped at 300 characters today (`screening/config.ts:33`), and the judge takes points off an opening over 10 seconds (`calls/judge-facts.ts:304`).
  - Question for planner: which of role and assistant decides the question part, and what is said when the list is empty, off or present on only one side of a mix, and how long may the whole greeting be?

- **U5 (medium)**: parts of the request are missing or moved past the deadline without saying so.
  - Draft location: line 7, line 32, line 46.
  - Tension: brief line 6 wants each part of a greeting switchable; only `extra` has a switch as a whole. It also wants a set for both assistants, but the second one wears no character (brief line 34), so "Suggest some" has only its typed manner to work from, and no story writes its set. Brief line 11 wants both calendars connected; Google comes after tonight.
  - Question for planner: which of these are cut for tomorrow, and does the operator's report say so in plain words?

## Convention violations

- **C1 (medium)**: other writers than old clients drop unknown assistant fields.
  - Draft location: line 53.
  - Convention: `assistants.set` replaces the whole row (`operations/ops/assistants.ts:274-284`).
  - Evidence: Customize rebuilds the row from a fixed draft (`apps/operator-ui/src/customize/draft.ts:48-57`). "Wear this" rebuilds it from a fixed list (`apps/operator-ui/src/screens/Characters.tsx:86-104`, `:348`). Setup by talking sends only name, manner and voice (`setup-chat/create.ts:283-288`), which would drop the character too. The CLI, API and MCP send what they are given. An approval asked for before the update also applies its old field list.
  - Question for planner: are greetings stored apart with their own operation, or does an absent field now mean "keep", and which test covers each of these writers?

- **C2 (medium)**: approvals are named once and not mapped to the changes.
  - Draft location: line 58.
  - Convention: D41, D110 and D27. `calls.opening_line` is protected (`settings/protected.ts:48`), as are `assistants.set` and a character refresh on a worn character.
  - Why this matters: a change to what callers hear could get through as an ordinary write, or each switch on each line could ask again. New operations (greetings, suggest, ticks, just take notes, add an organisation) also need the CLI, API and MCP or a written exclusion, or the parity test fails.
  - Question for planner: for each new operation, what is its class, scope and surface, and is a whole greeting list approved as one change?

- **C3 (medium)**: a real company is named in a committed document.
  - Draft location: line 64.
  - Convention: `CLAUDE.md`, "Core stays generic"; `.pHive/CONTEXT.md`, "Nothing personal in git".
  - Why this matters: this repository is meant to be public, and the name is already in a commit on this branch. No remote branch held that commit when this was written.
  - Question for planner: will the name be replaced with a placeholder and taken out of the local commit before the branch is pushed?

## Posture mismatches

- **P1 (medium)**: the organisation menu makes one install know about another.
  - Draft location: line 38 ("lists the installs on this machine ... already signed in").
  - Posture reference: D58, "Two installs share nothing".
  - Evidence: sign-in is per origin, in browser storage and with no cookie (`apps/operator-ui/src/api/session.ts:39`), so two ports do not share a token, and the content policy (`control/ui/static.ts:21-22`) does not stop a plain link. "Already signed in" holds only at a loopback address, for a browser running as the same account (`control/ui/this-computer.ts`). On a phone, through the operator address, or with `CARDEA_UI_SIGN_IN=code`, a code is needed. The service, its restart and the updater all use fixed names (`where/service.ts:12`, `where/self-restart.ts:24-29`).
  - Why this matters: a session limited to some receptionists in one company could learn the names and addresses of the others, or create an install.
  - Question for planner: where is the list of installs kept, who may read or add to it, and is it an explicit exception to D58 recorded as a decision?

## Notes

**Can two assistants screen real calls tomorrow in the order given?** Not dependably. The order spends tonight on A and B, and leaves H1 to H7 and U2 to be found by callers.

**Smallest set that would do it, from what is in the code today:**

1. The screener role allows both assistants, with a stored mix and its approval.
2. The number is bound to that role, with recording not set to audio.
3. The forward target is set, and phone or device is chosen on purpose (H4).
4. The greeting uses the existing opening line with `{name}` and `{answers_for}`; the one-word bio is replaced by up to 300 typed characters.
5. A stable public address, or a frozen service with no release or update during the day.
6. A fallback at the phone company that does not depend on this machine.
7. Real calls tonight from a second phone: answered, declined, unanswered, voicemail and a withheld number, plus one after a service restart.
8. The machine kept awake. The repository has no sleep inhibitor, and the sleep block seen today belongs to another program that holds it only while agents work.

A, B, C, D and E can follow without changing any of these.

## Out of scope (this pass)

No code was run, no live install was opened and no call was placed. Plivo's real `DialStatus` for a voicemail that never presses 1 is not known from the code.
