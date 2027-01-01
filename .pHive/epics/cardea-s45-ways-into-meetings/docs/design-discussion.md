# Design discussion: several ways into a meeting, through each service's own app

Epic `cardea-s45-ways-into-meetings`, ticket PANT-4305. 29 December 2026. Ordered by the operator that evening. Written for small context: the
research is the saved documentation of each service plus the code; nothing was tried against a service but Google Meet.

## 1. Goal

For each meeting service there is an ordered list of ways to get what was said. The operator can change the order. A way that fails gives
over to the next. The meeting's page says which way was used and why. There is never more than one way live in one meeting.

Not a goal: working around a robot check, looking like a person, or a paid bot service.

## 2. What exists

- `meetings.order` already orders the kinds `browser`, `hosted` and `dial_in` for the whole receptionist, and the runner tries the next one
  after a failure (`meetings/joiners.ts`, `FALLBACK_FAILURES` in `contracts/meeting.ts`). A refusal (not admitted, locked) is final.
- Each joiner says what it can do (`abilities`). Notes, the notice to the others, "stop recording", restarts and sound belong to the meeting,
  not to the way in (epic s42).
- `NotesSource` finds the notes another tool made of a meeting afterwards (`adapters/notes-source`). It serves the comparison only and stays as it
  is: it knows no link, no times and no reasons. The service's transcript is a new capability with its own contract.
- Dial-in works with Twilio only.

So this epic adds: the order per service, two new sorts of way, and one adapter per service.

## 3. Three sorts of way

| Sort | What it is | Examples | Exclusive |
|---|---|---|---|
| live, in the meeting | Cardea is a participant; hears, may speak | browser, dial-in | one at a time |
| live, beside it | sound or words reach Cardea, nobody new in the meeting; listens only | Zoom feed, this computer | one at a time |
| afterwards | the service's own transcript is fetched when the meeting is over | Meet, Zoom, Teams | after the live way has ended |

"Never two at once" holds for the first two sorts together. An afterwards way is no participant. It starts when the live way has ended for good.

The control panel inside Meet is not a way in: it hears nothing.

## 4. The order

| Service | Default order |
|---|---|
| Google Meet | signed-in browser, dial-in when there is a number, afterwards |
| Zoom | dial-in, this computer, afterwards; the feed first only when the operator chooses it, until it was proven on real Zoom |
| Teams | dial-in, guest in the browser, this computer, afterwards |
| Webex | dial-in, this computer |

- A way that is not set up is skipped, with the reason on the page. It is never a failure.
- The feed only listens. In the notes stance that is enough, and answering its name is something it does where the way can speak. In every other
  stance ways that cannot speak are passed over.
- The feed cannot tell the others. It counts as set up only when the operator has given a standing answer to how everyone is told.
- A person's no ends all live ways for this meeting: denied at the door, removed, "please leave", a locked meeting. The next way would be the
  same guest through another door. Afterwards ways are also not used then: somebody objected (D97).
- A wait that ran out is no person's no. Nobody may have seen the knock. It gets a word of its own and gives over to the next way. Where a
  way cannot tell the two apart, it says "waited" and not "denied". For sound from the operator's room the stricter rule of today stays.
- A way that breaks gives over to the next, and every way of the list may be tried. After a drop in the middle the same way is tried again
  first, as often as that way allows (browser once, phone three times), then the next one. What was heard until then stays; the gap is marked;
  it is one meeting with one transcript.
- A lost sign-in and a page that is not the service's are breaks, and the operator is told. A number in a country that is not allowed is "not set up".
- The feed counts as broken when no stream began three minutes after the start. If its notice comes later, while another way is live, it is not
  used. When the operator leaves the meeting, the feed ends and no other way goes in: it was their meeting to have noted.
- "This computer" never starts by itself: it asks, as today.
- At the update every receptionist keeps the order it has, also one that never set any. The table above is for receptionists made afterwards, and
  is offered to the others as a change they approve. The `hosted` way stays, last of the live ones, where somebody has set it up.

## 5. The transcript that comes afterwards

- It is a source with a name, not mixed into Cardea's own lines. The page says "from Google's transcript".
- Used for the notes only when Cardea has none of its own, or for a marked gap. Lines put into a gap carry their source.
- It is looked for from the end of the meeting for up to 24 hours, at growing pauses, then given up with a reason: transcription was off, no
  right to it, not ready, or the plan has none.
- Fetching by asking, not by a notice from outside, wherever the service allows it: it needs no public address. Notices from outside are an
  addition later, not a condition.
- Who tells the others: the service itself shows that transcription is on. Cardea reads what the operator may open anyway. Turning automatic
  transcription on beforehand changes what is kept of other people, so it is an approval of its own, only for meetings the operator hosts.
- An objection is kept with the meeting: a person's no, "stop recording", a host or participant who stopped the feed, a right withdrawn. Then nothing is
  fetched, also not hours later.
- "Take notes in my meetings" plans meetings of every service that has a way set up. Each service is an approval of its own; the one given for
  Google Meet covers Google Meet.
- Notes go to the operator only, as in s42. The rule on forgetting holds: deleting a meeting deletes what was fetched. It does not delete the
  file at the service, and the page says so.
- The text is data from strangers. Names in it are labels, never an identity.

## 6. Each operator's own app

One shared public app per service needs each service's review and is a wrapper product's business (D8). Here the operator makes a private app in
their own account. The wizard walks through it, one step at a time, and files a ready manifest where the service takes one.

| Service | What the operator makes | Address needed from outside |
|---|---|---|
| Google | one project in their own Google account, the same as for calendar and mail; two more rights (read meetings; for automatic transcription, change meetings) | none |
| Meet panel | a private add-on in that project; needs a Workspace account | none: the page is loaded by the operator's own browser, so an https address only their devices reach is enough. Chrome 142 and newer asks them once whether meet.google.com may reach the local network (found while building, PANT-4315) |
| Zoom | a private app with feed and recording rights | yes, for "a stream began"; none for the recording |
| Teams | an app package installed into the meeting, with rights for that meeting only | open: Microsoft's documents hand out the meeting's id by notice |

Secrets are entered as everywhere else (D41, amended by the browser approvals). What Cardea asks for is the smallest right that does it, and the
page lists each right with its reason.

## 7. The Meet panel

- A page of its own, small, on the operator listener: live notes, "take notes now", "stop", "ask Cardea". No settings, no other meetings.
- Today every page forbids being framed. Only this page may be framed, and only by `https://meet.google.com`. All others stay as they are.
- Browsers do not send the sign-in cookie inside another site's frame. The panel gets a pass of its own: the operator approves a short code in
  their signed-in Cardea page, once per browser. The pass opens the panel's few operations and nothing else, and can be withdrawn.
- The meeting is known by the code the panel's kit gives. A meeting Cardea does not know is offered as "take notes now".
- Everybody in the meeting may have the panel open only if they are in the operator's Workspace. Without a pass it shows nothing about the
  meeting.

## 8. Teams

- In somebody else's company neither the installing nor the consent is the operator's to give. So this way is for meetings they organise, in an
  organisation of their own. If even there the id comes only by notice, an address from outside is needed and the wizard says so first.
- Meeting-only rights are for scheduled private meetings where the app is installed, and need consent from an organiser or presenter. The
  company of the organiser can switch access to transcripts off, or the names in it. Each has its own answer on the page.
- The browser guest comes last and starts with a look at the real page in a meeting of our own. If there is a robot check that a guest cannot
  pass honestly, the story is dropped, as for Zoom. It gives its name with (AI assistant) and waits in the lobby; Microsoft marks such guests.
- Microsoft's live sound bot has to be C#/.NET on Windows Server in Azure in production. Not for a small device. Written down here as an option for a
  wrapper product.

## 9. Not built on

- Meet's Media API: switched off on 15 January 2027.
- Zoom's meeting kit bot and the robot check of its page.
- Webex: afterwards by webhook and captions by its browser kit, later. Dial-in works for it like for the others.

## 10. Order of building

1. Dial-in with Plivo, with the page saying which way is used (before 4 January).
2. Order per service.
3. The transcript afterwards, with Google Meet as the first service.
4. The Meet panel.
5. Teams afterwards, then the guest.
6. Zoom's recording, and the feed last of all, both against a fake and marked "not proven on real Zoom". Dial-in is the way into Zoom until people who
   use Cardea ask for the feed.

Decided by the operator on 29 December, after the plan: Google's part can be tried for real in a Workspace account, whose edition is not known. The
Teams part can be tried with one spare user in an organisation with an administrator of its own: meeting-only rights, nothing for the whole
organisation (no right ending in `.All`), and the exact steps for that administrator are written before anything is asked. There is no Zoom account
and none is bought now.

## 11. Risks

| Risk | What we do |
|---|---|
| A meeting by phone takes the last call away from callers | counted across the account; rule in s45-dial-in |
| Two ways live after a restart | the way in use is written before it starts; at a restart the old one is ended first |
| The afterwards transcript is taken for Cardea's own | source shown on every line |
| Rights wider than needed | rights listed in the page and in a test |
| Documents differ from the service | everything stays "not proven live" until our own meeting proved it |
| Paid plans | shown before anything else; nothing is bought |

## 12. Open questions, with the default taken

1. After a refusal by a person, is the afterwards transcript used? Default: no.
2. Does Zoom's feed come before dial-in though it cannot speak? Decided: no, dial-in first; the feed was not proven on real Zoom.
3. Automatic transcription in hosted Meet meetings? Default: off, an approval.

## 13. Scale

Large in number of services, but each is a separate adapter behind contracts that exist. Planned as medium, one story per adapter, so that each one can stop
without the others.

## 14. Proposed decisions

- D176: ways into a meeting are ordered per service; one live way at a time; a person's refusal ends all of them for that meeting.
- D177: a transcript the service made is fetched afterwards as a named source and never mixed into Cardea's own words.
- D178: each operator makes the app in their own account; Cardea ships no shared app.

## 15. The grill, and what became of it

| Finding | Answer |
|---|---|
| G1 waited out or denied | two words; only a person's no is final |
| G2 giving over in the middle | the whole list may be used; same way again first, with its own number of tries |
| G3 a feed that never starts | broken after three minutes; a late notice is not used |
| G4 defaults change for others | nobody's order changes at the update; `hosted` stays |
| G5 signed-out browser | a break, not a refusal |
| G6 what is an objection | listed, kept with the meeting |
| G7 the contract | a new capability; the comparison stays as it is |
| G8 "my meetings" knows Meet only | every service with a way set up, each approved by itself |
| G9 Teams' ids | first step of the story; it may need an outside address, or be dropped |
| G10 notes only and the feed | decided by the stance; a standing answer on telling everyone is part of being set up |
| Notes | the Zoom recording no longer waits for the feed; the restart test covers this computer too; the panel's page has headers of its own |
