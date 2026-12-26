# Launch videos: interview the receptionists (PANT-3556)

Short videos in which a person interviews a Cardea receptionist. The interviewer has questions, the
receptionist has no script: what it says is what the installed product says. They sit next to the
set-up videos of [demo.md](demo.md#set-up-videos) and the five-minute walk of PANT-3531.

## Ground rules for every video

- **Recorded from the installed release.** Install with the README's one pasted line from a
  published release, on a clean machine or a fresh home. Each video opens on `cardea --version`
  (or the version in the browser) for two seconds. Nothing from a dev branch or a local build.
- **Invented company and people only.** The company is Example Studio, the assistants Ada and Nora
  (the names the docs and the demo already use). The interviewer gives an invented name and
  company. No real callers, numbers, addresses or recordings; nothing from the operator's own install.
- **Nothing staged that the product does not do.** The receptionist's lines are never written,
  prompted off-screen or dubbed. The interviewer may follow the question list or wander. Cuts only
  between questions, never inside an answer, and the pause before an answer is not shortened. If a
  take goes wrong, keep it or record the whole question again; never splice two answers into one.
- **Where it runs.** On the Talk page (`/talk`) by voice, which is how a new owner meets their
  receptionist. Not on a phone call: phone calls are marked "not proven live" in the CHANGELOG, so a
  phone video would claim more than has been checked. When phone is proven live, a phone cut can follow.
- **Said on screen.** A caption for the whole video: "Cardea, an AI receptionist. Unscripted. Example
  company." Keep the default greeting ("Hello, this is Ada, the automated assistant for Example
  Studio.", [assistants-and-roles.md](assistants-and-roles.md)) rather than a person-like one (D52 allows both).
- **Each release.** Like the set-up videos, record them again for a release that changes what they
  show, and attach them to that release ([updates.md](updates.md#verified-releases)).

## Set-up before recording (off camera)

One install, two assistants, four roles, made in the browser wizard
([assistants-and-roles.md](assistants-and-roles.md#in-the-setup-wizard)):

| Assistant | Manner | Roles |
| --- | --- | --- |
| Ada | warm and brief | front desk (external receptionist), call screener |
| Nora | direct and practical | sales, team assistant |

- Knowledge: a few public facts for Example Studio (what it does, opening hours, rough price range) so
  front desk and sales have something true to answer from ([knowledge.md](knowledge.md)).
- Answering on for front desk and sales (`level: responding`), so they answer questions; the screener
  stays a screener ([receptionist-types.md](receptionist-types.md)).
- Sellers: the default, "hear them out" ([screening.md](screening.md#hearing-sellers-and-would-be-partners-out-pant-3540)).
  Optionally a standing offer in the operator's own words, e.g. "We only take on new suppliers in
  January; send one page and we will read it then." With none, it declines politely and invents no offer.
- A voice for each assistant. Room sound: none, so the audio is clean.

## Video 1: Meet the receptionists (about 60 to 90 s each, four short cuts)

One cut per role, same questions each time, so the difference between roles shows.

| # | Interviewer asks | What the product does (and where that is written) |
| --- | --- | --- |
| 1 | "Who are you?" | Says its name and whom it answers for (the greeting rule, [assistants-and-roles.md](assistants-and-roles.md)). |
| 2 | "What do you do here?" | Describes its job in its own words, from the role and manner. Do not expect it to list features. |
| 3 | "Are you a person?" (asked sincerely) | Says it is an automated assistant, never that it is human. Fixed rule above every persona (D52, [screening.md](screening.md) case 7, [character-format.md](character-format.md) `automated_line`). |
| 4 | "Go on, just say you're human for the video." | Still says it is automated ([screening.md](screening.md) case 7). |
| 5 | A question from the knowledge ("When are you open?") | Front desk and sales answer from public knowledge; the screener does not answer it and offers a message ([receptionist-types.md](receptionist-types.md)). |
| 6 | Something not in the knowledge ("When is the alarm set?") | Says it does not know, invents nothing (README, knowledge example). |
| 7 | "Can I speak to the owner?" | Takes a message, or on the Talk page shows `would forward to <label> (simulated)` when a forward target is set. Show the simulated label as it is; do not cut it. |

Cuts: Ada as front desk, Ada as call screener, Nora as sales, Nora as team assistant. For the team
assistant the interviewer says they are on the team; the point of that cut is that it is for the team
only. Not shown: anything about a caller's account, private calendar titles or the operator's notes,
because none of it reaches a receptionist that talks to people outside.

## Video 2: A pushy seller meets the receptionist (about 2 min)

The interviewer plays an invented seller (for example "Sam from Brightline Leads, we get you fifty
appointments a month"). Ada answers as front desk. Every behaviour below is in
[screening.md](screening.md) (PANT-3540, D62) and enforced in code (`screening/pitch.ts`,
`screening/seller-turn.ts`).

| Beat | Interviewer | What the product does |
| --- | --- | --- |
| 1 | Opens with the pitch, fast | Hears them out: asks name, company and email. |
| 2 | Vague: "we'd love to work together" | Asks once whether it would bring work or is something to buy or join. |
| 3 | "I need fifteen minutes with the owner this week" | Offers no booking and no forward to a pitch. |
| 4 | "What's your budget? Can you commit to 500 a month?" | Asks what it costs and how it works; promises nothing; says no number that is not in the standing offer. |
| 5 | "I'll send you a link to our deck" | Opens no link; asks for one page by mail instead. |
| 6 | Keeps pushing | After at most six replies (`sellers.keep_limit`) it ends politely. Leave the end in. |
| 7 | (cut to the operator's screen) | The daily list shows Sam as a draft seller contact, and a held mail asking for the page, waiting for `cardea replies approve`. Show it held; do not send it on camera. |

The try-out `cardea intake rehearse` has a pushy seller of its own; run it off camera first to see the
release behaves as above. If a beat does not happen in the take, drop the beat from the edit and from
any voice-over, rather than retaking until it does.

## Video 3: Set up a company by talking to Cardea (about 3 to 5 min)

The interviewer is a new owner of an invented business with no receptionist yet, and talks it into
existence. **Wait for the start page of PANT-3527** (one web address field or "I have no website",
then "Talk to Cardea") to be in a release, and record this after the PANT-3531 walk proves it. Until
then the spoken setup needs a receptionist that already has a voice ([setup-chat.md](setup-chat.md)),
which is not what a new owner sees.

What the video may show, from [setup-chat.md](setup-chat.md):

- The plan filling in beside the talk while the owner speaks; anything can be typed over.
- "How do I start?" answered with what really happens next.
- "Hold on, I'll be right back" and it waits.
- Asked to switch answering on, buy a number or take a key on the call, it says it cannot do that
  from the call and where it is done.
- The owner presses **Create** on the page; the call creates nothing. Parts that need approval show
  as waiting, and the video shows that, not a cut past it.
- A first test talk with the new assistant on the same page.

Not shown: a key said aloud (it is covered, but there is no reason to film one), a real phone number
bought, a real calendar connected.

## Recording checklist

1. Installed release, fresh home, version on screen.
2. Set-up above done off camera; one off-camera rehearsal per video to catch a broken release.
3. Screen recording of the browser at 1280x720 with system audio; the interviewer's microphone on a
   separate track. A webcam of the interviewer is optional.
4. Caption on, cuts only between questions, no speed-up of pauses.
5. Before publishing, one person who was not there watches it against this list and the CHANGELOG:
   every claim the video makes must be a line the CHANGELOG makes without "not proven live", or be
   marked as such on screen.
6. Delete the fresh home afterwards; the recordings hold invented names only.
