# Hand a caller to a team, to whoever is free

Plan for the operator, 29 December 2026, second version, after the grill (`grill-record.md`, answers at the end). Nothing is built
before it is read, **and nothing before two real people have been joined once on today's put-through** (`plivo-put-through` in
`docs/live-checks.yaml`).

## Goal

A caller is passed to whoever of a team is free. They wait at most about a minute, hear a human word meanwhile, and stay in
the same conversation if nobody can. The operator sees who was tried and why it did not work.

## How it looks

1. Settings, Team: people with a name and up to three phones; groups such as "Sales" with people in an order.
2. A new phone gets one short call: "You have been added to the team of ... Press 1 if that is right." Until then it is never rung.
3. In "Put through", a receptionist gets a group in place of a phone. Plain phones work as before.
4. A caller fits. The receptionist says it will see who is free, and phones ring.
5. The first to press 1 has the call. At that moment the other phones stop; who presses late hears "Somebody has taken it. Thank you."
6. Nobody: the receptionist says so and takes a message or offers a time.
7. The call's page: "Dana, no answer, 20 s. Sam, passed. Robin, took it after 41 s."

## Who is rung

- Not rung: whose switch "free" is off, who is outside their hours, who is still talking on a call that Cardea put through, a phone
  not confirmed, the caller's own phone.
- Hours and the switch are set by the operator. A person can say "not today" by pressing 3, and "never again" by pressing 9;
  the confirming call says so. These two are the only things a colleague can change.
- A phone's do-not-disturb and calls outside Cardea cannot be known, and the page does not pretend.

**No app for colleagues in this version.** Today every sign-in is the operator's: it reads calls and may approve changes. One
that may only say "I'll take it" needs a new kind of sign-in and a way in from a colleague's phone. That is a plan of its own; the
operator's own app is asked first, as today.

## Ring order and time

| | In turn (default) | All at once |
|---|---|---|
| Each phone rings | 20 seconds | until the time is up |
| Reached in 60 seconds | about 3 phones | as many as the account carries |

- The page works out the number of people reached and says it: "In 60 seconds this reaches 3 of 5." The time is a setting, 30 to 90 seconds.
- In a group, a person's first phone rings; the others only when the group has been through.
- **Places on the account.** Cardea cannot read how many calls Plivo allows, so it is a setting of the account: 2 today. One place
  always stays free for a new caller once the account has more than 2. With 2, "all at once" cannot be chosen, and the page says why.
- No place while other phones of this try still ring: the next one waits for a place. No place and nothing rings: three seconds, then the
  caller is told.

## Results

Took it; passed; not today; no answer; busy; not reached; no place on the account; refused for every phone; the caller stopped waiting.
Words are given only for causes of the phone company that a real call has shown; everything else is "not reached" with the cause
number beside it. A refusal for the account (keys, credit) ends the try at once and tells the operator. It is not guessed from a single phone.

## The names

- The model gets the group's label, never the people in it.
- Asking for a person by name works only for people whose switch "callers may ask for" is on. For any other name the answer is the same
  as for a name that does not exist: "I can pass on a message." No list is ever read out.
- The record of tries is shown only to who may read calls in full, goes when the call's transcript goes, and is not a report on people:
  no totals per person in this version. When a person leaves, their name in old records becomes "someone who has left".

## Limits

- Counted are rings, not tries, for the line over all receptionists on it, kept over a restart: 60 a day, a setting up to 200.
- 6 tries an hour for one caller. All callers who hide their number count together as one.
- One person is rung at most 20 times a day, and not again within 10 minutes of a pass.

## Who may do what

People, groups and what a receptionist rings are protected (D41, D152). A yes names **every** receptionist it changes, and only somebody who
reaches all of them can give it. A group in use cannot be removed; the refusal names who uses it. Operations: `team.people.*`,
`team.groups.*`, `team.free`; over API and MCP they are requests. Numbers of Cardea's own are refused; abroad needs its own yes, measured
against the line that will ring.

People and groups are kept in the registry, the tries beside the calls of each receptionist, and "is talking" in the registry with the end of the
call. After a restart it counts as unknown, so the phone may be rung.

## A name nobody could make out

The person who is rung hears "a caller whose name I could not make out. Press 4 to hear them say it." Only on request, so a
voicemail never gets it.

- Only when the caller has been told that the call is recorded and has not stopped it. Else the words stand as heard.
- Cardea keeps the sound of that one answer in memory, three seconds at most, and drops it when the ringing ends. It is never a file.
- The phone company fetches it from an address that is random and valid only while this phone is on the line.
- A third person hears the caller's voice, which the announcement of today does not say. So this waits for a decision of its own (D166),
  and it is the last piece.

## Other lines

Group ringing needs Plivo with Cardea's own speech on the line. Elsewhere a group rings the first person who is free, and the page says so
at the choice.

## First cut, in this order

1. Results told apart and shown, for today's phones too. Useful by itself.
2. People and groups, confirmed phones, in turn, hours and "free".
3. All at once, tried on an account with room for it. Until then it stays switched off.
4. The name in the caller's own voice, after a decision.

## Not in it

The app for colleagues, texts, a queue, sharing calls out fairly, figures per person, several people in one talk.

## Risks

- Two people press 1 in the same second. There is one winner in the state of the try, set before anything is awaited; the test runs every order.
- The winner hangs up before the caller is in the room: the try goes on with who is left and the time that is left.
- A colleague's phone is private. Hence the confirming call, "never again", and the limits per person.

## Questions, with the default taken

1. May callers ask for a person by name? Default: no, only for a group.
2. Ring order for a new group? Default: in turn.
3. May the person who is rung hear the caller say their name, on recorded calls only? Default: not before you say yes.

## Answers to the grill

| Finding | Answer |
|---|---|
| H1 two press 1 | One winner per try; the others are ended at that moment. The winner gone early: the try goes on. |
| H2 a colleague's sign-in | Out of this version. |
| H3 a minute | 20 seconds a phone, one phone a person first; the page says how many are reached. |
| H4 limits | Rings are counted, per line, per person, over restarts; hidden callers together. |
| H5 results | Only causes seen on real calls get a word. |
| H6 other lines | The draft was wrong. They ring one person; the page says it. A group ignores `handover.unanswered`. |
| H7 on a call | In the registry; unknown after a restart. |
| H8 the clip | On request only, in memory, own decision, last. |
| H9 not proven live | Condition for starting; all at once stays off until tried with room on the account. |
| U1 places | A setting; one kept free for callers; wait while something rings, else stop. |
| U2 rights | A yes names all receptionists it changes and needs reach over all. |
| U3 names | Only the label reaches the model; same answer for hidden and unknown names; kept as long as the transcript. |
| C1 decisions | D165 would amend D74 (one phone), D141 and D152 (1 as proof: now a confirming call), D161 (one at a time, limits). |
| C2 operations | See "Who may do what". The live view offers groups and phones by label. |
