# Grill Record — cardea-s45-ways-into-meetings

**Source draft:** `.pHive/epics/cardea-s45-ways-into-meetings/docs/design-discussion.md`, with `epic.yaml` and `stories/*.yaml`
**CONTEXT.md substrate:** present in the repository, not read in this pass (reduced fidelity)
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 0  (10 when written; answered in section 15 of design-discussion.md)
**Generated:** 2026-12-29T20:20:00-06:00

Read from code and saved documents only; nothing was run, built or tried against a service. Code paths are below `apps/receptionist/src/`.
"Draft N" is a line of the design discussion. "Zoom doc" is the saved `rtms-full.txt`; "Teams doc" is the saved `tt.html`; line numbers are
those of the saved files. The earlier grill of the phone and feed stories is not repeated.

## Summary

- Vocabulary mismatches: 1 finding (G7)
- Hidden assumptions: 5 findings (G2, G3, G5, G8, G9)
- Unresolved tensions: 3 findings (G1, G6, G10)
- Convention violations: 1 finding (G4)
- Posture mismatches: clean

IDs run from most to least serious across the categories.

## Vocabulary mismatches

- **G7 — "One contract" for the afterwards transcript is not the `NotesSource` the draft points at.**
  - Draft location: line 18 (section 2) names `NotesSource` as what exists; s45-after, "The services are adapters of one contract".
  - Reference: `contracts/notes-source.ts:12-13`. `find(start, overlaps, signal)` gets a start time and an attendee test, no link, meeting code
    or end time. It returns finished `notes`, `actions` and `seconds`, and the transcript as one string without times. "Not there" is
    `undefined`, with no reason.
  - The stories need the opposite: the right conference in a reused room, lines from within a gap, a source on every line, four named reasons,
    and growing pauses for 24 hours. The only user of the contract today compares Cardea's notes with another tool's, with one adapter
    per receptionist, asked every minute (`core/comparisons.ts`, `poll` and `startComparisons`).
  - Question for planner: is this the same capability changed, or a new one, and what then happens to the comparison that uses the old one?

## Hidden assumptions

- **G2 — Giving over in the middle of a meeting does not exist, and before the meeting it happens once, not "once each".**
  - Draft location: line 15 ("the runner tries the next one after a failure"); line 50 ("gives over to the next, once each"); s45-order,
    "before or during the meeting".
  - Code: `fellBack` allows one change of way in the whole run (`meetings/runner.ts:461`, `:481`, `:489`), so a third way is never tried. Once
    inside, a dropped connection only goes back to the same joiner, once (`:497`, `:501-506`), and then ends the meeting as `lost`.
  - Only `lost` counts as a drop. The phone way reports `ended` when its line goes (finding W6 of the earlier record). s45-dial-in dials again up
    to three times, which is a different number from "once".
  - Why this matters: the default lists have three or four ways, and the epic is done when "a broken one gives over to the next".
  - Question for planner: how does the runner tell a broken way from a finished meeting for each kind, and which comes first after a drop: the
    same way again, and how often, or the next way?

- **G3 — The feed can be first in the Zoom list without ever failing, so nothing gives over to the phone.**
  - Draft location: line 41 (Zoom: feed, dial-in, this computer); s45-zoom-feed, "Given a signed notice that a stream began".
  - Code: a way in is a `join` that settles as joined, refused or failed, inside the wait to be let in (`meetings/runner.ts:380-436`).
  - Document: the feed starts at Zoom's notice, and the app user must be in the meeting with the host or a named alternate present (Zoom doc
    10645-10656). When the operator is late, the host said no, or auto-start is off, there is only silence. An API request to start it can
    be refused, but the draft does not say whether Cardea sends one.
  - The operator leaving stops the feed, and no new request is allowed (Zoom doc 2073). The story ends the notes there; it does not say
    whether the phone goes in for the rest.
  - Why this matters: a set-up feed can silently cost the whole meeting although the phone way would have worked.
  - Question for planner: after how long without a notice is the feed "broken", and what happens if its notice comes once the phone is already in?

- **G5 — A signed-out browser is a refusal in the code, so the commonest fault of the first way in Meet stops everything.**
  - Draft location: line 40 (Meet: signed-in browser first); lines 48-51 know only "refused by a person" and "breaks".
  - Code: `sign_in_required`, `locked` and `number_not_allowed` are refusals, "never a reason to try another joiner"
    (`contracts/meeting.ts:20-22`). The Meet way returns `sign_in_required` for a lost sign-in, for any page that is not Meet's, and when its own
    script is missing (`adapters/channel/meet-browser/meet-page.ts:1449`, `:1459-1461`).
  - Why this matters: none of these is a person's no. A number outside the allowed countries is the operator's own setting.
  - Question for planner: for each of the four refusals and each way, does it end the meeting for all ways, give over to the next, or count as "not set up"?

- **G8 — "Take notes in my meetings" still knows Google Meet only, and no story opens it for the feed or the afterwards ways.**
  - Draft location: section 1, "for each meeting service"; s45-after, "or none worked". Only s45-dial-in extends the switch, to meetings with
    a number.
  - Code: without a Google Meet link the answer is `no_meet_link` (`meetings/notes-for.ts:43`), shown as "Notes are only taken in Google Meet
    meetings" (`core/your-calendars.ts:193`).
  - Why this matters: a Zoom or Teams meeting without a number gets no planned meeting. The feed's notice, or a fetched transcript, then has
    no meeting to belong to, and nobody starts looking.
  - Question for planner: which story makes such a meeting planned, and does the approval given for joining Meet cover reading a service's transcript?

- **G9 — "No address needed" for Teams rests on a way to find the meeting that the document gives through notices.**
  - Draft location: line 79 ("none when the transcript is asked for"); s45-teams-after leaves the same point open as its first criterion.
  - Document: the meeting and organiser ids come with the notification (Teams doc 492, 528). For meetings where the app is installed, the listed
    path is one to subscribe to (Teams doc 521-523). Asking is described once the ids are known (Teams doc 484, 532).
  - The custom-app page adds that a company's settings decide who may upload an app (`tcu.html`, 441-467). Many of the operator's Teams
    meetings are in somebody else's company, where neither the installation nor the consent is theirs to give.
  - Question for planner: what is left of this story if the ids come only by notice, and in which of the operator's real meetings could it work at all?

## Unresolved tensions

- **G1 — "Nobody opened the door" is treated as "somebody said no", and that now also bans every other way and the transcript afterwards.**
  - Draft location: line 48 ("refused by a person (kept in the lobby, removed, 'please leave')"); s45-order, fifth criterion; D176.
  - Code: when the wait to be let in runs out, the result is `not_admitted`, the same word as a click on "deny"
    (`meetings/runner.ts:431`; also `meet-page.ts:1459`, `:1478`). That word is an objection (`meetings/fallback/types.ts:33-39`).
  - Tension: a host who is late or never saw the knock is the ordinary case for a guest. The draft wants several ways so that notes come anyway,
    and at the same time makes this case final for all of them. A transcript the host switched on would not be read, because Cardea waited
    outside. The phone way has the same mix: waiting for the host until time runs out is `not_admitted` too (`phone-twilio/meeting.ts:666`).
  - Question for planner: does a wait that ran out count as an objection, and if not, how does each way tell it from a person's no?

- **G6 — What counts as an objection is not the same for "stop recording" and for the feed, and the draft lists neither.**
  - Draft location: lines 48-49; s45-after, "Given an objection in the meeting, then nothing is fetched"; s45-zoom-feed, "each kind of break
    the documents name, then it is taken up again".
  - Code: a caller's "stop recording" is not among the objection signals (`meetings/fallback/types.ts:33-39`). The mark on the running
    meeting is deleted when it is over (`core/meetings-live.ts:1276`); what remains is a turn number on the call
    (`calls/call-row.ts:19`). The words after that point are missing, which looks like the gap the service's transcript may fill.
  - Document: a feed can be stopped by the host or cancelled by a participant, and Zoom still allows a new request for both (Zoom doc 2071,
    2077). The host can also remove the user or switch the app off (2074, 2075, 2079). Revoked data must be deleted (2078).
  - Tension: "taken up again" and "a person's refusal ends all ways" both fit these reasons. So could the phone dialling in after the host stopped the feed.
  - Question for planner: which stop reasons and which spoken words are an objection, and where is that kept for the 24 hours of looking?

- **G10 — Notes-only passes over the feed or uses it, depending on which sentence is read.**
  - Draft location: lines 46-47 pass over ways that cannot speak when Cardea should "answer its name", and say "for notes only, listening is
    enough". Question 2 repeats this.
  - s45-dial-in describes the notes stance as one that says who it is and "answers its name". By that rule every notes meeting passes over the feed.
  - The feed also cannot give the notice, so nothing is stored until the operator has said how everyone is told (s45-zoom-feed). If they do not
    answer in time, a first way that may keep nothing holds back a second one that announces itself.
  - Question for planner: which setting decides that a meeting is listening only, and does an unanswered notice question count as "not set up"?

## Convention violations

- **G4 — The new default lists change the order for everybody who never set one, and drop `hosted` without a word.**
  - Draft location: line 53, "No one's order changes silently"; the table at lines 38-43; s45-order, second criterion.
  - Convention: an unset order reads as `dial_in, browser, hosted` (`settings/schema.ts:468`, `:1226`). For Google Meet the draft has the browser
    first. A receptionist with a phone and a browser that never touched the setting would change its way in at the update. Only changed orders are kept.
  - `hosted` is a kind of its own with an adapter in this build (`meetings/joiners.ts`, `JOINER_KINDS`). It is in none of the four lists, and
    section 1 says a paid bot service is not a goal. A receptionist that has only that joiner and the default order would have no way in.
  - The order is also an approval of its own (`settings/protected.ts:59`), which a change of default does not pass through.
  - Question for planner: is the change for unset orders wanted and told, and what happens to a receptionist that uses the hosted way today?

## Posture mismatches

Clean.

## Notes

- Section 13 says each story can stop without the others, but s45-zoom-after depends on s45-zoom-feed. The recording needs no outside address
  and the feed does, so an install that cannot offer an address waits for a story it cannot use.
- s45-shown depends only on s45-dial-in and comes before the order exists, yet promises to say "why no better one is used".
- "This computer" is a capture and not a joiner: it is not in `JOIN_KINDS` and the runner does not start or end it. "Never two at once" therefore
  has to hold across two mechanisms; the draft's restart test names neither.
- The panel page is loaded by another site's page. `frame-ancestors 'none'` is one shared constant for the operator pages
  (`control/ui/static.ts:20-22`), so the exception in section 7 needs headers per page. The draft already asks for a test of that.

## Out of scope (this pass)

No solutions, scores or gating. Each finding ends with a question for the planner.
