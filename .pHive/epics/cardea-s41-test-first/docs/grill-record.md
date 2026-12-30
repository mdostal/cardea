# Grill Record — cardea-s41-test-first

**Source draft:** .pHive/epics/cardea-s41-test-first/docs/design-discussion.md
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** present
**round_number:** 1
**unresolved_count:** 12
**Generated:** 2026-12-29T22:45:59Z

Read from the code only; nothing was run. Paths are below `apps/receptionist/src/` unless they start elsewhere. "Draft" is the source draft, "s35" is `.pHive/epics/cardea-s35-own-machines/docs/design-discussion.md`. The Pi kit was read on the branch `pant-4139-pi-kit`, which is not merged.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 5 findings
- Unresolved tensions: 5 findings
- Convention violations: 1 finding
- Posture mismatches: clean

Most important first: **H1, H2, H3, H4, H5, U1, U2, U3, U4, C1, U5, V1.**

## Vocabulary mismatches

- **V1** — "Quiet hour" is used as a time of day; in the code, quiet only means that nothing is live now.
  - Draft location: line 17 ("at their next quiet hour"), line 88 ("at its next quiet hour, as today")
  - Reference: `update/quiet.ts:27-49` looks at live calls, meetings and the meeting window, never at the clock. The timer runs hourly (`update/services.ts:244`). A pass written at 10:00 therefore restarts the real line within about an hour, in business hours. Only the test call has a night window (draft line 67).
  - Question for planner: Is "as today" meant (any idle moment, daytime included), or does the real install need set hours, which do not exist yet?

## Hidden assumptions

- **H1** — The draft assumes that `update.only_tested` covers the real installs. As described, it is off on the ones that exist, and several ways in never ask for it.
  - Draft location: lines 33-34 ("on for a device set up with the kit and off for everybody else"), line 21
  - Why this matters: a version can reach a real install without a pass by any of these:
    - Installs made before the kit, or by another route, have the setting off. The kit leaves a Cardea it did not install alone (`packaging/pi/first-boot:215-223` on the branch), and I found nothing in it that writes an update setting.
    - The check applies only to a folder source. After a change to `github:` it no longer counts.
    - `scripts/install` with the newest release, `--release` or `--ref` (`docs/updates.md:39-44`), `scripts/install-server`, and the kit's own bundle install without the updater. So a first install, or a rewritten card, needs no pass.
    - Homes that share a program folder are updated together, but source and settings are read only from the home that started the update (`update/services.ts:668-692`, `update/group.ts:1-10`). One home with the setting off moves all of them.
    - `cardea update apply --host` also reads the source of the home here, not the server's (`update/services.ts:681-684`).
    - After `where pack` and unpack the setting is gone: every `update.*` key stays behind (`lifecycle/install-pack.ts:89-90`).
  - Question for planner: Which of these must refuse a version without a pass, who turns the setting on for the real installs that exist, and which home's setting wins in a shared folder?

- **H2** — "A program folder of its own" is assumed to separate the two installs on one machine. The `cardea` command is still shared.
  - Draft location: lines 58-59; research brief line 12
  - Why this matters: `CARDEA_INSTALL_DIR` moves only the program. The launcher goes to `.local/bin/cardea` in the home folder unless `CARDEA_INSTALL_BIN` is set as well (`scripts/install:422-423`), and an existing Cardea launcher is overwritten (`scripts/install:204-219`). After installing the test copy, `cardea` typed for the real home runs the untested code, and opening a database runs its forward-only migrations (`update/migrate.ts:1-3`). An older program may then not open that home (`docs/updates.md:26`). Also, the test install builds on the same Pi before anything asks whether it is quiet (`update/engine.ts:313-333`), and that question covers only its own homes (`update/services.ts:669-680`). So `npm ci` and a full build can run during a real call, although draft line 83 says the checks run only when the real lines are idle.
  - Question for planner: Is the test install a separate system user, or what else keeps launcher, home and build load apart?

- **H3** — The pass is assumed to prove the update that the real install will make. The two installs start from different versions and different data.
  - Draft location: line 45 ("from the version before, with data in it"), line 82
  - Why this matters: the updater goes straight to the newest version (`update/source.ts:73-78`, `update/engine.ts:290-294`). If 5 passes and 6 and 7 fail, the test install goes 5, 6, 7, 8 while the real one goes 5 to 8, a jump nobody ran. The test database has also been through the migrations of 6 and 7 as separate steps. A real install that was off or set to `notify` jumps further. Invented data has none of the old rows of a real home, and a migration that fails on real rows is what the check is for.
  - Question for planner: Does the check start from the version each real install runs now, and is that starting version written in the pass and compared by the real install?

- **H4** — "Checked in code at every place that dials or sends" is assumed to be a short list. The brief counts three places (its line 15), and those are only the calls placed through Plivo's API.
  - Draft location: lines 29-31, story 2 (line 94)
  - Why this matters: a bar on the three leaves these open:
    - The three: `core/main.ts:1104` (dispatch), `operator-call/dial.ts:24`, `phone/ring-target.ts:37`. The guard test covers just these (`apps/receptionist/test/boundary/operator-dial.test.ts:45-53`).
    - Put-through by an answer to the phone company, with no API call: `adapters/channel/phone-plivo/adapter.ts:719-740`, `adapters/channel/phone-twilio/twiml.ts:102-110`, `adapters/channel/phone-bandwidth/protocol.ts:190`, and the Sinch forward (`adapters/channel/phone-sinch/adapter.ts:119-130`).
    - SIP: `adapters/channel/phone-sip/calls.ts:124`. Dial-in to a meeting: `adapters/channel/phone-twilio/meeting-dial.ts:1-3`.
    - Not calls: Gmail (`adapters/channel/gmail/channel.ts:335`), chat channels (`channels/text/runner.ts:216`), agent to agent (`adapters/channel/a2a/channel.ts:71`), push (`adapters/push/webpush.ts:118`), and calendar writes that make Google mail every guest (`adapters/calendar/google/secondary-calendar.ts:140-141`, `:516`).
    - A list of numbers says nothing about mail addresses, chat threads or guests. I found no sender of SMS, so "text" has no clear meaning here.
  - Question for planner: Is the bar one gate that every outgoing adapter must pass, with a test that fails for a new one, or a list of adapters a test install may not load at all? What does it hold for things that are not numbers?

- **H5** — A valid pass is assumed to mean "tested". By the draft's rules, a pass in which most checks did not run is still valid.
  - Draft location: line 21 ("has a valid pass"), lines 52-53 ("not run", never as passed), line 84
  - Why this matters: the real install checks only the signature, and no minimum set is named. With no keys or no number, checks 3 and 5 can both be "not run" and the version still goes out. The table also leaves out put-through, booking, recording and meetings altogether, so the pass does not even say "not run" for them. Put-through is what broke on real calls (D161, `docs/deep-dive/02-decisions-and-open-questions.md:241`), and the bar of lines 29-31 makes it untestable on the test install.
  - Question for planner: Which checks are required for a pass, does the real install enforce that list itself, and how is put-through covered when the operator may never be rung?

## Unresolved tensions

- **U1** — The pass is meant as independent evidence, but the computer that builds also runs the checks and signs with the same key.
  - Draft location: lines 17, 38-39, 54; research brief line 26 names this, the draft does not answer it
  - Tension: whoever holds the release key can make a pass without a test, by mistake or by a script. The real install cannot tell the two apart: every key in `release-keys/` is trusted alike (`update/verify.ts:19-36`). Nothing in the pass comes from the test install, such as its id, the version it reported, or the hash of the archive it installed. So a run against the wrong host, or before the test install had updated, looks the same.
  - Question for planner: Does the test install sign its own result with its own key, or is self-signing accepted, with the pass described as "the script finished" rather than as proof?

- **U2** — "One feed" with a pass that comes later does not fit how versions travel today.
  - Draft location: lines 14-21, 54
  - Tension: each device reads a folder of its own, filled by `update send`, which knows two files and only the newest version of the folder here (`update/send.ts:166-172`). It stops with "already there" when the archive is present (`:220-240`), so a pass written later is never carried. It refuses a version older than one already in the target folder (`:215-219`). So once 6 is there, a pass for 5 cannot follow. `folderSource` returns only the highest version (`update/source.ts:73-78`), so an untested newer one hides a tested older one. If 6 arrives while 5 is being checked, the test install moves on by its hourly timer in the middle of the checks.
  - Question for planner: Do real devices get a version only together with its pass, in which order do the three files arrive, and what holds the test install still during a run?

- **U3** — The draft plans for a failed check, but not for a version that passes and then fails on the real line, nor for a test install stuck on a bad one.
  - Draft location: lines 18, 46, 70-73
  - Tension: rollback exists only inside an update that fails its health check (`update/engine.ts:358-374`). After that, `finish` ends it, and `cardea update` never installs an older version (`update/engine.ts:124-128`). `scripts/install --release` can, but only a published release, and it leaves the migrated databases as they are (`docs/updates.md:43`, `:48`). So line 46 checks a way back that the operator has no command for, and restoring the old databases later would lose the calls taken since. A pass cannot be withdrawn either. `--untested` makes it worse: it takes the newest version, which may be the one that just failed, since "failed" and "not tested yet" both show as no pass. A test install on a failed version stays there until a newer one comes.
  - Question for planner: What does the operator do at 10:00 when a passed version is bad, how is its pass withdrawn, and how does a failed check become visible to `--untested`?

- **U4** — The test call must not disturb a real caller, but nothing can see that all real lines are idle, and the call has no owner.
  - Draft location: lines 49, 66-68, 83
  - Tension: `update quiet` answers for one home and does not count Cardea's own call to the operator (`docs/phone.md:405`). A real call can start a second after the check. With both account slots taken, that caller hears busy, and a put-through under way fails as `line_full` (`phone/ring-target.ts:43`). The draft also does not say who dials. "From one of our numbers" means the real install places the call, so it runs new calling code on the real line, or a script uses the account's keys outside Cardea and outside every bar.
  - Question for planner: Which program places the call, with whose keys, what ends it at once when a real call comes in, and is a second account (excluded in line 77) really out of scope?

- **U5** — s35 and this plan use the same second Pi and the same updates for different things.
  - Draft location: line 60, line 25 (only `real` or `test`)
  - Tension: in s35 the other Pi stands by with a copy of the real install and must be updated **before** the machine that answers, or changing over is refused (s35 lines 127-128). Here it is a test install with invented data, which cannot be that standby. A standby machine never opens its copies (s35 line 29), while an update migrates every database of the home (`update/engine.ts:352-354`). The draft gives no role, order or pass rule for a standby. If both devices update by their own hourly timers after a pass, the answering one may go first, and there is no machine to change over to if the new version is bad.
  - Question for planner: Is standby a third role, does it update between test and real, and does the operator need a third Pi to have both?

## Convention violations

- **C1** — The role lifts a safety bar and the test call dials by itself, but neither goes through the approval that the decisions ask for.
  - Draft location: line 25 ("or on the page"), lines 29, 49, 66-68
  - Convention: D41 and D110 (`docs/deep-dive/02-decisions-and-open-questions.md:74`, `:205`); D163, proposed (`:243`); D10 (two installs share nothing unless the operator has one call the other)
    - Changing `test` to `real`, or adding a number to the list, opens calling to strangers. The draft names no approval for either, nor for turning `update.only_tested` off.
    - `install.role` is not among the settings that stay on a machine (`lifecycle/install-pack.ts:89-90`). Moving a real install onto the test device would carry `real` with it and lift the bar there; the other way round, a real device becomes `test`.
    - D163 wants both numbers from **one** install's own list and a person's approval for **each** run. This plan calls between two installs, at night, with nobody there.
  - Question for planner: Are role, list and `only_tested` protected settings bound to the machine, and is D163 amended for an unattended call between two installs, or does this call need a decision of its own?

## Posture mismatches

Clean.

## Notes

- Claims that hold: homes sharing a program folder are updated together (`update/group.ts:1-10`); a signature is bound to version and archive hash (`update/verify.ts:12-16`); a failed release is not tried again by the timer (`update/services.ts:816-822`).
- The limit of two calls at once (draft line 66) is a fact about the account; I found nothing in the repository that confirms it.

## Out of scope (this pass)

No solutions, scores or priorities for the work; each finding ends with a question for the planner.
