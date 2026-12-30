# Your first meeting

This page takes you from a fresh install to a meeting your receptionist joins by itself. It uses the dependable way in: the receptionist phones the meeting's dial-in number, like a person would. You need nothing beforehand. Where a step needs an account, a key or an address, the wizard says where to get it and asks for it.

Install Cardea first ([first-receptionist.md](first-receptionist.md#1-install)). The examples name the receptionist `studio` and its calendar's owner `host@example.com`; use your own.

## 1. Set up the receptionist

```sh
cardea init
cardea doctor
```

Choose a model under **The AI model**. Say no to **Talk to it first?**, then set up **Phone** and answer yes to “Answer a phone number?” so the receptionist can dial into meetings. On a Plivo number, allow the calls after setup: `cardea settings set studio meetings.dial_in.allowed true` ([why](meetings.md#joining-by-phone)). Skip **Calendar and other tools** for now. You’ll add the calendar in the next step. Choose who gets put through to you during screening. [first-receptionist.md](first-receptionist.md#2-run-the-wizard) goes through every question. `doctor` names the command that fixes whatever is missing.

## 2. Give it a calendar to read

```sh
cardea settings wizard studio calendar
```

The quickest choice is `calendar.ics-feed`, the private feed address that most calendars show in their settings. [calendar.md](calendar.md#setting-it-up) has the other two, which see a late invitation sooner. Answer yes to “Online meetings” (on the phone path Enter says no), then type the address people will invite. It has to be an address whose invitations arrive in this calendar.

Cardea only reads the calendar. It never accepts or declines anything, and it drops every event that does not invite that address.

By default the receptionist hosts a meeting with one other person and takes part in a bigger one (`meetings.stance` `auto`): it answers what it is asked and keeps notes for you. For this walk, have it screen the meeting as it screens a call:

```sh
cardea settings set studio meetings.stance screen
```

It changes the fixed rules the receptionist follows in a meeting, so you confirm it at the prompt. Set it back with `meetings.stance auto` ([what each does](meetings.md#in-the-meeting)).

## 3. Start it

```sh
cardea start
```

It stays in the foreground and reads the calendar every five minutes. Use another terminal for the rest.

## 4. Invite it

Create a meeting a few minutes from now in Zoom, Google Meet, Teams or Webex, with its dial-in number in the invitation, and invite the receptionist's address. Then:

```sh
cardea meetings sync studio
cardea meetings list studio
```

`sync` reads the calendar now instead of at the next time. The meeting is `held`: nobody on your list organised it, so it waits for you. Nothing is joined until you say so:

```sh
cardea meetings approve studio <meeting-id>
```

Half a minute before the start the receptionist phones in. It says its opening line (who it is and for whom; you choose it under Customize, First words), asks what the meeting is about, and puts you through or takes a message, as on a call. The audio is not recorded unless you turn that on for meetings.

## 5. See what came of it

```sh
cardea meetings show studio <meeting-id>
cardea calls list studio
cardea messages list studio
```

`cardea calls show studio <call-id>` has the conversation.

## 6. Let it come by itself

```sh
cardea settings set studio meetings.trusted_organisers.add host@example.com
```

From now on an invitation of that organiser is joined with nobody at the terminal; everybody else's is still held. The organiser of an invitation is what the invitation says, so list only people you expect invitations from ([why](meetings.md#which-invitations-are-joined)).

## When there is no dial-in number

A meeting with only a link needs another way in. Both are off until you add them:

- [A browser bot on your machine](meetings.md#joining-by-link-with-a-browser-bot): free, and it breaks when a meeting service changes its pages.
- [A hosted bot](meetings.md#joining-by-link-with-a-hosted-bot): paid, and a third party hears the meeting.

## When it did not come

| What `cardea meetings list studio` says | What to do |
|---|---|
| Nothing is listed | The event does not invite the address you gave, or the feed is late. `cardea doctor` says when the calendar cannot be read. |
| `held` | Approve it, or trust its organiser (step 6). |
| `skipped`, `no_way_in` | The invitation has no number, and no way in by link is set up. |
| `skipped`, `number_not_allowed` | Its number is in another country than yours: `cardea settings set studio meetings.dial_in.allowed_countries GB,US` |
| `skipped`, `dial_in_off` | Calling meetings is not allowed yet: `cardea settings set studio meetings.dial_in.allowed true` |
| `held`, `no_line_free` | The meeting would take the last call your phone account holds. Approve it with `--last-call`, or on the Meetings page, or [tell Cardea how many it holds](meetings.md#your-phone-line-while-it-is-in-a-meeting). |
| `missed` | It started before anybody approved it, or while `cardea start` was not running. |
| `failed` | [The tables in meetings.md](meetings.md#joining-by-phone) say what each reason means. |

## The live check

The steps above are run by the automated tests against fakes of the carrier, the calendar and the meeting. **They have not been run against a real meeting.** This check is optional and no test depends on it:

1. Go through this page with a real calendar and a meeting of your own, and stay in the meeting yourself.
2. Note the time from dialling to the announcement, and whether the announcement came before anybody was answered.
3. Note anything the dial-in service said that the receptionist answered as if a person had said it: that phrase is missing from the list in `apps/receptionist/src/adapters/channel/phone-meeting/phrases.ts`.
4. Say "please leave the meeting", and check that it goes.
5. Repeat with the browser bot or the hosted bot if you use one. A host who declines it must end in `refused`, or in a wait that runs out.
6. In Google Meet, have a second account join without knocking after the opening. Time the welcome from entry and check that it starts within 12 seconds and includes the correct recording notice once. Repeat with one person leaving as another joins, then with `meetings.greet_arrivals` off. Check that the notice still plays.

Write the result, with the date and the meeting service, into [handoff-epic-3.md](handoff-epic-3.md#not-verified-against-a-live-platform).
