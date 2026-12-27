# Booking an appointment on a call

A caller who wants an appointment is offered free times from your booking page, picks one, and is booked, or asks you for it. Calls and text channels follow your booking mode. Meeting participants can request a time by default (D95). Confirming an email address leaves a draft under Calendar. Only operator approval creates an event and sends invitations. Refusing the draft does neither.

It needs two things: a booking adapter (`booking.calcom`, for Cal.com in the cloud or your own, `booking.calendly`, for Calendly, or `booking.google`, for a calendar of the receptionist's own in a Google account) and the event type callers may book.

**On the page (PANT-3608).** Open **Calendar** and press **Connect your calendar**; Home and the finished setup lead there too. Pick Cal.com or Calendly, open the link to make a key, paste it and press **Connect**. Cardea shows the event types and hours of that account. Pick what callers can book, look at the next free times it would really offer, and press **Use this for bookings**. You can use it for your other receptionists in the same step, and a receptionist added later can take the same account without the key. Hours, breaks and days off stay in Cal.com or Calendly. A Cal.com booking page on your own web address needs nothing extra: it is still a Cal.com account. Only a Cal.com that runs on a server of your own needs its address, under "I run my own Cal.com server". Every request a caller makes waits for your yes.

In a terminal, choose Cal.com or Calendly in setup, or run `cardea settings wizard <slug> booking` for an existing receptionist. Enter the account key, choose the time zone and pick an event from the account. The wizard sets the mode to `hold`, so you approve each request. Calendly events with payment or required custom questions are refused.

For scripted setup, include these answers alongside the other receptionist settings. Replace the example event ID with one from your account.

```yaml
adapters.booking: booking.calcom
booking.calcom.API_KEY_FILE: ./calcom.key
booking.event_type: "101"
booking.time_zone: Europe/Paris
```

For Calendly use `booking.calendly`, `booking.calendly.PERSONAL_ACCESS_TOKEN_FILE` and the full event type URI. Setup checks the event before saving. If calls stop offering times, run `cardea doctor`. It checks for a missing selection and asks the active provider for free times. An empty calendar response is valid. With no meeting type chosen and none of the calendar's own, doctor fails and says how to choose one, and the Meetings screen says "It cannot book yet" with a link to the booking setting.

| Setting | Default | |
| --- | --- | --- |
| `booking.mode` | `hold` | `hold`: you approve each request. `book`: booked during the call. `off`: never offered |
| `booking.event_type` | none | The event ID or Calendly event type URI. Google booking uses its one meeting type when none is chosen |
| `booking.days_ahead` | 14 | How far ahead times are offered, 1 to 90 |
| `booking.daily_limit` | 10 | In `book` mode, after this many in a day the rest are held for you |
| `booking.notice_hours` | 4 | Minimum notice before an offered time, in hours, 0 to 168 |
| `booking.time_zone` | this machine's | The zone times are said in, named to the caller. Setup saves the one given, or this machine's, and shows it in the review |
| `booking.hold_in_meetings` | `true` | Set to `false` to disable meeting requests. Requires booking to be on. A meeting never sends a link. In `book` mode it books straight away only for a person who confirmed their own address in the meeting or is a verified inside person; every other time is held (D113). Change this at the terminal. |
| `booking.meet_link` | `true` | Add a video meeting link to a booking when the request does not say |
| `booking.create_mode` | `hold` | For meetings you create: `hold` keeps them for your approval, `book` books at once |

`booking.mode` and `booking.create_mode` are approval-required: over the API or MCP a change only creates a pending approval.

## What the caller hears

1. The required screening questions come first. A caller who has not answered them cannot book; code checks that, not the model.
2. Up to three free times, with the day, spread over mornings and afternoons. A wish such as "Tuesday afternoon" gets up to two exact times that fit ("Wednesday I have 12:00 PM or 2:00 PM. Which one suits you?"). Only free times: nothing else on the calendar, no other caller, and no time held for a request that waits for your yes; a held time comes back when you turn the request down or it expires. Times are offered only to a caller who wants a meeting, never for a message or a lost item.
3. A time is taken only once the caller heard it exactly. A caller who only named a day or a part of one hears the exact times first; when just one fits, it is said back together with the email question ("Wednesday at 2:30 PM. What email address ...").
4. After they pick one, the receptionist asks for an email address and reads it back letter by letter. It is used only after the caller's own yes. After a no, that address is never used.
5. The result, as a fixed sentence: "You are booked for ..." or "I have requested ... That is a request, not a booking: it waits for a yes, and the invitation goes out once it is approved."

If the time was taken meanwhile, they hear that and two others. A caller without an email address is not turned away: the time is held for you, in `book` mode too.

The times are looked up while the caller hears the greeting, so a slow provider never delays the answer. Until they are there, the receptionist goes on with its next question or says it is checking; it says it cannot see free times only when the lookup failed or found none.

## A link instead of a time

A caller who would rather choose a time themselves can get a one-use booking link from your booking page (a Cal.com private link, or a Calendly single-use scheduling link). It is offered only in `book` mode, with an event type set and a way to deliver the link; in `hold` mode a link would let the caller book without you.

1. The model asks for it with the action `send_link`. Like `select`, code allows it only after the required screening questions.
2. The receptionist reads the email address back, as for a time. The link goes only to an address the caller said yes to, never to one they turned down.
3. The link is never read aloud. The caller hears a fixed sentence: that a link was sent to the address they confirmed, or that it could not be sent.
4. One link per call. Asked again, the caller hears that one was already sent.

Every link appears under Calendar as a booking row with its address and expiry: `link_sent`, or `link_failed` when it could not be delivered, so you can send it yourself. A link is valid for 48 hours where the provider takes an expiry.

Delivery is its own adapter (`LinkSender` in `apps/receptionist/src/booking/link.ts`). Phone calls use the receptionist’s email adapter for delivery. This build has no built-in sender. Without a sender, callers can still pick a time. The scripted tests use a fake sender and check that even a repeated request results in one delivery. A separate test checks that approving a held request sends one Google invitation with a Meet link.

## Your side

A held request is hard to miss in the app: Home in the menu shows how many wait, and Home and Approvals list them first with **Approve** and **Turn it down** (PANT-3419), and devices with `push.request` on get a push. A request nobody answered before its time is marked `expired` and can no longer be approved; offer the person a new time.

Each running `operator_only` channel with a notice destination gets one notice when a request is held. It shows the request time, the slot and a link to the request in the app. Replies such as "approve" do nothing. Use Home, the commands below, the API or MCP to decide.

By default the notice contains no caller text. Turning on `notices.include_summary` shares the name and email, when available, as one plain line capped at 500 characters. If `cardea doctor` warns that held bookings will wait unseen, check `cardea booking list <slug>` and [set up an operator channel](channels.md).

```sh
cardea booking list <slug>
cardea booking approve <slug> <id>
cardea booking approve <slug> <id> --email <address>   # when the caller gave none
cardea booking refuse <slug> <id>
cardea booking cancel <slug> <id>                      # only a booking Cardea made
```

After reviewing the first few bookings, check that the times, event type and daily limit are right. To let this receptionist book during calls, run the following at a terminal and confirm when prompted.

```sh
cardea settings set <slug> booking.mode book
```

In the browser, Settings offers the same choice in plain words, per receptionist: **Ask me first** (`hold`, the default) or **Book it straight away** (`book`). Choosing it creates a pending approval that a signed-in person approves on the page (D110).

If you already requested the change over the API or MCP, run `cardea approve <id>` at the terminal with the pending approval id. To return to reviewing every request, set `booking.mode` to `hold`.

Approving twice books once. A request in the state `booking` had no clear answer from the provider, so the booking may exist there. Cardea does not try it again by itself: look in the calendar, then clear it with `refuse`.

`contacts forget` erases a person's booking records here. It does not cancel the booking at the provider.

## Meetings you create

You can create a meeting yourself and have the calendar send the invitations: from the **New meeting** form on the Calendar screen, or with the command below. Give a title, a start, and one or more attendees; the first is the main attendee and the rest are guests.

```sh
cardea booking create <slug> --title "Project kickoff" --start 2026-12-18T14:00:00Z \
  --attendee "Alex Example <alex@example.com>" --attendee "Sam Example <sam@example.com>" \
  [--end <time>] [--event-type <id>] [--note <text>] [--meeting-link yes|no] [--over-busy]
cardea booking approve <slug> <id> [--email <address>] [--over-busy]
cardea booking reschedule <slug> <id> --start <time> [--end <time>]
```

The meeting is held for your approval, like a caller's request, unless `booking.create_mode` is `book`. Over MCP it is always held, whatever the setting. Held meetings show the title, the attendees and whether invitations go out; approve them as any other request. A video meeting link is added when `--meeting-link` says so, otherwise when `booking.meet_link` is on.

### When the time is busy

When the time you ask for is busy, the reply says what blocks it under `busy`, and the meeting stays held (state `requested`) instead of being booked:

- **Google** (secondary calendar): each event in the way, with its start and end, whether it is all-day or out of office, and its title. Book over it with `--over-busy` on `booking create` or `booking approve` (`over_busy` on the operator API). Only the receptionist's own booking calendar is read and booked over, never the main calendar, and what counts as busy is what Google's free/busy says.
- **Cal.com** and **Calendly**: the provider's own reason for refusing the time, under `busy.provider_reason`. They decide what is free themselves, so nothing books over it there: choose another time.

Over MCP, `over_busy` only holds the meeting and shows what blocks it; approving it over the busy time needs you at the terminal or the operator API (MCP's `booking.approve` refuses `over_busy`). A caller is never told what blocks a time and never books over it: their time is simply taken and other times are offered. Event titles and the provider's words come from outside, so the API and MCP return them only under `untrusted`.

What each calendar does:

- **Google** (secondary calendar): the invitation goes to every attendee, with the title and note, and with a Google Meet link unless switched off. Cancelling and moving send updates to them. Google sets the organiser itself: it is the booking calendar in the concierge account, not an address Cardea can choose.
- **Cal.com**: guests are added to the booking; `reschedule` moves it and Cal.com tells the attendees.
- **Calendly**: guests are added to the invitee. Calendly has no way to move a booking, so `reschedule` cancels it and gives you a new one-use booking link to send to the attendee; the command says so.

## Google Calendar

`booking.google` books on a calendar of the receptionist's own (a secondary calendar) in the Google account the receptionists share, never on that account's main calendar.

**In the browser:** on Connect your calendar, choose Google Calendar. Cardea asks for the Google client once for the whole install, with numbered steps and the exact return address to copy; then one Google consent reads and books for every receptionist you tick, and each gets its own `Cardea (<slug>)` calendar. The steps, what happens when Google refuses the return address, and removing are in [calendar.md](calendar.md#in-the-browser-one-sign-in-for-the-whole-install).

**At a terminal**, choose it in the wizard:

```sh
cardea settings wizard <slug> booking
```

It asks for the OAuth client id and secret, then shows an address to open in a browser signed in to that account and asks to manage its calendars. If you leave the calendar blank, it creates one named `Cardea (<slug>)` and keeps its id; or give the id of one you made. Over SSH, forward the port it names first (`ssh -L`). A script without a terminal must give `booking.google.calendar` and `booking.google.REFRESH_TOKEN`, because nobody is there to say yes in the browser.

| Setting | |
| --- | --- |
| `booking.google.clientId` | The OAuth client id |
| `booking.google.calendar` | The id of the receptionist's calendar; `primary` is refused |
| `booking.google.slotMinutes` | Length of a meeting, 5 to 240 minutes, default 30 |

The event type is `google-secondary-<minutes>m` (`google-secondary-30m` by default); with no `booking.event_type` set, it is used, and setup saves none. Free times come from that calendar's free/busy. Each booking sends invitations to every attendee (`sendUpdates=all`), with a Google Meet link when `booking.meet_link` is on or the request asks for one. Moving and cancelling send updates.

Not done yet: Google has no one-use booking link, so on a call the receptionist does not send one to a caller who would rather choose for themselves.

## Calendar policy and booking tiers

Each receptionist can hold a calendar policy: your time zone, hard blocks per weekday, approval-only windows, booking tiers with their pages, the segment size to offer, fallbacks and the minimum lead days of a screener call. It is your own file, never part of this repository; [`examples/calendar-policy.example.yaml`](../examples/calendar-policy.example.yaml) shows every key with invented values.

```sh
cardea policy import <slug> --file my-policy.yaml   # you confirm it at the terminal
cardea policy show <slug>
```

Over the operator API or MCP, `policy.import` only creates a pending approval that stores the text as it was sent; nothing changes until a person runs `cardea approve <id>` at the terminal. Each receptionist has its own policy; an import into one never touches another. A level a tier names must be one of the install's knowledge levels.

| Key | What it is |
| --- | --- |
| `version` | Always `1` |
| `time_zone` | Your IANA time zone; blocks and windows are in it |
| `segment_minutes` | The length of the times offered, 15 to 240 in steps of 15 (default 60) |
| `hard_blocks` | `{ days, start, end, reason? }` windows that are never offered, whoever asks |
| `approval_only` | Windows offered only after you approve that one meeting |
| `booking_tiers` | `outsiders`, `clients` (optional), `insiders` (optional): each `{ levels, link?, other_links? }` |
| `evening_window` | `{ start, end }`: your evening, offered as the other side's morning |
| `fallbacks` | In order, from `evening_window`, `async_video`, `screener_call` |
| `screener_call_min_lead_days` | A screener call is offered no sooner than this (default 7) |

A file that could not be enforced is refused, naming the key: a page that is not `https://`, a level in two tiers, a tier's page that is the same as or under another tier's, a window that ends before it starts.

### Booking tiers and verified identity

A **booking tier** (`outsiders`, `clients`, `insiders`) is a list of knowledge-level ids and an optional static booking page. A recipient is in the tier of their contact's level only when their identity is verified; everyone else is an outsider. For mail that means both: DMARC passed for the domain of the From address, and the address is a contact of this install (`cardea levels set <slug> --email <address> --level <level> --reason <text>`). A forged From, a message with no authentication result, a stranger and a caller on the phone are outsiders, whatever they say about themselves. The mail listener hands over the DMARC result; the check is `apps/receptionist/src/policy/identity.ts`.

Use `cardea levels list <slug>` to find an install contact ID. Pass `--contact-id <ct_id>` to filter that list or to set a level with `cardea levels set <slug> --contact-id <ct_id> --level <level> --reason <text>`. The API and MCP operations `contacts.levels.list` and `contacts.levels.set` use `contact_id`. The level follows the caller across receptionists. Only the originating receptionist can open or complete a handover.

Each receptionist transfers its existing levels and handovers when its database first opens after upgrade. If several records resolve to the same ID, the most recently updated level wins.

Cardea's own offers stay one-use links and discrete times (D6). A tier's static page (D7) goes only to a verified recipient of that tier or above; the outsiders page is the public default. On a typed channel the model is told the one page the recipient may be given, and nothing else of the policy. On a call no page is put in front of it: a link is never read aloud.

### Times offered under a policy

With a policy, the provider's free times are offered only when they sit inside `working_hours`, outside every hard block and approval-only window, after the notice, and clear of every busy interval of the receptionist's calendar and the policy's `busy_calendars` (S13.6). Busy times are read as intervals only, never titles ([calendar.md](calendar.md#busy-times)). When a listed calendar cannot be read, no time is offered and the conversation goes on without them.

`proposeSlots` (`apps/receptionist/src/policy/slots.ts`) gives the times for a draft: two or three discrete segments of `segment_minutes`, never a range, spread over days, each labelled in your zone and, when the other side's zone is known, theirs (`Tue Dec 15, 2:00–3:00 PM CT (3:00–4:00 PM ET)`). The other side's `counterparty_hours` (default 08:00-20:00 in their zone) are kept. A time someone asks for inside a hard block is refused, whoever asks. When fewer than two times fit, the `fallbacks` follow in your order: your `evening_window` as their morning, an async video, a screener call no sooner than `screener_call_min_lead_days`.

| Key | What it is |
| --- | --- |
| `working_hours` | `{ days, start, end }`: when ordinary times are offered (default Monday to Friday 09:00-17:00) |
| `busy_calendars` | Further calendars of the same account whose busy times count (Google calendar ids); never written to |
| `counterparty_hours` | `{ start, end }` in the other side's zone (default 08:00-20:00) |

### Booking in a typed conversation

A conversation on a text channel books as a call does (S13.6): the same free times, the same read-back of the address and the same hold or book. A call that only takes a message still books nothing.

### The leak guard

Every outbound text passes the leak guard with the recipient's tier: each reply and draft (the session's output guard, outermost), and each booking link the booking flow sends. A page of a higher tier than the recipient's is replaced with the recipient's own tier page, or with `(link removed)` when their tier has none, and a `policy.refused` event is recorded on the conversation with severity 1, the surface, both tiers and a count; never the link or the text. Pages are found with or without `https://`, with `www.`, in any case, under a trailing slash, query or deeper path, and with zero-width characters taken out; `other_links` (for example the provider's own address of the same page) are found the same way. A page spelled out in words is not. The dispatch outcomes of S13.10 and any new outbound surface call the same `guardOutbound` (`apps/receptionist/src/policy/leak-guard.ts`).

## What the rules say

With booking on, five instructions are added to the fixed rules (`BOOKING` in `apps/receptionist/src/screening/rules-text.ts`) and the list of actions gets `select` and `booking_reschedule`. See [moving an appointment](caller-reschedule.md). When links can be delivered, the per-call notice that lists the free times also describes `send_link`; the fixed rules do not change for it. Without booking the rules do not change.

| Sentence | Why |
| --- | --- |
| Offer the listed times after the required questions, and do not take a message for it. The one exception to the rules about availability, schedule, dates and commitments | The other rules forbid giving availability, so without this the model says that it cannot make appointments |
| Name only listed times, with the day | A time nobody offered cannot be kept. Code replaces a reply that names another one |
| Offer no times for a message, a lost or forgotten item or a question it can answer | A caller with a message did not ask for a meeting (PANT-3423) |
| For a named day or part of a day, say up to two listed times that fit and let the caller choose | A day is not a time: the caller must hear the exact time before it is taken (PANT-3423) |
| Use `booking_reschedule` only for the caller’s own appointment and an offered slot | A new booking would leave the old invitation in place |
| Pick with the action `select` only once the caller agreed to an exact time they heard, never say that something is booked, write the address under `email` | The result is known only after the provider answered, so code says it |
| Without the list, say that no times can be seen and take a message | The provider may be slow or down |

### Tried on real models

Five invented conversations, three times each on gemini-3.5-flash, gpt-6-luna and claude-haiku-5-5, through the real conversation host with a fake provider (December 2026). All 45 went right: the second time booked after the address was confirmed, a corrected address, a caller without one, a time that was not free, and a caller who wanted no appointment. With the rules as they were before, none of the three models offered a time at all.
