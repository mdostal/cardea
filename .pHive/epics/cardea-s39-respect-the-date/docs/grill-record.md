# Grill Record — cardea-s39-respect-the-date

**Source draft:** `.pHive/epics/cardea-s39-respect-the-date/docs/design-discussion.md`
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 12
**Generated:** 2026-12-29T16:13:00-06:00

Code read at `fd5124571` (worktree `plans`), paths below `apps/receptionist/src/` unless they start elsewhere. Read only: nothing was run. Findings are in order of weight inside each category.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 5 findings
- Unresolved tensions: 5 findings
- Convention violations: 1 finding
- Posture mismatches: clean

Order of weight over all categories: H1, H2, T1, H3, T2, T3, H4, T4, V1, T5, C1, H5.

## Vocabulary mismatches

- **V1** — The table and its own examples name different days, and "the holidays" and "the operator's time zone" have no single meaning.
  - Draft location: lines 13, 25-26, 30-33, 36, 97
  - Evidence: January 5th is a Monday in 2026 and a Tuesday in 2027. The draft is dated 29 December 2026, so by line 31 "after the holidays" is Monday, January 11th 2027, while lines 13 and 36 say "the week of January 5th" and "Monday, January 5th". The same words said in June or November resolve to the same January. Moving weekends to Monday knows no public holidays; no holiday calendar turned up in `policy/`, `settings/` or `screening/`. There are at least three zones: the receptionist's `booking.time_zone`, falling back to the machine's (`settings/schema.ts:793`, `:1309`), the policy's own (`policy/schema.ts:127`), and the install's brief zone (`brief/daily.ts:67`). The wait belongs to the install, the zones mostly to a receptionist.
  - Why this matters: the spoken day is a promise. Here the example and the rule differ by a week, and two receptionists may release the same wait at different midnights.
  - Question for planner: which day does each example give for a call on 29 December 2026, whose clock ends an install-wide wait, and what does "the holidays" mean outside December?

## Hidden assumptions

- **H1** — Draft assumes that everything Cardea prepares also leaves through Cardea, so that one check just before sending can hold it.
  - Draft location: lines 7-8 ("nothing goes to that person before the date"), 45, 53
  - Evidence: a first message or follow-up is prepared as a draft and may be sent elsewhere. In `draft_only` it is `by_hand` (`dispatch/service.ts:197-214`); a Gmail draft lies in the operator's mailbox and is sent there (`replies/service.ts:147-163`); IMAP drafts cannot be sent by Cardea at all (`:146`); LinkedIn is always copied by hand (`dispatch/drivers.ts:55-75`). Cardea learns of the send afterwards (`dispatch/service.ts:221-249`). The paths that Cardea does send have no common point: Gmail `api.send` (`adapters/channel/gmail/channel.ts:335`), `instance.deliver` for held replies (`core/main.ts:1121-1127`), the carrier dial (`core/main.ts:1093-1111`), the link sender (`booking/session.ts:786`), and calendar writes where Google itself mails the guests (`adapters/calendar/google/secondary-calendar.ts:516-545`).
  - Why this matters: a draft made on Monday, before the person says "after the holidays" on Tuesday, stays ready in the mailbox and can go out on Wednesday with no check. The test in line 53 can only cover ways out that are code.
  - Question for planner: what does "nothing goes" promise for drafts that already exist outside Cardea, and where exactly is "just before it leaves" on each path?

- **H2** — Draft assumes that code can always say the confirming sentence, and that the model says nothing of the kind itself.
  - Draft location: lines 38-41, 13
  - Evidence: on a live voice the model speaks its own words. Cardea's gate releases its audio as the guarded transcript covers it (`adapters/voice-runtime/gemini-live/gate.ts:1-9`), and in `cut` mode a finding cuts only after some was heard. A line from code arrives only as the result of a function call the model chose to make (`gemini-live/session.ts:750-776`), and is spoken by the separate TTS voice (`session.ts:12-13`). If the model just says "sure, I'll remind them in January" and makes no call, nothing is stored. A hosted phone agent is further away: during the call it can ask three fixed questions only, and Cardea reads the transcript after the end (`phone-agent/questions.ts:1-3`, `phone-agent/ended.ts:1-6`).
  - Why this matters: "the model never says that a reminder is set" is a prompt rule on exactly the lines callers use most. The failure is a promise with nothing behind it, the case this section exists to prevent.
  - Question for planner: on each voice runtime, the hosted agent included, what stops or detects a promise the model made itself, and what happens on a runtime where nothing can?

- **H3** — Draft assumes that an address a person "used" is an address they hold.
  - Draft location: lines 62-65
  - Evidence: a phone caller is `carrier_attested` only with a checked signature and a passed full attestation; everything else is `claimed` (`adapters/channel/phone-twilio/handlers.ts:157-180`). SIP and the hosted agent are always `claimed` (`adapters/channel/phone-sip/calls.ts:155`, `phone-agent/ended.ts:4-5`). Mail is `claimed` as well (`adapters/channel/gmail/channel.ts:486`), with SPF, DKIM and DMARC results read separately (`gmail/mail.ts:106-129`). The draft separates only "used" from "somebody only claims", not attested from unattested.
  - Why this matters: read strictly, "claimed" excludes all mail and many real calls, and the feature holds almost nothing. Read loosely, a stranger showing somebody else's number or From address can hold back outreach to that person for up to 13 months, on every receptionist.
  - Question for planner: which assurance levels create a hold on each channel, and what does the person hear when theirs does not?

- **H4** — Draft assumes that the outreach engine can keep a held person in place.
  - Draft location: lines 51, 53-54
  - Evidence: item states are queued, drafted, sent, replied, closed, skipped, cancelled; none is "waiting for a day" (`dispatch/types.ts:49-53`), and `skipped` is final. A refusal ends the item (`dispatch/service.ts:216-220`, `:263-269`). The refusal check runs for a first message only, never for a follow-up (`:263`). Somebody who answers "after the holidays" to an outreach mail becomes `replied` and loses the due follow-up (`:150-160`); from then on they are refused elsewhere as `already_active` (`:188-192`). Held drafts expire after `replies.expire_days` (`replies/store.ts:102`, `:301-308`), and an expired or dropped draft makes the item `skipped`. An outreach call has a fixed text and the keys 1, 2 and 9, so nobody can name a day on it (`dispatch/calls.ts:36-41`).
  - Why this matters: "keeps their place and waits" has no meaning in today's engine, and the most likely source of the sentence, a reply to outreach, takes the person off the list before any gate is asked.
  - Question for planner: what state is a person in from the hold until the operator's yes, for each state they could be in when they say it, and what does the pipeline product read meanwhile?

- **H5** — Draft assumes that the reminder reaches the operator on the day.
  - Draft location: lines 18-20, 72
  - Evidence: the daily brief is off until a destination is set (`brief/daily.ts:3`), and outside text is in it only when the protected `include_text` is on (`:14-16`), so "what they said" is normally absent. Push kinds are a fixed list without a reminder (`contracts/push.ts:6-16`), need a subscribed device and a per-receptionist switch (`push/notify.ts:72-75`), while the reminder belongs to the install. The operator's own zone may differ from the zone that fixed the day (V1).
  - Why this matters: the person has been told it is noted. If the operator does not open Home, the day passes in silence, and nothing says what an overdue reminder does or whether outreach stays held for good.
  - Question for planner: what happens to a reminder, and to the hold behind it, when the day passes and nobody looks?

## Unresolved tensions

- **T1** — The kind is fixed per way out, but one way out carries several kinds.
  - Draft location: lines 45-51 ("A list in code names each way out and what kind it is")
  - Evidence: `dispatch` carries cold outreach and also the mail asking a caller for a one-pager after their own call (`core/call-one-pager.ts:1-9`, `dispatch/one-pager.ts:1-5`), which can leave by itself once drafted (`core/main.ts:1576`). `replies.approve` sends answers and dispatch first messages through the same function (`replies/service.ts:316-341`). A calendar write is a guest's own booking, or a meeting the operator made themselves with `booking.create`, or a move by the operator (`booking/service.ts:4-7`), and Google mails the guests in every case (`secondary-calendar.ts:140`). A receptionist joining a meeting with that person before the day, and an operator's outgoing line in a taken-over thread, are in no row.
  - Why this matters: a test that every way out is in the list passes while the wrong kind goes out. The caller who said "after the holidays" and gave an address for the one-pager is either mailed the same minute or denied what they agreed to.
  - Question for planner: what decides the kind of one particular message, and who vouches for it when the same function sends both?

- **T2** — Storing the wait and sending are in different places, and the draft names no order between them.
  - Draft location: lines 40-41, 45, 61
  - Evidence: the wait belongs to the install (`install/memory.db` in the brief), while dispatch items, held replies and outreach marks are in each receptionist's own file (`replies/service.ts:224-231`, `dispatch/service.ts:179-194`). Existing claims are atomic inside one file only (`dispatch/service.ts:284-294`, `:365-382`). `dialOne` commits "sent" and then dials (`:380-385`); its approval authorises calls at once (`operations/ops/dispatch.ts:8`). A mail approval claims first and sends later (`replies/service.ts:257-261`). An outgoing call already ringing, or a second receptionist working its list in the same minute, can pass a check made a moment earlier.
  - Why this matters: the promise is spoken as soon as it is stored; a call or mail from another receptionist can arrive seconds after it. If the install file cannot be read, the draft does not say whether sending stops or goes on.
  - Question for planner: what is guaranteed to a person from the moment they hear the sentence, across two files and calls already placed, and does the gate fail closed or open?

- **T3** — One warm answer at once, against channels that hold every answer for a yes.
  - Draft location: lines 7, 17, 38-41
  - Evidence: draft-only and approve-before-send are the ordinary modes for mail, and even auto-screen drafts its replies until a kind is promoted (D88, `docs/deep-dive/02-decisions-and-open-questions.md:162`; `replies/trust.ts:36-51`). The answer "I have noted that for ..." may therefore be edited, sent days later, dropped, or expire unsent (`replies/store.ts:301-308`). Before the approval the person has been promised nothing, yet the wait already holds. After an approval that comes late the sentence may name a day already near or past.
  - Why this matters: the page would show "what was promised" for a promise nobody received, and a dropped draft leaves a silent hold with no answer at all.
  - Question for planner: when does the wait begin on a channel where the answer needs a yes, and what becomes of it when that answer is edited, dropped or expires?

- **T4** — Erasing the wait against keeping a promise and a stop.
  - Draft location: lines 56-57, 72-75
  - Evidence: erasing a person deletes messages, bookings, calls and knowledge (`data-handling/person.ts:328-408`), and the install memory (`data-handling/erase.ts:110`). Neither file names dispatch items, held replies or outreach marks; a dispatch item holds the address and name (`dispatch/service.ts:306`). So today the outreach entry survives the erasure while the wait would not. "A stop always wins" rests on `opted_out`, which is an outcome in one receptionist's file (`dispatch/service.ts:182-187`), recorded by key 9 or by a person (`dispatch/calls.ts:41`, `service.ts:544`), not heard in a conversation.
  - Why this matters: asking to be forgotten would make a person contactable again sooner. The page's warning needs to know who was erased, which is what erasure removes. And an install-wide wait is replaced by a stop that holds at one receptionist only.
  - Question for planner: what may be remembered about an erased person so they are not contacted, and where does a spoken "never contact me" live today for all receptionists?

- **T5** — One wait for all receptionists, against receptionists that share nothing about callers and a switch that is off.
  - Draft location: lines 61-63, 69-70, 96
  - Evidence: `callers.shared_memory` can be off; then a link between two addresses "means nothing elsewhere" (`knowledge/contact-links.ts:9-11`), and recall is limited to the receptionist's own lines (`calls/host.ts:38-40`). Links come only from the operator or pairing (`contact-links.ts:17`), and mail cannot pair itself (`gmail/channel.ts:486`), so a person who calls and is on a mail list is two people by default. The reminder shows words, channel and promise to whoever sees the page; D10 as amended by D58 shares by level (`02-decisions-and-open-questions.md:21`, `:108`).
  - Why this matters: the main case, "said on the phone, held in mail outreach", does not hold unless somebody linked them first, while the sentence the person hears has no such limit. With shared memory off, a hold at another receptionist reveals that the person talked to this one.
  - Question for planner: does the wait cross when `callers.shared_memory` is off, and what may the person be told when their other addresses are unknown?

## Convention violations

- **C1** — A new switch and new behaviour in the rules, without the protected class, the fixed rules or a decision number.
  - Draft location: lines 40-41, 67-70, 56
  - Evidence: settings that change the fixed rules text, or what a caller hears, are protected and need a person's confirmation (`settings/protected.ts:1-8`, `:122-129`; D41 at `02-decisions-and-open-questions.md:74`). The draft puts this switch "in its rules" and does not say which class it has, nor whether "the operator may send anyway" and changing or dropping a wait are open to API and MCP clients. An agent there could drop a wait and then approve a send. The meeting rules also say never to give "a date or a commitment that is not in the operator's own settings" (`screening/rules-text.ts:207`), and first-cut step 4 is meetings. D87 defines the outcomes a pipeline reads (`:160`); `asked_to_wait` with a day adds a fact about a person to it. No decision number is proposed.
  - Why this matters: the override of a promise is the operation an agent misled by planted text would want, and the new sentence contradicts a rule already in the prompt.
  - Question for planner: which of set, change, drop, send anyway and switch off need a person, and which existing rules and decisions does this amend?

## Posture mismatches

Clean.
