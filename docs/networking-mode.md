# Networking mode (PANT-2766)

Some meetings are mixers: the host asks everyone to introduce themselves or drop their links in the chat, people move between breakout rooms, and the point is the contacts made. Networking mode lets the receptionist attend one such meeting for you. It posts your approved intro once in each room it is invited to, takes part in the conversation as in any meeting ([meetings.md](meetings.md#in-the-meeting)), and holds the contacts it finds as drafts for you afterwards.

## Choosing the mode

The mode is chosen per meeting. Every meeting starts in the standard mode.

```sh
cardea meetings mode <slug> <id> networking   # asks for a confirmation; --yes in scripts
cardea meetings mode <slug> <id> standard
```

A held, scheduled or joining meeting can be switched, and so can one the receptionist is in. The mode is read on every invitation, so switching it back to standard mid-meeting stops any further intro. Switching is audited (`mode_networking`, `mode_standard`).

## Your intro

The intro is yours and lives in the install's settings, never in the repository. All four keys are protected (D41): only a person answering the prompt in a terminal changes one, and over the API or MCP a change only creates a pending approval.

| Key | Default | Allowed | What it does |
|---|---|---|---|
| `meetings.networking.intro_text` | none | 1 to 500 characters on one line | The blurb posted. With none set, nothing is posted. |
| `meetings.networking.intro_links` | none | up to 5 `https` links, each once, each up to 300 characters; `.add` and `.remove` | Posted after the blurb, one per line. |
| `meetings.networking.intro_post` | `ask` | `ask`, `auto` | `ask`: you are asked first. `auto`: the receptionist posts by itself. |
| `meetings.networking.chat_invites` | `false` | `true`, `false` | Whether an invitation typed into the chat counts, as well as one that is said. |

```sh
cardea settings set <slug> meetings.networking.intro_text "Hi all, ..."
cardea settings set <slug> meetings.networking.intro_links.add https://example.com/you
```

## When it posts

- **Only when invited.** A line counts as an invitation when it asks the whole room to introduce themselves or to share their links ("let's go around and introduce ourselves", "drop your LinkedIn in the chat"). It never answers chat with links on its own, and nothing it heard is ever posted.
- **Once per room.** The main room and each breakout room get the intro at most once, also when the receptionist leaves and rejoins. The room is claimed before anything is asked or posted, so a repeated invitation, or a caption and a chat line that say the same, never post twice.
- **Spoken, not typed, by default.** With `chat_invites` off (the default), chat text never triggers a post; only what is said in the room does. Chat is typed by anyone, and the room's captions are at least said aloud in front of everyone. Turn `chat_invites` on for mixers whose host invites intros only in the chat.
- **Chat and captions are data (D42).** A line is only matched against a fixed list of English phrases. A line with a link, an address or a handle, one that names the receptionist or speaks to a bot or an assistant, and one that talks about instructions or prompts is no invitation, whatever else it says. Nothing heard is stored, logged or passed on by the intro; only the room and what came of the intro (asked, posted, declined, lapsed, failed, skipped) are recorded.
- **"The host" is whoever invites the room.** The speaker's label comes from the meeting platform and cannot be checked. The once-per-room rule and the fact that only your own text is ever posted keep that harmless.

## Asking you first

With `intro_post` set to `ask` (the default), an invitation does not post. You are told on your own channels with one fixed line, which carries no word of the meeting:

```text
<slug> was invited to post your intro in a meeting chat. To post it, run: cardea meetings intro approve <slug> <id>
```

Answer with:

```sh
cardea meetings intro approve <slug> <id>
cardea meetings intro decline <slug> <id>
```

The ask lapses after 10 minutes, when the receptionist changes room, and when it leaves. A declined or lapsed room is not asked again. Both commands need the running service, which is in the meeting. Answering an intro is not an MCP tool: posting into a meeting in your name is your word, never an AI client's.

## After the meeting

When the receptionist leaves a networking meeting, it runs contact extraction ([meeting-contacts.md](meeting-contacts.md)) over that meeting's chat and transcript and tells you, in one fixed line, how many new contact drafts are held and the command to review them. It then builds the meeting's [follow-up packet](meeting-contacts.md#the-follow-up-packet-pant-2767), and the same line says how many people it ranks:

```text
<slug> left a networking meeting: 3 new contact drafts are held for you. To review them, run: cardea meetings contacts list <slug> <id>. The follow-up packet ranks 3 people, 1 fitting your segments. To read it, run: cardea meetings followup show <slug> <id>
```

The line carries counts and commands only, never a name, a quote or a suggested line. The drafts are held for review as with any extraction; nothing is sent or approved by itself.

## Ways in

Posting needs a way in that can write to the meeting chat. Today that is the Google Meet browser joiner ([live-meet-chat.md](live-meet-chat.md)), which types the intro into the chat panel of its admitted tab and follows breakout rooms ([meetings.md](meetings.md#breakout-rooms)). With a way in that cannot post, an invitation is recorded as skipped and harvesting still runs.

## Not yet checked against a live meeting

- The chat composer's selectors in Google Meet were written against a reduced fixture, not a live meeting.
- Whether a breakout room keeps the meeting's URL path, and which participant label Meet shows for the host, have not been checked live.
- Invitations are matched in English only.
- The operator UI has no screen for the mode or the intro answers yet; use the CLI or the operator API.
