---
epic: cardea-s13-inbound-desk
round_number: 1
unresolved_count: 47
source_draft: .pHive/epics/cardea-s13-inbound-desk/docs/plan.md
base: origin/dev d790f071 (worktree branch pant-2936-inbound-desk-plan, decisions diff uncommitted)
generated: 2026-12-17
---

# Grill record: cardea-s13-inbound-desk, round 1

The pass read the draft against `.pHive/CONTEXT.md`, the decisions (D1 to D80, and D86 to D88 as written in the uncommitted diff of `docs/deep-dive/02-decisions-and-open-questions.md`), the code on `dev`, the channel, booking, screening, events, takeover, adapters and control-surface docs, the operator's calendar rules file (input data only; nothing from it is quoted here beyond key names), and GigRadar's MCP tool sources.

Every finding is open. Per the grill loop, the planner does not close a finding by editing the plan alone: each one closes with a test, or with an operator decision recorded in the decisions file.

Summary: 9 vocabulary, 14 hidden assumptions, 12 tensions, 8 conventions, 4 posture. Severity: 11 blockers, 28 should-fix, 8 notes.

Paths below are relative to the worktree root unless they start with `/pantheon`. `src/` means `apps/receptionist/src/`.

## 1. Vocabulary mismatches

**G1. "Contact level" means three different things.** (blocker)
- Finding: The plan keys booking links on a "contact level" with the values `outsiders`, `clients` and `insiders` (S13.5). In the code a contact's level is a knowledge level id from the install catalogue (`public`, `role`, `receptionist`, `private`, which the operator renames under D58). It is stored in `contact_levels.level` and set by `contacts.levels.set`. CONTEXT names a third set for booking tiers (`intro`/`15m-screen`, `30m-discovery`, `client`, `vip`). The operator's rules file uses a fourth key, `insiders_only`.
- Evidence: plan.md:25, plan.md:80; src/handover/store.ts:48-57; src/knowledge/catalogue.ts:25-28; src/operations/ops/handover.ts:317, :363; .pHive/CONTEXT.md:47; /pantheon/state/gigradar/today/CARDEA-PERSONAL-CALENDAR-RULES.md:61-64.
- Question: Is the booking tier a new per-contact attribute, a mapping from knowledge level to tier held in the imported policy, or a rename of the knowledge level? What is its one name (for example `booking_tier`), and which story migrates it? The leak guard cannot be specified until this is fixed.

**G2. "Autonomy" overlaps five existing switches and D3's rollout mode.** (blocker)
- Finding: The plan's per-channel `autonomy` (`observe-only`, `draft-only`, `approve-before-send`, `auto-screen`) sits on top of these, which are all still live:
  - `channels[].audience`: `operator_only` makes Gmail do nothing, and `guests` is the D41 "turn on responding" approval.
  - `replies_hold` / `replies.hold`, whose turn-off is protected.
  - `booking.mode`.
  - `level` (`basic`, `responding`).
  - `may_respond`.
  - CONTEXT's rollout mode `shadow`/`hold`/`active`, locked in D3.

  The plan's gap map lists these as "Autonomy" and asks for "one per-channel mode", but no story says whether they are replaced, migrated or layered.
- Evidence: plan.md:22, plan.md:75; src/settings/schema.ts:50, :161, :171-176, :179-180; src/settings/protected.ts:76-86; src/adapters/channel/gmail/channel.ts:90; docs/channels.md:31-43, :86; .pHive/CONTEXT.md:40; decisions:14 (D3).
- Question: Write the truth table of `autonomy` × `audience` × `replies_hold` × `booking.mode`. Does observe-only require `audience: operator_only` or `guests`? Is `autonomy` the D3 rollout mode under a new name (then say so and use one set of words), or a new axis? Which settings migration and `settings_version` change does it need?

**G3. The four routes are a parallel vocabulary to Verdict and Intent category.** (should-fix)
- Finding: The routes `quarantine_scam`, `rolodex_or_deflect`, `request_context_first` and `escalate_or_book` overlap the CONTEXT verdicts `ROLODEX_ONLY`, `CLARIFY`, `HOLD_FOR_REVIEW`, `DECLINE_OR_REDIRECT` and `APPROVE`/`FAST_TRACK`. The "closed enum" of the classification call is not named. CONTEXT already defines eight intent categories.
- Evidence: plan.md:40-43, plan.md:84; .pHive/CONTEXT.md:37-38.
- Question: Do the routes replace the verdicts (then update CONTEXT), or map onto them? Is the classifier's enum the eight intent categories, or a new one?

**G4. "Handoff" and "handover" name the same thing.** (should-fix)
- Finding: D86 and S13.10 introduce a "handoff", with the events `inbound.handed_off` and `inbound.handoff_mismatch`. Cardea already has `handover.in`, `handover.out` and `handover.show`, built for exactly "another product (gigradar) hands a person over and gets them back". The draft lists them only as "exists".
- Evidence: plan.md:25, :56, :70, :88; src/operations/ops/handover.ts:1-3, :29-34, :172, :224; src/handover/store.ts:9-13.
- Question: Is the D86 thread handoff a handover record (extended with a thread id and an owner), or a second mechanism? Pick one word for docs, events and operations.

**G5. `InboundMessage` does not exist; the frozen types are `InboundEvent`, `ThreadRef` and `ExternalAuthor`.** (should-fix)
- Finding: S13.1 grows an "`InboundMessage` v2" with subject, headers, `Authentication-Results`, account id and thread id. The contract already has `thread`. "Account id" per message implies one adapter instance serving several accounts, which the settings forbid (G10).
- Evidence: plan.md:20, plan.md:70; src/contracts/channel.ts:126-163; apps/receptionist/test/contracts/message-channel-frozen.test.ts:20-29.
- Question: Which frozen type changes? Is the new data a separate optional envelope?

**G6. "Policy" is already taken.** (note)
- Finding: `cardea policy import|show` and "the calendar policy" collide with the screening policy (`makePolicy` in `src/channels/host.ts`, `src/screening/policy.ts`), the response rules, pipeline stage 4 "policy and routing", and the guard reason `policy_violation`. The draft also invents a `policy.violation` event.
- Evidence: plan.md:63, plan.md:80; src/screening/policy.ts; src/events/types.ts:87; .pHive/CONTEXT.md:17, :33.
- Question: Rename the object and the CLI noun, for example `schedule` or `calendar_policy`, so an operation name says which policy it touches.

**G7. "Leak guard", "severity 1" and "reply kind" are undefined against existing terms.** (should-fix)
- Finding: D42's output guard already "checks every reply ... before anything reaches the transport". The leak guard is described as a separate check that also *replaces* text, while the output guard refuses. No event has "severity". The "reply kind" that earned trust counts (D88) is not defined; CONTEXT has allowlisted response templates (`approved_with_link`, `clarify_questions`, `received_pending_review`, `async_redirect`).
- Evidence: plan.md:80, plan.md:92; .pHive/CONTEXT.md:26, :49; decisions:76 (D42); decisions:160 (D88).
- Question: Is the leak guard a rule inside the output guard pipeline, so every outbound path inherits it? Is a breach refused, or rewritten? What is the closed list of reply kinds?

**G8. Adapter ids `plugin.gigradar` and `plugin.dealframe` fail the registry rule, and `rdap` names no capability.** (should-fix)
- Finding: The registry rejects a descriptor whose id does not start with `<capability>.`, so these must be `crm.gigradar` and `crm.dealframe`. Adding `crm`, and a capability for the domain lookup, changes the application capability list ("eleven", "sixteen") and the capability table in docs/adapters.md.
- Evidence: plan.md:84, :88-89; packages/conversation/src/capabilities/registry.ts:39; src/capabilities.ts:1-28; docs/adapters.md:14-23.
- Question: What are the capability ids (`crm`, and `vetting_lookup` or similar for RDAP), and does S13.1 own the list change and its doc and tests?

**G9. "Inbox" and the reserved `email` capability.** (note)
- Finding: A new "Inbox" page sits beside the existing Messages page (messages taken after a failed forward) and GigRadar's `list_inbox_mail`. The reserved `email` capability ("Sending and reading mail", no adapter) goes unused, while IMAP and future sending are planned as `channel.*`, and `LinkSender` still has no sender.
- Evidence: plan.md:18, plan.md:93; src/capabilities.ts:15; docs/adapters.md:23; apps/operator-ui/src/screens/Messages.tsx; docs/booking.md:47.
- Question: Does sending (and IMAP) belong to `email`, or is `email` retired? Pick a page name that does not collide with Messages.

## 2. Hidden assumptions

**G10. One receptionist cannot hold several Gmail accounts today.** (blocker)
- Finding: The plan's "Listener per receptionist and account" assumes one receptionist watches several operator inboxes; the operator's rules name three Google accounts. The settings allow one connection per adapter id ("connected twice; one connection per adapter") and at most eight channels. `GMAIL_GRANT` is a single receptionist-only secret name, and the cursor and seen keys are per address, but only one address is ever polled.
- Evidence: plan.md:37, plan.md:52; src/settings/schema.ts:165, :204-216; src/adapters/channel/gmail/settings.ts:7-8; src/adapters/channel/gmail/descriptor.ts:23-26; /pantheon/state/gigradar/today/CARDEA-PERSONAL-CALENDAR-RULES.md:41.
- Question: Is it one receptionist per inbox (and then how do three inboxes share one triage and one policy), or a multi-account channel entry (secret name per account, schema change, conformance)? Which story does it?

**G11. "Free/busy across all bound calendars" assumes a binding and a contract that do not exist.** (blocker)
- Finding:
  - `adapters` holds one choice per capability, so a receptionist has one calendar.
  - `CalendarReader` has only `list()`, which returns whole events with titles and descriptions; there is no free/busy call.
  - The Google booking adapter's free/busy deliberately reads only the receptionist's own secondary calendar, so one receptionist never blocks another.
  - Several calendars without double-booking is D57, which is BACKLOG and "planned as two epics".
- Evidence: plan.md:23, plan.md:81; src/settings/schema.ts:526; src/contracts/calendar.ts:115-118; src/adapters/calendar/google/secondary-calendar.ts:1-6; decisions:106 (D57).
- Question: Does S13.13 amend D57 (a recorded decision), or narrow S13.6 to "the booking provider's availability plus the one bound calendar"? Either way, state that event titles never leave the reader (CLAUDE.md: never leak private calendar titles) and add a test for it.

**G12. Tier links keyed on a spoofable From address.** (blocker)
- Finding: Gmail identity is `assurance: 'claimed'`, and D42 says assurance is set by the channel and never raised by content. If the tier comes from the contact level looked up by sender address, a forged From of a client or insider address earns the higher link: the operator's own "severity-1" case.
- Evidence: src/adapters/channel/gmail/channel.ts:126; plan.md:80, :84; .pHive/CONTEXT.md:25; decisions:76 (D42).
- Question: Does any tier above outsiders require a DMARC-aligned pass from the receiving server (a new assurance value set only by the adapter), falling back to outsiders otherwise? Add an S13.13 fixture with a spoofed From of a client.

**G13. `Authentication-Results` can be forged and is often absent.** (should-fix)
- Finding: With `gmail.readonly` and `format=full` the headers do arrive (`threads/<id>?format=full`). But only the header stamped by the receiving server (its authserv-id) can be trusted; a sender can add its own "dkim=pass" lines below it. Mail forwarded between the operator's own accounts fails SPF and DMARC unless ARC is read. IMAP servers vary, and the DM bridge has none.
- Evidence: src/adapters/channel/gmail/api.ts:104-108; plan.md:20, :84; /pantheon/state/gigradar/today/CARDEA-PERSONAL-CALENDAR-RULES.md:41.
- Question: Which authserv-id does each adapter trust? Does "absent" or "unreadable" mean `unknown` (never a scam signal)? Is forwarded mail handled?

**G14. Gmail `candidate()` hides exactly the threads this desk needs.** (should-fix)
- Finding: A thread with any SENT, DRAFT, SPAM or TRASH message is skipped. On the operator's own inbox, every thread the operator has answered becomes invisible from then on, a thread GigRadar replied to (SENT) cannot be handed over, and the scams Gmail already filed as spam never reach vetting.
- Evidence: src/adapters/channel/gmail/mail.ts:54-58; docs/channels.md:84; plan.md:75, :88.
- Question: Which of these filters change under observe-only and for handed-over threads? Is mail Gmail filed as spam in or out of the quarantine?

**G15. No channel can send, so approve-before-send and auto-send are empty.** (blocker)
- Finding: Gmail's `deliver` throws, `repliesHold` is forced true, and only `drafts.create` writes. The docs say "turning off the general hold setting never enables Gmail sending" and that generic approve, edit and drop are unavailable for Gmail. LinkedIn is paste and copy. "Out of scope" excludes sending by default, yet S13.9 grants auto-send and no story builds a send path. Note also that `gmail.compose` already permits `drafts.send`.
- Evidence: src/adapters/channel/gmail/descriptor.ts:56-68; src/adapters/channel/gmail/api.ts:32; src/adapters/channel/gmail/settings.ts:46; docs/channels.md:82, :86; plan.md:75, :92, :100.
- Question: Which story adds sending, through which capability (G9), behind which D41 approval and re-grant? Until then, what do `approve-before-send` and `auto-screen` mean on Gmail and on LinkedIn paste? Should those modes be hidden?

**G16. Earned-trust counting cannot see edits on Gmail.** (should-fix)
- Finding: Cardea only learns whether a draft was sent: `reconcile()` looks for a SENT message with the same In-Reply-To. It cannot tell "approved as is" from "edited, then sent", and LinkedIn depends on a manual `linkedin.mark_sent`. The threshold of "clean approvals" has no number.
- Evidence: src/adapters/channel/gmail/channel.ts:33-45; plan.md:92; decisions:62 (D56: a behaviour that could go either way is a setting with a stated default).
- Question: Define a clean approval per channel (for example a body diff of the sent message against the draft), and make the threshold a setting with a default.

**G17. The GigRadar MCP tools the plan names do not exist, and the ones that do can send mail.** (blocker)
- Finding: GigRadar's MCP has no scam-incident tool, no touchpoint tool and no thread-ownership tool. `list_inbox_mail` returns mail-sweep outcomes and leads, not threads. Its scheduling writes `review_scheduling_requests` and `approve_scheduling_reply` are `WRITE_OPEN_WORLD` and send through GigRadar's own Gmail send grant, outside Cardea's D41 and D88. "Write scheduling answers" could therefore send mail with no terminal approval.
- Evidence: plan.md:84, plan.md:88; /pantheon/code/gigradar/src/mcp/tools/scheduling.ts:14-70 (`WRITE_OPEN_WORLD` at :32 and :42); /pantheon/code/gigradar/src/mcp/tools/gigs.ts:444-456; /pantheon/code/gigradar/docs/mcp-setup.md:24-37.
- Question: List the exact GigRadar tools `crm.gigradar` may call, as an allowlist in code that refuses open-world and send tools. Name the GigRadar tickets (scam incidents, touchpoints, thread ownership) that S13.10 and S13.13 depend on.

**G18. Stdio MCP to GigRadar should reuse the `memory.mcp` client.** (note)
- Finding: Cardea already has an MCP stdio client: the SDK is imported in one file, the process starts without a shell, and its environment comes only from named secrets. GigRadar itself marks email-derived fields as untrusted. The draft does not say the crm adapter reuses this client, or that every string it returns is wrapped as untrusted before it reaches the cheatsheet or the router.
- Evidence: src/adapters/memory/mcp/client.ts; docs/adapters.md:510-512; /pantheon/code/gigradar/src/mcp/tools/gigs.ts:449; plan.md:88.
- Question: Add both to S13.10, with a test that a crm string cannot reach the rules or the classifier as an instruction.

**G19. DealFrame: an invented API, and a webhook that cannot reach the operator listener.** (should-fix)
- Finding: The fixture server "speaks the shapes we expect" for an unpublished API, so the contract will churn when the real one lands. An external CRM cannot post webhooks to the operator listener (local by default). Only `/public/v1/intake/*` and `/webhooks/v1/calcom` cross the edge.
- Evidence: plan.md:89; .pHive/CONTEXT.md:119; docs/control-surfaces.md:352 (route inventory).
- Question: Defer S13.11 until the API is published, poll instead of using webhooks, or add a public webhook route (a public-route decision with its own tests)?

**G20. RDAP lookups.** (should-fix)
- Finding: RDAP sends each sender domain to outside registries, which is egress the "What leaves the machine" section must list. Many ccTLDs have no RDAP, and the age of a free-mail domain is meaningless. CONTEXT requires that a failed check degrade to hold, never to a silent drop.
- Evidence: plan.md:84; docs/channels.md:167-172; .pHive/CONTEXT.md:35, :118.
- Question: What is the capability id (G8)? Is a "none" adapter the default? What does the wizard disclose? Does a timeout or missing RDAP give `unknown`, never a scam signal?

**G21. Time zones: where the counterparty's zone comes from, DST, and a duplicate setting.** (should-fix)
- Finding: Labelling "the counterparty's" zone needs a source. The Date header offset is a weak hint; a zone named in a signature or body is untrusted. `booking/format.ts` already distinguishes a known from an unknown caller zone. Central and Gulf time drift by an hour with US DST, so the Dubai fixture needs a pinned clock on both sides of a DST change. `booking.time_zone` already exists as a protected key, beside the new policy time zone.
- Evidence: plan.md:81, plan.md:96; src/booking/format.ts:21-27; src/settings/schema.ts:446; src/settings/protected.ts:56.
- Question: What is the precedence of zone sources (and is a claimed zone ever used to unlock a block)? Does the policy zone replace `booking.time_zone`? Add fixtures in CST and in CDT.

**G22. Bubble-ups and the daily report have no delivery path.** (should-fix)
- Finding: Notices go only to `operator_only` channels whose adapter can notify; "channels that answer guests never get notices". They carry no caller text unless the protected `notices.include_summary` is on. Nothing in the service runs a daily job.
- Evidence: plan.md:92; docs/channels.md:96-117; src/channels/kind.ts:45-52.
- Question: Where does a bubble-up land when the operator has only Gmail connected (the browser notifications in `apps/operator-ui/src/notify/`)? What text may a bubble-up about a quarantined known contact carry? What triggers the daily report, and is it an operation?

**G23. `inbound.*` events do not fit the event envelope.** (blocker)
- Finding:
  - Every event needs `sessionId` and `channel`, and channel and message events "are only emitted for sessions the bus saw start".
  - Events are drained into `call_events` when a session ends.
  - `data` may hold only ids, enums and numbers.

  An observe-only inbound message has no session. `policy.violation`, a "gap event" and "severity" are used in the draft but are not in S13.1's event list. S13.1 freezes these types, so this must be settled first.
- Evidence: src/events/types.ts:1-10, :320-329; docs/events.md:110, :127; plan.md:21, :70, :75, :80.
- Question: Is each inbound message a session, or is there a second, non-session stream with its own store and retention? Add `policy.violation`, the cursor gap and the handoff mismatch to S13.1 with their `data`/`untrusted` split.

## 3. Unresolved tensions

**G24. D54 against D86: who owns a thread, where that is stored, and what happens in the gap.** (blocker)
- Finding: Today "leave it to the other tool" is per person (`outreach.mark`). Removing a mark is approval-required, and the mark is checked before a turn and before a draft. D86 says a thread belongs to exactly one product. The draft does not say:
  - where ownership is stored, or which side is the authority;
  - what happens between GigRadar's reply and the handoff (GigRadar's own auto-send rules may still fire);
  - what happens when GigRadar is unreachable;
  - how ownership works with no crm adapter at all (D9, D87).
- Evidence: plan.md:56, plan.md:88; decisions:100 (D54), :156 (D86); src/operations/ops/outreach.ts:41-58; src/adapters/channel/gmail/channel.ts:50; docs/channels.md:45-51; /pantheon/code/gigradar/src/mcp/tools/scheduling.ts:55-60.
- Question: Is a GigRadar-owned thread a `stayOut` answer (fail closed when GigRadar does not answer)? Does a handoff need the terminal approval that `outreach.unmark` needs today? Is ownership per thread or per person?

**G25. D41 and D88 grants need a protected-key shape, and they touch D61.** (should-fix)
- Finding:
  - A per-receptionist, per-route, per-reply-kind auto-send grant needs a protected key pattern. The protected registry is a static map, apart from the `replies.hold.<channel>` pattern.
  - "Under auto-screen it ... files on its own" means crm writes driven by untrusted mail. For example, a message claiming an offer could set a GigRadar application stage.
  - Booking has its own D61 ladder. An auto-sent slot proposal while `booking.mode` is `hold` is not covered.
- Evidence: src/settings/protected.ts:21-86; plan.md:75, :92; decisions:114 (D61), :160 (D88).
- Question: What is the key grammar for grants? Are crm writes under auto-screen limited to facts the operator confirmed? Can auto-send cover a booking reply while booking is on hold?

**G26. Walls (D10, D58) against one inbox watched by several receptionists.** (should-fix)
- Finding: Two receptionists of one install (the first roster runs two) could link the same operator inbox and race to draft in one thread. Contact levels live in each receptionist's own file, while D58 moves to one contact identity per install. A tier that differs between receptionists would leak through the more generous one.
- Evidence: plan.md:52; decisions:108 (D58), :112 (D60); src/operations/ops/handover.ts:21-22 (`openReceptionistFile`).
- Question: Is "one inbox, one receptionist" enforced, and where? Is the contact's tier per install or per receptionist?

**G27. Static tier booking URLs against D6, D7 and the locked "single-use booking access".** (blocker)
- Finding: S13.5 sends a fixed booking link per tier. Locked item 8 says public visitors get no reusable raw Cal.com URLs. D7 says the static tier URLs are replaced by signed invite tokens. The existing flow sends a one-use private link (`send_link`), only in `book` mode. Separately, a tier link to an event type lets the guest pick any free time, not the 2-3 discrete segments just proposed.
- Evidence: plan.md:80, :85, :96; decisions:12, :17-18 (D6, D7); docs/booking.md:36-47.
- Question: Does this epic amend D7 (a recorded decision), or mint one-use links per tier event type? How do proposed slots and a link coexist?

**G28. A quarantine that never replies, against D54, D62 and "never a silent drop".** (should-fix)
- Finding: D54 keeps a suspicious pitch in conversation, and the pitch controller enforces D62 with its own limits. The router has no seller route and no stated precedence over the pitch controller. CONTEXT says a failed check degrades to hold, never to a silent drop. D3 allows automation only once the false-positive rate is zero. An unknown sender wrongly quarantined is never answered and never surfaced; bubble-ups cover only known contacts.
- Evidence: plan.md:40, :84, :92; decisions:100 (D54), :116 (D62), :14 (D3); src/screening/pitch.ts:1-8; .pHive/CONTEXT.md:118.
- Question: Which runs first, the pitch controller or the router? Is the quarantine reviewable (counted in the daily report, released by an operation) so a false positive is not a silent drop? What false-positive measure gates turning it on?

**G29. Context-first asks against D62's "only the operator's words".** (should-fix)
- Finding: D62 covers the seller standing offer. S13.8 says asks are "built from operator-written lines (D62)", but it does not say whether the model fills a template or writes freely. An ask about compensation invites figures back, and the number check in `pitch.ts` covers pitches only.
- Evidence: plan.md:85; decisions:116 (D62); src/screening/pitch.ts:22-26.
- Question: Which settings hold the ask lines, and are they protected like `sellers.standing_offer`? Does the "no figure the operator did not write" check apply to every route's drafts?

**G30. Leak-guard coverage of crm pushes.** (should-fix)
- Finding: The guard is defined against the recipient's level, which a crm push does not have. Pushing signals, red flags or scam incidents to an external CRM sends internal vetting data to a third party (CLAUDE.md: internal vetting scores never leak). "Replaced" means the guard rewrites the text, where D42 refuses.
- Evidence: plan.md:80, :84; CLAUDE.md (strict trust boundary); decisions:76 (D42).
- Question: What fields may a crm push carry, per adapter, as an allowlist? Are red flags ever pushed to an external CRM, and does the wizard say so?

**G31. The message contract change ripples to every adapter and needs its own decision.** (should-fix)
- Finding: The contract is frozen (C4.95), and "a change is a decision". The version moves only "when an adapter written against the old one would no longer fit". Adding mail-only fields (subject, headers, auth results, account id) to the contract that Slack, Telegram, Discord, A2A and chat-sdk are built on, and bumping to 2, claims that those adapters break. D86-D88 do not cover it, and S13.1's acceptance makes one story touch every adapter.
- Evidence: src/contracts/channel.ts:120-126; apps/receptionist/test/contracts/message-channel-frozen.test.ts:1-3, :33; plan.md:70-71.
- Question: Can this be an optional envelope with no version bump? If it is a bump, which decision records it, and what does each adapter do?

**G32. Turning booking on for text channels changes every text channel.** (should-fix)
- Finding: The runner starts every text session as `message_only`, so `host.ts` builds no booking session. Changing that affects Slack, Telegram, Discord and A2A as well, and their rules hash. docs/booking.md:3 already says booking "works on calls and in text channels", which is a doc bug on dev. Links still have no sender.
- Evidence: src/channels/text/runner.ts:398-402; src/channels/host.ts:257; docs/booking.md:3, :47; plan.md:23, :81.
- Question: Is booking on a text channel a per-channel setting (default off outside mail and DM)? Is the doc fixed in this epic?

**G33. Losing mail in the cursor gap is a silent drop.** (should-fix)
- Finding: "A 404 cursor resumes from the newest message and records a gap event instead of rescanning": every message in the gap is never seen.
- Evidence: plan.md:75; src/adapters/channel/gmail/channel.ts:98; .pHive/CONTEXT.md:118.
- Question: Bubble the gap up with a count and time range, or run a bounded rescan that respects the seen marks?

**G34. Releasing from quarantine is a widening action.** (note)
- Finding: One-click "release from quarantine" in the UI sends a possibly hostile message on to drafting. The analogous `outreach.unmark` is approval-required.
- Evidence: plan.md:93; src/operations/ops/outreach.ts:47-58.
- Question: What is the class of `quarantine.release`: confirmed, or approval-required?

**G35. Booking through a screener call with another receptionist.** (note)
- Finding: The fallback "a screener call at least N days out" books a call between the counterparty and a different receptionist of the same install. Nothing in booking supports booking another receptionist's time, and the input names a receptionist persona that must not enter the repo.
- Evidence: plan.md:81; /pantheon/state/gigradar/today/CARDEA-PERSONAL-CALENDAR-RULES.md:20, :75; decisions:112 (D60: persona names live in the install).
- Question: Is this fallback an offer line only (no booking), or a cross-receptionist booking within D58's wall?

## 4. Convention violations

**G36. D27 parity: the new operations are not listed.** (should-fix)
- Finding: The plan names only `policy import|show`, plus "every action is an operation" in S13.12. Missing, with class, scopes and surfaces:
  - autonomy set (protected upward);
  - trust promote (approval-required) and demote;
  - inbound list and show;
  - quarantine list and release;
  - the daily report;
  - crm sync and stakeholder fetch;
  - outreach sequence request (approval-required);
  - handoff in and out;
  - the DM-bridge signing key (terminal only, a written exclusion with both reasons).

  UI actions also need entries in the browser operation list. `--file <path>` over API or MCP means the server reads a path the client names; control-surfaces refuses `_FILE` paths from a browser.
- Evidence: plan.md:63, :80, :93; docs/control-surfaces.md:3, :97-99, :374-391; src/operations/exclusions.ts; src/control/ui/browser-operations.ts:101.
- Question: Add an operations table to the plan, mapping each to its story, with exclusions written out. Does `policy.import` take the document inline on API and MCP?

**G37. D16-D19, D45 and D75: no wizard story.** (should-fix)
- Finding: D86 says inboxes are linked "in the wizard". No story adds wizard steps for:
  - linking operator inboxes (with D64's "the model provider reads this mail" notice);
  - IMAP credentials;
  - the DM bridge;
  - RDAP;
  - the crm adapters (beyond "preview");
  - importing the policy.

  D16 makes easy setup part of every capability.
- Evidence: plan.md:56, :65-96; decisions:29-32 (D16-D19), :82 (D45), :120 (D64), :142 (D75).
- Question: Which story owns each wizard step, and where in the D75 opening choices does the inbound desk sit?

**G38. Acceptance criteria are missing for 12 of 13 stories.** (blocker)
- Finding: Only S13.1 has Given/When/Then. S13.2 to S13.13 have none. The rule that a behaviour counts as working only when a scripted test proves it end to end is met by one final fixture run (S13.13) that depends on every other story. No story can be reviewed or gated on its own.
- Evidence: plan.md:69-96.
- Question: Give each story Given/When/Then lines, each proved by a named scripted test on fakes in its own PR (for example the cursor gap, observe-only making no draft, a spoofed From getting the outsider link, the morning block never offered, a crm open-world tool refused).

**G39. Several stories are too big for one PR.** (should-fix)
- Finding:
  - S13.1 bundles the crm contract, a fake adapter and conformance suite, the message contract change across all adapters, the `inbound.*` events, the verdict and route types, and the policy schema with its example. It is also marked "(with this plan)", which mixes the plan ticket PANT-2936 with code.
  - S13.2 bundles poll timing, observe-only listening, the cursor gap, headers, and the autonomy setting with its protection and migration.
  - S13.7 bundles four signals, a new lookup capability, a classifier, the router, the quarantine store and the crm report.
- Evidence: plan.md:67, :70, :75, :84.
- Question: Split them (for example S13.1a crm contract, S13.1b message envelope, S13.1c events and route types, S13.1d policy schema). Does the plan PR carry only docs and decisions?

**G40. Order and dependencies are understated.** (should-fix)
- Finding:
  - Group C depends on B: S13.8 uses S13.6's slots.
  - Group C also depends on D: S13.8 uses the crm stakeholder map, and S13.7 reports scam incidents to the crm.
  - S13.12 shows slots and the cheatsheet, so it needs B and D, not only "A and C".
  - S13.13 needs the Rolodex connector (PANT-2879..2884; D81 is reserved and not yet written) and the GigRadar-side tickets (G17).
  - S13.9 is numbered inside E after S13.8, which reads out of order.
- Evidence: plan.md:9, :67, :84-85, :92-96; decisions:154 (D81 reserved).
- Question: Draw the dependency graph with the external tickets on it. Does S13.13 wait for the Rolodex connector, or prove the local contacts graph only?

**G41. Reuse brief.** (note)
- Finding: The IMAP client library, the RDAP client and the reuse of the MCP client are reuse choices under D29 and D33, and should be recorded in the reuse brief.
- Evidence: plan.md:76, :84, :88; .pHive/epics/cardea-s0-foundation/docs/reuse-brief.md; decisions:50, :58 (D29, D33).
- Question: Which libraries, and does each story update the brief?

**G42. Fixture realism against "nothing personal in git", and the plan's own status line.** (note)
- Finding: The S13.13 scenarios mirror the operator's real threads closely (the Dubai founder, the fractional CTO DM). "Northbridge Partners" may be a real firm's name. The plan already says "grilled once (see grill-record.md)" and D86-D88 are marked LOCKED before this grill ran.
- Evidence: plan.md:3, :63, :96; .pHive/CONTEXT.md:116; decisions diff (D86-D88 at :156-160).
- Question: Use plainly fictional names (`*.example`) and generic places. Change the status line, and confirm the operator approved the D86-D88 wording as written.

**G43. No GitHub Actions, one PR per ticket.** (note)
- Finding: The plan keeps both rules (plan.md:67). It needs to say that S13.13's script runs inside `scripts/verify` with no network: the RDAP, GigRadar and DealFrame fakes only, with a test that the real adapters are not reached.
- Evidence: plan.md:67, :96; CLAUDE.md (D44).
- Question: Add a no-network assertion to S13.13.

## 5. Posture mismatches

**G44. Standalone first (D9) is not proved.** (should-fix)
- Finding: S13.13's fixtures need the GigRadar, DealFrame and Rolodex fakes. No criterion proves the desk with no crm adapter and no Rolodex, which D87 requires ("Cardea runs with no crm adapter at all"). The quarantine "reports to the crm" and the cheatsheet uses the stakeholder map, with no stated fallback.
- Evidence: plan.md:84-85, :96; decisions:20 (D9), :158 (D87).
- Question: Add a fixture run with `crm` unset and no Rolodex. State where scam incidents and the cheatsheet history come from then.

**G45. Observe-only on a personal inbox sends all of its mail to the model provider and stores it.** (should-fix)
- Finding: Vetting runs a classification call on every inbound message, including family and medical mail. D64 requires the wizard to say that the model provider reads the mail; D59 governs what is kept. Observe-only is presented as harmless, but it is the widest read the product has.
- Evidence: plan.md:75, :84; decisions:110 (D59), :120 (D64); /pantheon/state/gigradar/today/CARDEA-PERSONAL-CALENDAR-RULES.md:11-13.
- Question: Does observe-only classify with the model, or only with code rules? Is a label or sender filter required before linking a personal inbox? What is the retention of observed mail?

**G46. Untrusted data entering through the crm adapters and the bridge must not raise trust.** (should-fix)
- Finding: Any local process can post to the DM bridge. GigRadar data comes from mail, and DealFrame data comes from a third party. If the crm or the bridge can set a contact's level or tier ("client in DealFrame", so the clients link), another product becomes an injection path around D42 and G12.
- Evidence: plan.md:77, :85, :88; .pHive/CONTEXT.md:25; decisions:74 (D41: outside text is data).
- Question: Is a contact's level or tier set only by the operator (`contacts.levels.set`) and never by crm or bridge data? Is bridge identity always `claimed` and tagged with its posting tool?

**G47. One adapter per capability, against two crm plugins at once.** (should-fix)
- Finding: `adapters` holds one choice per capability. S13.13 pushes to both the GigRadar and DealFrame fakes in one run, and the overview shows both under one `crm` box. Either `crm` becomes the first multi-adapter capability (a settings and wizard change), or one receptionist picks one.
- Evidence: src/settings/schema.ts:526; plan.md:48, :96.
- Question: Is `crm` a list capability? If so, which story changes the settings schema, `adapters.*` operations and the wizard? If not, change the S13.13 fixture.
