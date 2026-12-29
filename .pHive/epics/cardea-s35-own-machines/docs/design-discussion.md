# One Cardea on several of your own machines

Plan for the operator, 29 December 2026, second version, after the grill (`grill-record.md`, answers at the end). Nothing is
built before it is read. Not in it: accounts, prices, limits by plan (D8, D89).

## Goal

A Raspberry Pi, or any computer, joins the Cardea there is with one key. It keeps a copy of everything, stands by, and
answers when a person says so. Later the other way round. It stays **one** Cardea with one list of conversations.

## How it looks

1. Settings, Machines, "Add a machine". It shows a key once: 15 minutes, one use, can be cancelled.
2. On the other machine: `cardea join <key>`, or the key in the card's device file. Nobody types on the Pi.
3. The page says "Pi in the hall wants to join, first seen 14:02, 192.0.2.7". You press Yes. Before that it gets nothing.
4. It stands by. The list shows its name, version, last sign of life and how old its copy is.
5. "Answer on: Pi in the hall". Cardea waits until nobody is on the line, then changes over in about a minute. The same
   button brings it back.
6. Rename. Remove: it is cut off at once.

## The idea that keeps it small: only one machine works at a time

The first version of this plan split the data, so that two machines could answer different receptionists of one Cardea. The
grill showed what that costs: a machine that answers writes in nearly every file, so both would write everywhere.

So **the whole Cardea answers on one machine; the others stand by.**

- **The machine that answers** runs everything: calls, meetings, mail, the page, all writing.
- **One that stands by** runs no call, meeting, mail or clean-up. It receives copies and never opens them. Its page says
  where Cardea answers and has one button, "Answer here".

**This differs from the order**, which said to move one line by hand. Today that is the same thing: each company here is an
install of its own, so the interview line can go to the Pi while the business line stays where it is. What cannot be done is
one receptionist of an install on the Pi and another of the *same* install elsewhere. If that is ever needed, it is a second
step built on this one.

## The copy

- It is the pack that `cardea where pack` makes today: same list of what travels, same filter for secrets and for settings of
  one machine. What is missing in the pack is added there, so a move by hand gains too.
- Sent after a call has ended and its notes are written, and otherwise every 5 minutes if something changed; never while
  somebody is on the line. The largest install here has about 8 MB of databases, so a whole copy each time is good enough.
  Recordings and pictures go one by one, only new ones; what was deleted is deleted in the copy too.
- The new copy is written beside the old one and takes its place in one step. A broken copy never replaces a good one.

## Only one machine answers: the turn number

Every change of machine raises a **turn number** by one. It is kept on both machines and also **in the address the phone
company calls**, as a part of its path, for instance `…/turn-8/…`
(Cardea refuses phone requests with a query, so it cannot go there).

- Before a machine points a number at itself, it reads the address at the phone company. A higher turn there means somebody
  else took over: it stops answering and says so on its page. This works when the machines cannot reach each other, when
  an address changed, and when an old backup was restored.
- It reads once more a few seconds after writing. Of two machines that wrote at the same moment, the higher turn stays; at
  the same turn, a fixed order of the machines' ids decides.
- A machine that is up asks the same every few minutes, so one that lost the line notices.
- Plivo can be asked; Cardea's adapter does not do it yet. A phone company that cannot be asked: the move works, since both
  machines talk to each other, but for "Answer here" a person must confirm that the other machine is off.

## Changing over

1. Press "Answer on". Checked first: copy fresh, version the same or newer there, keys there, way in from the internet tested
   from outside, room on the disk. Anything missing is named and nothing changes.
2. Calls go on as usual, new ones too, until nobody is on the line and the last notes are written. The page shows what it waits
   for. After two hours it gives up and says so; "now" ends the wait and ends the calls with the usual goodbye.
3. The old machine stops its work, sends the last copy, and the turn goes up by one. New callers hear it ring; the old
   machine passes them on to the new address when that is ready, after about a minute at most. If it takes longer they are
   listed as missed calls.
4. The new machine starts, points the numbers at itself and tests one. Then the old one stands by.
5. A failure before the turn goes up: everything as before. After it: the new machine keeps trying, and "Answer here" on
   the old one is the way back.

Things that belong to one machine have to be done there once: the browser signed in for meetings, a microphone. The page lists them
before the change, not after.

## If the answering machine dies

Nothing takes over by itself in this version. The page of the standby machine says "The computer in the office has not answered
for 3 minutes". It looks from the internet too: if the other one still answers there, only the link between them is down, and
the page advises against taking over. "Answer here" says how old the copy is and what is missing.

When the old machine returns, it sees the higher turn, lets a running call end, and stands by. Calls it had after the last
copy are **kept and shown** as "4 conversations from before the change that are only here", to read and to save. They are not
mixed into the new list in this version. Its next copy goes beside them, never over them.

Taking over by itself is a later switch, off by default.

## The connection

- The machine that stands by calls the one that answers, first over Tailscale, then over the local network. How is an adapter
  (`machine_link`). Each keeps the other's addresses, so the direction can turn round.
- A listener of its own for machines, on the operator side, never the public one.
- **TLS with a shared secret (PSK)**, which is in Node itself: no certificates, so no expiry dates and no wrong clock on a Pi.
  Tried today with Node 24.18 and 24.24: the right secret connects, a wrong one does not. The first connection uses the secret in the one-time key; the joining
  machine then makes a new random secret of its own, and the one-time key is void. Each pair of machines has its own secret.
- The order asked for a key pair per device. A secret per device gives the same: only that device can read what is sent to it, and
  striking it off cuts it off. It needs no added library.
- A key in a device file lives 24 hours, up to 7 days if chosen, since cards are written before they are used. Who steals
  the card can only knock: without the Yes nothing is sent, and the real Pi then fails visibly. If the key ran out, the
  Pi's own page says so and takes a new one, or a new device file on the card does.

## Keys of the providers

Needed for answering, so a standby machine without them can never step in when the other is dead. Default: they are sent after
the Yes, over the link, and written to its `secrets.env` as on any Cardea. The page says so at the Yes, with a switch "do not
send keys yet". **Remove** cuts the link, tells the machine to delete its copy and keys if it is reachable, and otherwise lists the
keys to replace at their providers.

## Who may do what

Adding, the Yes, changing over, "Answer here", sending keys and removing need a person (D41, D110): on the page signed in, or
at the terminal. Over API and MCP they become a request. All are operations on all surfaces (D27).

A standby machine has its own sign-in. Right after the Yes, the page offers "Open its page", which signs this browser in there. So
the button "Answer here" is reachable on the day the other machine is dead.

## Erasing and keeping

The answering machine erases; the next copy replaces the old one. The page says "erased here; on Pi in the hall with the next
copy", and names a machine that is out of reach. Nightly backups on a standby machine follow the same retention. A removed machine
that never comes back keeps what it had; the page says that when removing. D157 says "on the operator's machine, and nowhere
else"; it becomes "on the operator's own machines".

## Versions

A copy may go to a machine with the same or a newer version, since it is not opened there. Updates therefore go to the
standby machine first. Changing over to an older one is refused with "update that machine first".

## First cut and tests

Join, copy, stand by, change over, change back, "Answer here", remove. Two machines, Plivo. Tested on this computer with two
installs in separate network rooms and a pretend phone company, with the cable pulled at every step. What only a real Pi and a
real line can prove: how long the change takes, the memory, and whether Plivo passes a caller on without a gap.

## Not in it

Two machines of one install answering at once, taking over by itself, mixing two histories, more than two machines tested, joining over the
open internet, machines of other people.

## Risks

- A mistake means two machines or none answer. Hence a test for each broken step, and the turn number at the phone company.
- A stolen Pi holds copies of conversations and keys. The page says so. Encrypting the card is a separate topic.
- A long call delays the change. The page shows what it waits for.

## Questions, with the default taken

1. The whole Cardea of a company changes machine, not one receptionist of it? Default: yes.
2. Provider keys on the standby machine from the start? Default: yes, or it cannot step in.
3. Where should Cardea answer in the end? Default: on this computer until the Pi has run for two weeks standing by.

## Answers to the grill

| Finding | Answer |
|---|---|
| V1 whose numbers move | All of the install, with both the account holder and the one who answers. |
| H1 where a number points | Plivo's adapter learns to read it. A company that cannot be asked needs a person's word for "Answer here". One application per place (Bandwidth) is no problem when everything moves. |
| H2 changing addresses, two at once | Not the address but the turn number in it is compared. Read again after writing. Each machine keeps its own address; that setting never travels. |
| H3 who writes the registry | Only the answering machine works, so only one writes. |
| H4 a copy that acts | A standby machine does not open its copies and starts none of the jobs. Sign-ins bound to a machine are listed before the change. |
| H5 other files, secrets in the registry | The pack's list and filter are used. A test fails when a table or file is neither in the list nor in the exceptions. Keys go separately; the answering machine owns them. |
| H6 only changed pages | Dropped. Whole copies of small files, never during a call. |
| H7 certificates | None. TLS with a shared secret, tried in Node. |
| H8 restored backup | It meets a higher turn at the phone company and stands back. A restore also strikes off all links; machines join again. |
| U1 draining | No draining. The change waits for a quiet moment; calls in progress may still be put through. The end is: no call and no notes waiting. |
| U2 two histories | Kept and shown, not mixed. The page looks from the internet to tell a dead machine from a broken link. |
| U3 callers' cards | One writer, so nothing to mix. |
| U4 erasing | See "Erasing and keeping"; D157 is amended. |
| U5 update order | Copies go to the same or a newer version; standby machines update first. |
| U6 short key, slow card | 24 hours for a device file, and the Yes is never left out. |
| C1 approvals | See "Who may do what". A standby machine follows the answering one, which holds everything anyway; nothing else is sent as an order. |
| Note: D132 | Amended for machines that have joined; for others the person's word still counts. |
