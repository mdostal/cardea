# Settings

Each receptionist has its own settings, read with `cardea settings show <slug>` and changed with `cardea settings set <slug> <key> <value>`, or `settings.show` and `settings.set` over the operator API and MCP (see [control-surfaces.md](control-surfaces.md)). Every key has a default, so nothing has to be set by hand.

A **protected** change widens what the receptionist does on its own, so only a person answering the prompt in a terminal makes it (D41). `--yes` does not apply, and over the API or MCP `settings.set` only creates a pending approval; the setting keeps its value until `cardea approve <id>` at a terminal. Some keys are protected whatever the value; others only for the value that widens (turning `replies.hold` off, or `meetings.cover.mode` to `cover`).

Most keys are described with the feature they belong to: the meeting keys in [meetings.md](meetings.md#settings), booking in [booking.md](booking.md), recording in [recording.md](recording.md). This page lists the keys of newer features as they land.

## Human Review before sending

`human_review.reply` and `human_review.new_message` (both `false` by default) send what Cardea would write in your name to [Human Review](https://github.com/mdostal/human-review) for your approval first (PANT-3807). `reply` covers answers to someone who wrote in; `new_message` covers messages Cardea starts itself (a dispatch). Choose the `send_approvals` adapter `send_approvals.human_review` with its address and token; turning a kind on with no adapter files nothing and sends nothing. With `reply` on, every channel Cardea sends itself holds its replies whatever `replies.hold` says, so none goes out before you approve it; channels where you send by hand (IMAP, LinkedIn paste, the DM bridge) are left as `replies.hold` says. An approval covers the text, the recipients and the subject; an edit to any of them, an attachment, or a new message in the conversation means it is asked again or not sent.

With a kind on, a held reply is filed with its exact text, recipient and conversation (none for a new message). It goes out only after Human Review approves that exact text, and only once: an edit asks again, and a message that arrives in the conversation before it goes out voids the approval. Approving the held reply in Cardea itself does not send it. The reason in the request also says which messages of yours to this person have no answer yet, on any channel, and what could not be read; the approval counts for exactly those. If something else goes out or comes in before it is sent, the reply stays, the request is reported as failed, and a new one is filed. If Human Review cannot be reached nothing is sent and you get a notice; the reply is filed when it is back. What happened (sent, failed or unknown) goes back to Human Review and shows on the reply. Direct messages, LinkedIn and IMAP mailboxes are not gated. Turning a kind off is protected.

## Daily brief

Install-wide, not per receptionist: set with `cardea brief daily set` ([daily-brief.md](daily-brief.md)). Choosing the destination and `include_text` are protected; time, zone, `missed` and `empty` are not.

## Approval wait

Install-wide, not per receptionist: `approvals.wait_minutes`, set with `cardea settings install set approvals.wait_minutes <minutes>` (PANT-3542). How long a change an API token, MCP or the setup chat asked for waits for a person before it runs out: 1440 (a day) by default, from 15 to 10080 (7 days). It is read when a request is made, so a change applies to new requests only. A sign-in code and a passphrase keep their own short life. Changing it is protected like every install setting; a helper cannot lengthen a request it already made. A request that ran out is listed for 30 days and can be asked again by a person ([browser-approvals.md](browser-approvals.md)).

## Calls at once

Install-wide, not per receptionist: `phone_calls_at_once`, set with `cardea settings install set phone_calls_at_once <n>` (PANT-4256). How many calls your phone account holds at the same time, 2 by default, from 1 to 500. Cardea dials into no meeting where that would leave no call for a caller ([meetings.md](meetings.md#your-phone-line-while-it-is-in-a-meeting)). It changes nothing at the phone company.

## Improve for others

Install-wide, not per receptionist: `share.improve_for_others`, set with `cardea share set on|off` ([improve-for-others.md](improve-for-others.md)). Off on a new install. Switching it on is protected (a person at a terminal, or one click in a signed-in browser); switching it off is not, and deletes every share not approved.

## Sign-up links

Install-wide, not per receptionist: `sign_up.referrals` (`on` or `off`) and `sign_up.links` (the install's own sign-up page per provider), set with `cardea settings install set` ([sign-up-links.md](sign-up-links.md)).

## First words

What it says first (PANT-3609, D136), chosen on the page under **Customize**, **First words**, where each line can be heard before it is used.

| Key | Default | What it may be | Protected | What it does |
|---|---|---|---|---|
| `calls.opening_line` | `default` | 1 to 300 characters on one line, or `default` | yes | The first words on a call; `{name}` and `{answers_for}` are filled in. The default says who answers and for whom, and asks who is calling; a role for your own team offers help instead. An assistant with greetings of its own says one of those in its place ([assistants-and-roles.md](assistants-and-roles.md#greetings)). |
| `calls.person_answer` | `default` | 1 to 300 characters on one line that say it is not a person, or `default` | yes | What it answers when somebody sincerely asks whether it is a real person, on calls and in meetings; `{name}` and `{answers_for}` are filled in. The default: "No, I'm not a person. I'm {name}, an AI assistant for {answers_for}. How can I help?" |
| `meetings.opening_line` | `default` | 1 to 300 characters on one line, or `default` | yes | The same in a meeting ([meetings.md](meetings.md#settings)). |

None of them says "AI assistant", "voice assistant" or "automated assistant" unless you write it. Asked sincerely, it always answers that it is not a person, in your words; a line that hides it is refused, and a recording is always announced. A receptionist that still had the old standard greeting ("Hello, this is the automated assistant for ...") gets the new one by itself; a line you wrote stays. An outbound call that Cardea places to anybody else (dispatch) still says that it is automated, because the law of many places asks for it on such calls. The call Cardea places to your own confirmed phone, which you asked for, does not (PANT-3692): it says "Hello, this is {name}, with the call you asked for. Please key in your code."

## Where a caller is put through

Where a caller goes when the receptionist puts them through (PANT-3653, [phone.md](phone.md#where-a-caller-is-put-through)). On the page: **Your rules**, **Where a caller is put through**.

| Key | Default | What it may be | Protected | What it does |
|---|---|---|---|---|
| `handover.ring` | `phone` | `phone`, `app`, `app_then_phone` | no | Rings your phone, asks a signed-in browser with notifications on, or asks the browser and then rings the phone. |
| `handover.wait_seconds` | 20 | a whole number from 5 to 120 | no | How long the browser is asked before the phone rings or a message is taken. |
| `push.handover` | `true` | `true`, `false` | no | Whether a browser may be asked at all. Off, the phone rings. |
| `handover.through` | `fit` | `always_list`, `urgent`, `fit`, `nobody` | yes | Who may be put through at all. |
| `handover.ring_seconds` | 25 | a whole number from 10 to 60 | yes | How long each phone rings. |
| `handover.unanswered` | `message` | `message`, `next` | yes | Goes back to the caller, or tries the next phone first. |

The last three, and the phones themselves (`cardea settings forward list` and `set`), are on the page under Settings, **Put through** (PANT-3738).

## Cover for me

What a meeting does when you are late to it: take notes until you come, or cover for you (s19, [meetings.md](meetings.md#cover-for-me)). One meeting can follow these, take notes only, or set its own N with `meetings.cover`; it can never ask for cover its role does not allow.

| Key | Default | What it may be | Protected | What it does |
|---|---|---|---|---|
| `meetings.cover.mode` | `notes` | `notes`, `cover` | turning it to `cover`; back to `notes` is not | Whether the receptionist only takes notes when you are late, or covers for you. |
| `meetings.cover.after_minutes` | 5 | a whole number from 1 to 30 | no | How many minutes after the start you count as late. |
| `meetings.cover.operator_names` | none | up to 5 names separated by commas, each 1 to 60 characters on one line, or `none` | no | The names you go by, so it knows when someone means you. |
| `meetings.cover.operator_spoken_name` | the first operator name | 1 to 40 characters on one line, or `default` | no | The name it says aloud for you. |

```bash
cardea settings set studio meetings.cover.mode cover        # a person confirms at the prompt
cardea settings set studio meetings.cover.after_minutes 3
cardea settings set studio meetings.cover.operator_names "Ada Example, Ada"
cardea settings set studio meetings.cover.operator_spoken_name Ada
```

## Your assistant sitting in

The internal assistant that stays in a meeting with you (s18, [meetings.md](meetings.md#your-assistant-sitting-in)). Each default is the careful choice of proposed D118; every key is protected, so only a person at the terminal changes one (D41). `room_voice` and the room limits are read when the assistant [speaks up in the room](meetings.md#speaking-up-in-the-room); `ask_about` and `slack` are read by later s18 stories, and are settings now so the defaults are written down.

| Key | Default | What it may be | Protected | What it does |
|---|---|---|---|---|
| `meetings.companion.announcement` | a line with the assistant's name, that it is an AI assistant listening, and that "stop recording" stops it | 1 to 300 characters on one line | yes | What it says once when it stays. |
| `meetings.companion.not_person_line` | "No, I am not a person. I am <name>, an AI assistant, only listening." | 1 to 300 characters on one line | yes | What it says when somebody asks whether it is a person. |
| `meetings.companion.sit_in` | `switched_on` | `switched_on`, `every_attended` | yes | Which meetings it sits in on: only those switched on (per meeting or series), or every meeting you attend. |
| `meetings.companion.room_voice` | `off` | `off`, `ask`, `auto` | yes | Whether the assistant sitting in may speak or post to the meeting (s18-speak-up): never, only a line you say yes to within 60 seconds, or within the limits without asking. `auto` is its own step up; every change is approved at the terminal. A value stored before the room voice existed (`ask_first`, `within_limits`) reads as `off`. Proposed (D127). |
| `meetings.companion.ask_about` | `own_line` | `own_line`, `word_for_word` | yes | What "ask about ..." does: the outside step writes its own line with outside knowledge only, or the words are said as they are. |
| `meetings.companion.private_note` | `full_note` | `full_note`, `link_only` | yes | What a verified Slack direct message gets: the full note, or only that there is a new note and a link to the live view. |
| `meetings.companion.notes_per_call` | `5` | 0 to 12 (0 is off) | yes | How many notes the inside step (s18-notice) keeps in one call; it stops at the limit. Proposed default (D121). |
| `meetings.companion.note_gap_seconds` | `90` | 30 to 600 | yes | Seconds after a kept note before the inside step may keep another. Proposed default (D121). |
| `meetings.companion.spend_cents` | `25` | 5 to 200 (cents) | yes | What the inside step may spend on the model in one call ($0.25; $0.05 to $2.00); it stops at the limit. Proposed default (D121). |
| `meetings.companion.room_lines_per_call` | `2` | 0 to 4 (0 is none) | yes | Room lines said or posted in one call; past it, a line is dropped and recorded. Proposed default (D127). |
| `meetings.companion.room_line_gap_minutes` | `5` | 2 to 30 | yes | Minutes after a room line before another may be said or posted. Proposed default (D127). |
| `meetings.companion.room_pause_seconds` | `2` | 1 to 5 | yes | Seconds of silence before a room line, with nobody speaking or mid-sentence. Proposed default (D127). |
| `meetings.companion.role_max_notes` | `default` | 0 to 12, or `default` | yes | Set on the internal role (the receptionist whose audience is `inside`): its own notes per call, overriding `meetings.companion.notes_per_call` of the receptionist whose meeting it sits in. `default` drops it. Read only on the internal role (PANT-3493, proposed D121). |
| `meetings.companion.role_gap_seconds` | `default` | 30 to 600, or `default` | yes | The internal role's own gap between notes, overriding `meetings.companion.note_gap_seconds`. Read only on the internal role. |
| `meetings.companion.role_spend_cents` | `default` | 5 to 200 (cents), or `default` | yes | The internal role's own spend per call, overriding `meetings.companion.spend_cents`. Read only on the internal role. |
| `screen.spend_cents` | `40` | 5 to 300 (cents) | yes | What the [call screen](operator-ui.md#call-screen)'s model steps (points, ask, lookup) may spend together in one call ($0.40; $0.05 to $3.00), counted with the same internal estimate as the inside step and separate from `meetings.companion.spend_cents`. At the limit every model step stops for the rest of the call; your own notes keep working. Proposed default (proposed D125, s24-points). |
| `screen.ask_after_stop` | `true` | `true`, `false` | no | Whether the [call screen](operator-ui.md#call-screen)'s ask step still answers from the lines heard before "stop recording" or "leave" (it hears nothing new either way). `false`: a stop ends the ask step too. Proposed default (proposed D125 (1), s24-ask-cardea). |
| `screen.lookup.auto` | `false` | `true` or `false` | no | Whether the [call screen](operator-ui.md#call-screen) looks up every company host somebody says in the meeting on its own, once per host. Off: nothing is looked up until you press Look up on a name or site heard (`screen.lookup`). Either way only the host leaves the install, at most 10 lookups run in a call, and the description found is quoted and goes to no model. Proposed default (proposed D125 (5), s24-research). |
| `meetings.companion.capture_feed` | `false` | `true`, `false` | yes | Local capture (Linux) also feeds the inside step. Capture keeps its own confirmation and notice (D97). Off by default; proposed (D121). |
| `meetings.companion.phone_calls` | `false` | `true`, `false` | yes | The inside assistant also sits in on a phone call Cardea put through to you, with private notes only, never speaking. The caller hears that an assistant is listening before your phone rings. Offered only on a carrier whose listening proof passed on a live call: none has yet, so today this changes nothing ([phone.md](phone.md#your-assistant-on-a-call-you-took)). Needs the whisper on. Off by default; proposed (D131). |

The audit records each change with its value before and after.
