# Your own machines: a test machine, a list with switches, and a company that moves

Fourth version, 30 December 2026. The grill read the second version (`grill-record.md`) and the third (`grill-record-2.md`, 20 findings); all are
answered at the end. This version has not been grilled again. Nothing is built. Not in it: accounts, prices, limits by plan (D8, D89).

Written with the plan skill by one agent, unattended. It did the roles of researcher, architect, delivery planner, designer and
writer one after the other. No wireframes were made: the page stories start with them.

## What the operator asked for

> The goal is that we can just install Cardea and link it to our system. And it should then be able to say, hey, I am a device on
> the system, which ones are running over here and what am I running? And we just turn those on and they pull down and install
> those pieces.

And on the same day: a test side and a real side. Take a receptionist over to the test side; what it talks about there stays there.

## Three slices, and nothing else

| Slice | What the operator can do after it | Stories, in order |
|---|---|---|
| **1. A Pi is the test machine** (first slice) | Copy one receptionist there with one command and talk to it in the browser | `s41-role`, `s35-sides-apart`, `s35-test-copy`, `s35-test-pi` |
| **2. See and switch** | Open Machines: what each is, what runs there, and a switch for a test copy | `s35-machines-list`, `s35-switch` |
| **3. Move a whole company** | One command between two Linux machines, then the same by switch | `s35-pack-whole`, `s35-one-runs`, `s35-read-line`, `s35-copy-home`, `s35-move-home`, `s35-meet-moves`, `s35-move-switch`, `s35-real-pi` |

**Which machine (changed later on 30 December).** The second Pi is parked. The real companies stay on the Pi that holds them now, the test side stays on the operator's main computer, and nothing is swapped. `s35-test-pi` waits; seeing and switching, and moving a company with one command, stay as planned. The mark is still refused while a real company is on a machine, and names it.

**First slice: a Pi with Cardea from the present installer, marked Test, runs a test copy of one receptionist that the operator talks to in the
browser, with nothing real touched.** It needs no new card, no list, no new connection and no phone number.

Slice 2 starts with the list, which is useful without any switch. Slice 3 needs neither the page nor slice 2 up to its last two stories.

**What went out.** Each has one page and becomes an epic of its own when it is its turn:
[linking with a key and one sign-in](later-link-and-sign-in.md), [the Mac](later-mac.md), [a standing copy for a dead machine](later-dead-machine.md).
A test number and taking changes over to the real side went to the epic of the test side (`cardea-s41-test-first`).

| Ticket | Was | Its content is now in |
|---|---|---|
| PANT-4195 | everything in a home is on a list | here, slice 3, `s35-pack-whole` |
| PANT-4196 | turn number | the turn inside the go: here, `s35-one-runs`. The turn in the address at the phone company: later, dead machine; the ticket goes there |
| PANT-4197 | private connection | later, link and sign-in |
| PANT-4198 | join with one key | later, link and sign-in |
| PANT-4199 | standing copy | later, dead machine |
| PANT-4200 | nobody who calls during a change is lost | later, dead machine |
| PANT-4201 | "Answer here" | later, dead machine |
| PANT-4202 | two real machines | here, slice 3, `s35-real-pi` |

## Words

- **Company** is what the operator reads everywhere: menu, switch, command, message. The code says *home* for its folder. "Install" and "separate
  Cardea" are not used on these pages.
- **Test** and **Real** are the two marks of a machine. "Live" keeps its one meaning, a conversation going on now. Below each stands a sentence:
  - **Test**: "For trying things out. Nobody outside can reach it, and what is said here stays here."
  - **Real**: "Answers real callers."
- **What fits** is said in full, see slice 2.

## Slice 1: the test machine

**The mark** belongs to the machine, more exactly to the user account Cardea runs under. It lies beside the list of Cardeas (D140), outside every home.
Without one a machine is Real. It can be changed only while no receptionist is there. Each home, each receptionist's database and each backup carries its side as well,
for good. Something without a side is Real.

A Test machine
- says TEST in words on every page and in the name of the app;
- loads only what is on a short list: models, listening, voice, the talk in the browser. **No phone, calendar, mail, chat, meeting, push, web hook, outside
  memory or storage for backups** in this slice. A new adapter that says neither yes nor no fails a test;
- asks for a sign-in code in every browser, see "Opening its page".

**The start check** refuses a home of the other side. That is not enough: one receptionist can enter an existing home today, and `restore` then writes that home's
identity over it. So `s35-sides-apart` closes each way in:

| Way in, today | What it does with the other side |
|---|---|
| `receptionist restore`, also under another name | refuses before a file is written |
| `where move`, and setting up a server | asks the other machine for its mark first, and sends nothing to a Test machine |
| `where receive` | refuses, also when an older Cardea sent it |
| `where pack`, `where unpack`, `cardea backup` and its restore | carry the side; the taking end refuses |
| a folder put there by hand | is not opened |

An older Cardea does not know the side. A backup from the test side therefore has a version number that an older one refuses as "newer".

**The copy.** `cardea machines copy <receptionist> --to <user@host>`, on the real machine, over the SSH that `where move` uses. The real one keeps answering.
It becomes the one receptionist of a new, empty company there, with an identity of its own. It is written from a list of what may go, never made by copying
everything and deleting.

- **Goes:** name (with "test" beside it), manner, voice, face, greetings, rules, role, choice of model, and what may be said to anybody.
- **Never:** callers, conversations, recordings, memory, notes, private knowledge, meetings, bookings, messages, approvals, any connection, address, sign-in or token.
- What nobody has decided about does not go, and a test names it.
- **Keys** of model and speech: the copy has none at first. The command asks for **keys of its own** for the test side, typed in there. Using the real ones
  is a second choice with a yes of its own: "Whoever gets hold of this machine can spend money on these accounts and use up their limits, and then
  Example Studio cannot answer either. What is said in tests is kept by these companies under your real account." Keys of a phone company, calendar or mailbox are never offered.

More than one receptionist, copying again with a comparison, and taking changes back are not in this slice. "Again" is: delete the copy and make a new one.

**Installing.** `scripts/install --release` on the Pi, as today; then `cardea machines mark test`. The card for the Pi (PANT-4139) makes this shorter
later and is no condition.

**Opening its page.** The command ends with a tunnel line, as `where move` does today, and a sign-in code.

A machine marked Test asks for a code in every browser. For the others the rule of D133 stays; what is to be made stricter there is in ticket PANT-4558.

A test keeps the second row true. On a Mac there is no such account check, as `docs/operator-ui.md` says. **A Test machine asks for the code in every case**, once per browser, so
the first row does not matter there. A tunnel to a Test machine has a local port of its own, which no real company ever gets, so a browser never
hands what it keeps for one to the other.

**Updates.** Nothing tells a tested version from an untested one until `s41-pass` is built. Until then real companies stand on `update.mode notify`, which exists: they say that
there is a new version, and **a person presses yes**. `machines copy` looks at the real company, and when it updates by itself, says so and offers to change
that. An urgent repair is the same yes, at once, at any hour. A Test machine also takes a version only when a person sends it.
A version from before the mark can run there without harm, since no connection was ever put into the copy.

**What "stays on the test side" promises.** It is about everything Cardea keeps and sends. A Test machine has no place for backups outside itself. Two things
are beyond it: the companies behind the models and voices keep what their terms say, under whichever account the key belongs to; and an SSH user of that Pi can copy files by hand.

**If a test machine is lost:** the page of slice 2 names which keys were on it. In slice 1 the command writes the same list at the end. It holds no way into a real machine.

## Slice 2: see and switch

Settings, Machines. Names are invented.

```
REAL  This computer     Linux, 16 cores, 64 GB     Answers real callers.
      Example Studio: Ada, Ben, Cleo
      Held 8 calls at once in a trial on 28 December. More were not tried.
      Room for about 48 meetings, worked out from its memory, not tried.

REAL  Pi in the hall    Linux, 4 cores, 8 GB       Answers real callers.
      Example Family: Dora
      How many calls it can hold was not tried yet.  How to try it

TEST  Pi on the desk    Linux, 4 cores, 8 GB       For trying things out.
      Ada (test), since Monday                                          [ on ]
      Make a test copy of ...                                           [ choose ]
```

- **What fits**, always with where it comes from: "held N calls at once, more were not tried", "began to stutter at N", "worked out from its memory, not tried",
  "not tried yet". Each trial is with stand-ins for the phone company and the models, and the page says that. Trying it stays the load test at a terminal; it
  keeps its result for this list.
- **Seen last** when a machine does not answer: "not reached since 14:10. That does not mean it is off."
- The list is kept on the machine where it was made (`cardea machines add <user@host>`), outside every company. It holds names, marks and figures; no key, no caller.

**Who sees it.** D140 (3) shows other companies only to a browser on the same computer. A Pi has no browser. One condition is dropped, and only by choice: when a person makes a
sign-in code, they may tick "also show all my machines". Not ticked by default, and not possible for a session that is limited to some receptionists. The
other conditions stay. A company can be left out of the list ("do not show here"). The list opens nothing: "Open" leads to the page of that machine,
which asks for its own code. One sign-in for all is [later](later-link-and-sign-in.md).

**The switch.**

| Pressed | The page says |
|---|---|
| Ada, on a **Test** machine | "**Ada keeps answering in Example Studio.** A test copy starts on Pi on the desk. It gets Ada's manner, voice, rules and what Ada may say. It gets no callers, no conversations, no phone number, no calendar, no mailbox, no Slack and no meeting sign-in. What you say to it stays there." **[Make the test copy]** |
| A test copy, off | "It stops. Its conversations stay on that machine." Below: **[Delete the test copy and its 12 conversations]** |
| A test copy, on a **Real** machine | "**A test copy cannot answer real callers.** It stays on the test machine." |
| Example Studio, on another **Real** machine | Until slice 3: "Moving a company is not built yet." After it, see below. |

## Slice 3: a company moves

**A company moves whole.** Its receptionists share callers, knowledge, numbers and the rule that no message goes on top of an unanswered one (D58, D180). So on the page
Ada has no switch of its own there: "**Ada goes with Example Studio.** Ben and Cleo move too, because they share callers and numbers." **[Move Example Studio]**

`cardea machines move <company> --to <user@host>`, or `--from` when only the other machine can be reached that way. Two Linux machines, over the operator's SSH, with
the remote command Cardea has today. What is new is sending files that way.

| | Step | Old one |
|---|---|---|
| 1 | **Look.** Mark, Cardea installed and not older, room, memory, free port and address, Chrome and its libraries if the company joins meetings, a running update, meetings soon, can the numbers be read, clocks. Everything missing is named at once, with the line to run. | answers |
| 2 | **First copy** of everything on the list, databases as whole copies. Not what Chrome downloads again, nor tools for the other processor. | answers |
| 3 | **Trial.** A throwaway copy starts there with the network off. Then the way in is asked from outside, and each key with a question that changes nothing. | answers |
| 4 | **Wait** for a quiet moment, at most two hours. | answers |
| 5 | **Stop, send only changed files, compare every file.** | silent |
| 6 | **Set the place:** public address, ports, no update source that is a folder. **Before** the first start. | silent |
| 7 | **Start there, held:** it opens its databases and does nothing else. | silent |
| 8 | **Hand over:** `gone`, the go, the numbers one by one, `answers`, then all other work. | off |
| 9 | **Prove it:** the way in from outside, and a call between two of its own numbers if it has two and the yes named it (D163). | off, locked |

`--dry-run` ends after step 3. Steps 5 to 8 took about 10 seconds by hand; the real figure will be shown. Callers in it are listed as missed calls. Keys, waiting approvals,
links of coming meetings and signed-in browsers come along, since it is the same company. The sign-in for meetings goes last, after Chrome was closed on the old one; there is never
a second one in use. If Google asks again, calls go on and the page asks for a new sign-in; x64 to arm64 is **not proven**. A company whose address is a domain of its own is stopped at
the look, with what to do.

### Never two

Two machines cannot agree on everything when the line is cut. The rule: **rather nobody for a while than two.**

**The file.** Each home has a small file outside every database: `here`, `gone`, `taking`, `answers`, `gave up`, with a **turn** that goes up by one with each
handover, both addresses and the numbers. Cardea reads it before it opens a database. Where a home is `gone`, its service and update timer are switched off, and a small
**waiting service** runs instead, also after a restart. It opens no database. It may read two keys: the one that asks the phone company, and the one for the operator's alerts.

**The go.** Before the old one writes `gone`, the new one asks for permission and notes the time on its own running clock, which also counts while a computer sleeps. The
old one answers after `gone`, with the turn and an **end time**, two minutes after it got the question. The new one obeys whichever comes first: that end time, or two minutes after *it asked*. It asked
before the old one got the question, so its own end always comes first, however wrong a clock is. After the end, after a restart, with an older turn or for the second time a go is worthless,
**whenever it arrives**.

**The new one**, with a go: writes `taking`, points the numbers one after the other, and sends nothing in the last 30 seconds. Only when **every** number was read back at its
own address, and the go still holds, does it write `answers` and start work.

**The phone company has the last word.** Before a company that has moved starts to answer, its machine reads where its numbers point. It never starts when one points elsewhere,
and does not point it at itself without a go. While it works, it reads them every minute in the first hour.

**The old one takes it back** without a person only when
- the new one says over the line that it stopped and gave up; or
- the end time is over, and **at least one number points at the old address in two readings two minutes apart**, in the first hour. Then the new one cannot be working: it starts
  only when *all* point at it, and when it gives up, it stops before it points anything back.

After a restart it counts the two minutes from the start. It then points the numbers that had moved back to itself. In all other cases it stays off and asks for a person. After five minutes with nobody answering, the
operator gets an alert in the way they chose, and the pages of both machines say "Nobody answers for Example Studio since 14:10" with the two choices.

| What breaks, and when | Who answers in the end | How |
|---|---|---|
| Power of either one, or the line, in steps 1 to 7 | **Old** | No go exists. The old one runs on, or starts again |
| Old one's power, after `gone`, before the go left | **Old**, after about 5 minutes | Its waiting service sees its address on all numbers, twice |
| Line cut after `gone`, the go does not arrive or arrives late | **Old**, after about 5 minutes | The go is worthless by then |
| Old one's power, after the go left | **New** | It needs nothing more from the old one |
| New one's power, before the first number moved | **Old**, after about 5 minutes | As above. Awake again, the new one has no go |
| New one's power, between number 1 and 2, or any two | **Old**, for **all** numbers | One number still points at the old one, so the new one never answered. The moved ones come back |
| New one's power, after the last number, before `answers` | **New**, when the line is up; **nobody** until a person says, when it is cut | The old one gives a fresh go with the next turn. Without the line neither can know |
| New one's power, after `answers` | **New**, when it is back | It reads its own address on all numbers and goes on. It stays dead: a person's yes at the old one |
| Line cut after `answers` | **New** | The old one sees the new address and stays off |
| The check fails, line up | **Old** | The new one stops, writes `gave up`, points the numbers back, says so |
| The check fails, **line cut** | **Old**, after about 5 minutes | The new one does the same; the old one sees its own address, twice |
| The check fails, and the new one's power goes before all numbers are back | **Old**, as soon as one points there | With one back, the old one fetches the rest. With none back: nobody, until the new one wakes and points them back, or a person says |
| Internet gone on both | **Nobody** can be called | Each waits until it can ask |
| Phone company does not say where a number points | **New**, once it says so again and the line is up; **nobody** until a person says, when the line is cut | "Unknown" is never "here", so the new one does not start and the old one stays off. Then the old one gives a fresh go |
| A request to the phone company arrives there minutes late | **The one that worked** | A number that points at the one that stands back rings nowhere for up to a minute; the reading puts it right |

A company **without a number**, or with a phone company that cannot be asked, has no such witness. Then a cut line in those two minutes ends with a person. The look says so before the yes.

**The way back.** Later on it is the same move in the other direction. If the new machine is dead for good: the old copy, with a yes that names since when things are lost. It is
kept locked for 7 days, then deleted; "delete now" is on the page. A person who is erased is still in it until then, and the page says so.

## Who may do what

Marking, adding or forgetting a machine, a copy, a move, taking back and "the other one is off" need a person, at the terminal or signed in on the page (D41, D110). Over API and MCP they
become a request. Looking does not. All are operations on every surface (D27).

## Tests

Two homes in two separate network rooms on one computer, a pretend phone company and pretend clocks. **Each row of the table above is a test with its "who answers in the end"**, with
one, two and three numbers. Then all orders of messages, also late, repeated and lost ones, a sleeping computer and a wrong clock. Two results count as failure: two that work, and nobody
where the table names somebody.

Each search for something that must not be there has a second check that what must be there is.
Only two real machines can show the silent time, a real carrier, Google's sign-in and heat (`s35-real-pi`).

## Risks

- **Something real in a test copy.** Hence a list of what may go, an empty company, no connections and no adapters for them.
- **Real keys on a test machine**, if the operator chooses them. The yes says what a thief gets.
- **Real machines do not notice a bad version.** Until `s41-pass` a person's yes is the only gate; the page says so.
- **Two at once or nobody.** The table is the test list.
- **An older program on the old machine.** It does not know the file, so its service is switched off too. After an update, "back" means moving.
- **One program per machine.** All companies of a program folder update together. A move that needs a newer version there is stopped at the look.
- **SSH.** Whoever takes over the machine that has the way in reaches the other. That is so today; a restricted key is part of the later link.
- **Low memory.** A meeting in a browser needs far more than a quiet company. The look counts what runs there.

## Questions, with the default taken

1. May the copy use the real keys of model and speech? Default: no, keys of its own; yes only after the sentence above.
2. How long is the old copy of a moved company kept? Default: 7 days, locked, then deleted.
3. If the machines lose each other in the handover and nobody can be asked: rather silent than two? Default: yes.
4. May a move make one call between two own numbers? A few cents. Default: yes, when the yes named it.
5. Meetings soon: wait or refuse? Default: wait up to two hours, then give up and say so.
6. May the list of machines be shown on a phone? Default: only when ticked while adding that phone.

## Decisions proposed

D201 to D211 in `docs/deep-dive/02-decisions-and-open-questions.md`, as changed today: D205 and the one sign-in of D210 wait for the later epic.

## Answers to the grill of 30 December

Numbered in the order of `grill-record-2.md`, most serious first as the build thread counted them.

| Finding | Answer |
|---|---|
| 1 · H3 one receptionist crosses between the sides | Right, and the third version was wrong. Each way in is named above and refuses, in the first slice: `s35-sides-apart`. The side is also in the receptionist's own database and in each backup. |
| 2 · H1 who is asked for a code | A Test machine always asks. The rest is ticket PANT-4558, and the first condition of the later epic. |
| 3 · H2 a late go counts | The go has a turn and an end time, bound to the moment the new one asked. Worthless whenever it arrives later. Late, repeated and lost messages, sleep and wrong clocks are tested. |
| 4 · H7 numbers move one by one | Work starts only when all numbers were read back. So one number left behind proves that the new one never worked. Rows for power loss between any two steps and numbers, and for a failed check with the line cut; an alert after five minutes. |
| 5 · H6 real keys on a lost machine | Own keys by default. Real ones only for model and speech, after a yes that says what a thief gets. Never those of a phone company. The list of keys that were on it is shown. |
| 6 · U4 nothing guards the real side until the pass | Real companies stand on `notify`; a person says yes. The copy command looks and offers it. An older version on the test machine finds no connection. |
| 7 · U3 a repair must not wait | The one-day rule is dropped, and with it the question of clocks. A person's yes installs at once, at any hour. |
| 8 · U1 too large | Three slices, 13 stories here and one in s41; the first slice is four. |
| 9 · U2 not in the order asked | The list comes before the switch, the test machine first. Mac, dead machine, key and one sign-in are out, also of `done_when`. |
| 10 · H8 the copy fetches too much | Nothing is fetched: `scripts/install --release` as it is. `s35-fetch` is gone; what is missing for a move is named by the look. The card is no condition. |
| 11 · H10 tests that pass on nothing | Each has a second line: marked words that must arrive; somebody answers; the end named per step; live data compared by what the test added; opening without a code. |
| 12 · V1 LIVE | Test and Real, each with a sentence. "Measured", "estimated" and "not guarded yet" became whole sentences. |
| 13 · V2 four names for one thing | Company, everywhere the operator reads. |
| 14 · H4 one sign-in without a screen | Moved out, with the walk from a desktop as its first task. Until then each machine asks for its own code. |
| 15 · H5 a pass without a phone call | A pass lists what it did **not** try: phone company, calendar, mail, meetings. The page shows that beside the yes. Real machines are updated one by one by that yes (`s41-pass`). |
| 16 · H9 "measured" | "Held 8 at once, more were not tried", with stand-ins, said on the page. |
| 17 · U5 what "stays" promises | Said above for each of the four: no outside backups; the model companies; invented callers in `try-release`; a port and storage of its own in the browser. |
| 18 · U6 a test connection asks the real side | No connection in this epic. In s41 a test number needs a phone account of its own; the rules for asking are in its outline. |
| 19 · C1 all companies in one page | One condition of D140 (3) is dropped, by a tick when a device is added. A company can be left out. The list opens nothing. |
| 20 · P1 a machine manager first | The SSH command of today carries slices 1 and 3. `machine_link` waits for the second way of connecting. |

## Answers to the grill of 29 December, as they stand now

| Finding | Answer |
|---|---|
| V1 whose numbers move | All of the company. |
| H1 where a number points | `s35-read-line`. |
| H2 changing addresses, two at once | Both addresses are in the file, and the go ends. For a dead machine: the turn in the address, later. |
| H3, U3 who writes registry and callers' cards | One company runs once, so one writes. |
| H4 a copy that acts | The trial has no network; the start before the go is held. |
| H5 other files, secrets | The list of `s35-pack-whole`. A move carries secrets over SSH; a pack never does. |
| H6 only changed pages | Dropped. Whole databases, only changed files. |
| H7, U6 certificates, short key, slow card | Later, with the link. |
| H8 restored backup | The file outside the database keeps an old copy off. |
| U1 draining | None. It waits for a quiet moment. |
| U2 two histories | Only after a failed check. Kept and shown, not mixed. |
| U4 erasing | The old copy is named and deleted after 7 days (D206). |
| U5 update order | The machine that receives is not older. |
| C1 approvals | See "Who may do what". |
| Note: D132 | Amended for a move. Pack and unpack stay. |
