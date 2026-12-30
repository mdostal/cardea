# Test first, then real

Plan for the operator, 29 December 2026, second version, after the grill (`grill-record.md`, answers at the end). Nothing is built
before it is read.

## Changed on 30 December by epic s35

The operator wants a test side and a real side over all machines ([plan](../../cardea-s35-own-machines/docs/design-discussion.md), grilled on 30 December).
Where the text below says otherwise, this holds:

- **The mark belongs to the machine**, Test or Real, and each company carries its side for good. `s41-role` comes first and no longer waits for the signed pass.
- **A test company may be a copy** of a receptionist: its rules, manner and what it may say. Its callers and calls stay invented.
- **No phone on a Test machine at first.** The phone adapter goes on the short list with `s41-phone-check`, and then only with **a phone account or sub-account of its own**. The keys
  of a real company's account never go there. Without that, talks come through the page and a pass says "no phone call".
- **A person says yes to each version.** No timer and no set hours in the first slices: real machines stand on `notify`, also after a pass. An urgent repair is the same yes, at once.
- **A pass says what it did not try**, and the page shows it.

### Later on the test side (outline, no stories yet)

- **A test calendar, mailbox, chat or Google account for meetings.** Each an account of its own, given on purpose, reaching only people on the Test machine's list. When the real
  side comes by, it says yes or no to one named item: is it in use here? It is asked when the item is connected and at each later visit; the last answer holds in between, and a no
  stops the item. A Test machine may ask ten times a day and never gets a list.
- **Taking a change over.** The page of the real company shows what was changed in a test copy, old and new words side by side; a person ticks what goes. Never conversations,
  callers, memory or suggestions made from test talks. A change the real version does not know waits for the update.

## Goal

A test receptionist that is always there. Every new version goes to it first, by the normal update, on a real device, with real models and
later a real number. The real installs get the version only when the checks against it passed.

Today one feed updates every install within the hour, so the real line is the first to run a new version.

## The way of a version

1. The build computer builds and signs a version, as today.
2. `scripts/try-release <version>` installs that version on the **test** install and runs the checks. The test install never updates by
   itself, so nothing changes under a run.
3. All required checks passed: the script writes a signed **pass** beside the version and sends all three files to the **real** devices,
   the pass last. They offer it; a person's yes installs it, when nobody is on a call.
4. One failed: it writes a signed **fail**, sends nothing, and the operator is told which check it was.

## Two roles

`install.role` is `real` (what every install is today) or `test`. It belongs to the machine and never travels when an install is moved.

**A test install** says TEST on every page. It reaches nobody outside:

- It loads only the adapters on a short list: the models, the phone, the talk in the browser. Mail, chat, push, calendar and everything else
  that can reach a person is not loaded. A new adapter is not on the list until somebody puts it there, and a test checks that.
- The phone reaches only numbers on the install's own list, empty at first. That holds for calls Cardea places and for a transfer inside the
  answer to the phone company.
- Its company, callers and calls are invented. It never rings the operator.

**A real install** with `update.only_tested` takes no version without a valid pass:

- whatever the source is, also with `--host`, and for all homes of a program folder as soon as one of them has it on;
- turned on by the kit for `ROLE=real`, and once by hand on the installs that exist. For everybody else it stays off;
- a card is made only from a version with a pass, unless it is a card for a test device.

A person who runs `scripts/install` at a terminal can still install anything. That is not an update and is not closed.

Role, number list and `only_tested` off need a yes at the terminal (D41).

## The pass

A text with the version, the SHA-256 of the archive, the day, **the versions it was updated from**, the id of the test install, the version
and hash that install reported itself, and each check with its result. The release key signs it.

- A real install checks that every required check is there and passed, and that its own version is among those updated from. If not, it waits
  and says why.
- It proves that the script finished against that install. It is no independent proof: the same computer builds, tests and signs.

## What is checked

| Check | Required |
|---|---|
| Update from each version a real install runs now, on a home that version made, with a year of invented calls; `cardea doctor` clean | yes |
| A failed update puts everything back | yes |
| Ten spoken conversations with invented callers on the real models: message, booking, someone who asks for a person, an attack | yes |
| Put-through, recording and dropout, with a stand-in for the phone company | yes |
| The page: sign in, list, play a recording, change a setting | yes |
| One phone call from our number to the test number: answered, understood, message taken, hung up | when there is a number |
| Restart of the device: it answers again by itself | on a device of its own |

A failed check may be repeated once; the pass says so. "Not run" is written as "not run". A put-through with real phones needs three calls at
once and is only possible after the limit below is raised.

Real homes hold rows no invented home has. If a migration fails there, the update puts everything back, as today.

## Where it lives

- **At first** beside the real one, as a separate system user with its own program, command and home, and with less of the processor and
  memory. It gets Cardea built already, so nothing is built on that machine.
- **Later** a second Pi with the same card and `ROLE=test`. The first then holds only real receptionists.

A machine that stands by for the real one (epic s35) has the role *real* and updates before the one that answers. The test Pi cannot be
that standby: it has other data. The computer that builds can be, or a third Pi.

## The phone check

The phone company allows two calls at once on the whole account today, and one test call uses both. A real caller in that minute hears busy,
and no check beforehand can rule that out. So until the limit is higher, the phone check runs only when somebody starts it, never by itself:
first every real install is asked whether a call is live, one call under a minute, from our number to the test number only. The script places
it, not a receptionist.

## When a passed version is bad after all

- `cardea update back` at the terminal puts the program from before and its databases back. It first says how many calls came in since; those
  databases are set aside, not deleted. It works for 7 days, as long as the copy is kept.
- The script withdraws a pass: a signed fail replaces it here and on the devices, and no other real install takes the version.
- `cardea update apply --untested` takes a version without a pass, at the terminal only. It refuses one with a fail unless that version is
  named.

## Not in this epic

A second account at the phone company, video calls, trying a version with a few real callers, tests by somebody other than the build computer.

## Questions, with the default taken

1. May real installs update by themselves after a pass? Default since 30 December: no, a person says yes.
2. Buy a test number, and raise the limit of the account to ten calls? Default: neither, until the operator says yes. Without them a pass
   says "no phone call".
3. Is the second Pi for tests or for standing by? Default: tests, as ordered.

## Answers to the grill

| Finding | Answer |
|---|---|
| H1 ways around the pass | Any source, `--host`, shared folders and cards are covered; installs that exist are switched on by hand; `scripts/install` at a terminal stays open, and the plan says so. |
| H2 shared command, build load | A system user of its own; built elsewhere; less processor and memory. |
| H3 another start, other data | The pass names the versions updated from; a real install that is not among them waits. The limit with real rows is stated. |
| H4 the bar misses senders | Adapters are allowed one by one instead of numbers barred; transfers are included. |
| H5 a pass of "not run" | A required list, checked by the real install. |
| U1 signs its own tests | Accepted and stated; the test install reports its own id, version and hash. |
| U2 how files travel | A real device gets the three files together, the pass last; the newest *passed* version is chosen; the test install holds still. |
| U3 no way back | `update back`, a withdrawn pass, a signed fail. |
| U4 who calls, busy lines | The script, started by somebody; the remaining risk is stated. |
| U5 standby | A real install that updates first; not the test Pi. |
| C1 approvals, D163 | Protected settings that stay on the machine; proposed D169. |
| V1 quiet hour | No hours since 30 December: a person's yes. |
